-- ============================================================================
-- Первый срок задачи — без причины (решение владельца 2026-12-24): исполнитель
-- ставит срок задаче, у которой его не было, сразу; причина нужна только при
-- переносе. Правило проекта «срок меняет только постановщик» — как было.
-- Постановщику — «Исполнитель поставил срок» вместо «перенёс».
-- ============================================================================

CREATE OR REPLACE FUNCTION public.task_update(p_task uuid, p jsonb, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  r record;
  t public.tasks;
  v_boss boolean;
  v_deadline timestamptz;
  v_rule text := public.task_deadline_rule_of(p_task);
  v_project uuid;
  v_creator uuid;
  v_changed boolean := false;
  v_parent uuid;
begin
  select * into r from public.task_require(p_task, 'view');
  select * into t from public.tasks where id = p_task for update;
  v_boss := r.roles && array['creator', 'manager'];

  if (p ? 'title' or p ? 'description' or p ? 'urgent' or p ? 'requires_review' or p ? 'project_id'
      or p ? 'parent_id' or p ? 'result_required')
     and not v_boss then
    raise exception 'task_forbidden' using errcode = '42501';
  end if;
  if p ? 'title' and btrim(coalesce(p->>'title', '')) <> t.title then
    if char_length(btrim(coalesce(p->>'title', ''))) not between 1 and 300 then
      raise exception 'task_title_invalid' using errcode = '22023';
    end if;
    perform public.task_event(p_task, r.uid, 'title',
      jsonb_build_object('from', t.title, 'to', btrim(p->>'title')));
    update public.tasks set title = btrim(p->>'title') where id = p_task;
    v_changed := true;
  end if;
  if p ? 'description' then
    update public.tasks
       set description = case when jsonb_typeof(p->'description') = 'array'
                                   and jsonb_array_length(p->'description') > 0 then p->'description' end
     where id = p_task;
    -- Правки описания в историю — не чаще раза в 10 минут от человека.
    if not exists (select 1 from public.task_events
                    where task_id = p_task and kind = 'description' and actor_id = r.uid
                      and created_at > now() - interval '10 minutes') then
      perform public.task_event(p_task, r.uid, 'description');
    end if;
    v_changed := true;
  end if;
  if p ? 'urgent' and (p->>'urgent')::boolean is distinct from t.urgent then
    update public.tasks set urgent = (p->>'urgent')::boolean where id = p_task;
    perform public.task_event(p_task, r.uid, 'urgent', jsonb_build_object('to', (p->>'urgent')::boolean));
    v_changed := true;
  end if;
  if p ? 'requires_review' and (p->>'requires_review')::boolean is distinct from t.requires_review then
    update public.tasks set requires_review = (p->>'requires_review')::boolean where id = p_task;
    perform public.task_event(p_task, r.uid, 'requires_review',
      jsonb_build_object('to', (p->>'requires_review')::boolean));
    v_changed := true;
  end if;
  if p ? 'result_required' and (p->>'result_required')::boolean is distinct from t.result_required then
    update public.tasks set result_required = coalesce((p->>'result_required')::boolean, false)
     where id = p_task;
    perform public.task_event(p_task, r.uid, 'result_required',
      jsonb_build_object('to', coalesce((p->>'result_required')::boolean, false)));
    v_changed := true;
  end if;
  if p ? 'parent_id' then
    v_parent := nullif(p->>'parent_id', '')::uuid;
    if v_parent is distinct from t.parent_id then
      if v_parent is not null then
        if cardinality(public.task_roles(v_parent, r.uid)) = 0 then
          raise exception 'task_not_found' using errcode = '42501';
        end if;
        -- Без кругов: новая родительская не может быть этой задачей или её подзадачей.
        if v_parent = p_task or exists (
             with recursive up as (
               select x.id, x.parent_id, 1 as depth from public.tasks x where x.id = v_parent
               union all
               select x.id, x.parent_id, up.depth + 1
                 from public.tasks x join up on x.id = up.parent_id
                where up.depth < 100)
             select 1 from up where up.id = p_task) then
          raise exception 'task_parent_invalid' using errcode = '22023';
        end if;
      end if;
      update public.tasks set parent_id = v_parent where id = p_task;
      perform public.task_event(p_task, r.uid, 'parent',
        jsonb_build_object('from', (select x.number from public.tasks x where x.id = t.parent_id),
                           'to', (select x.number from public.tasks x where x.id = v_parent)));
      if v_parent is not null then
        perform public.task_event(v_parent, r.uid, 'subtask',
          jsonb_build_object('number', t.number, 'title', t.title));
        perform public.task_broadcast(v_parent);
      end if;
      if t.parent_id is not null then
        perform public.task_broadcast(t.parent_id);
      end if;
      v_changed := true;
    end if;
  end if;
  if p ? 'project_id' then
    v_project := nullif(p->>'project_id', '')::uuid;
    if v_project is distinct from t.project_id then
      if v_project is not null and public.task_project_role(v_project, r.uid) is null
         and not public.access_has_right(r.uid, 'tasks.admin') then
        raise exception 'project_forbidden' using errcode = '42501';
      end if;
      update public.tasks
         set project_id = v_project,
             stage_id = (select s.id from public.task_stages s where s.project_id = v_project
                          order by s.sort_order, s.created_at limit 1)
       where id = p_task;
      perform public.task_event(p_task, r.uid, 'project',
        jsonb_build_object('from', public.task_project_brief(t.project_id),
                           'to', public.task_project_brief(v_project)));
      v_changed := true;
    end if;
  end if;
  if p ? 'deadline' then
    v_deadline := nullif(p->>'deadline', '')::timestamptz;
    if v_deadline is distinct from t.deadline then
      if not v_boss then
        if not 'assignee' = any (r.roles) or v_rule = 'forbid' then
          raise exception 'task_forbidden' using errcode = '42501';
        end if;
        -- Первый срок — без причины: переносить ещё нечего.
        if v_rule = 'reason' and t.deadline is not null and coalesce(btrim(p_reason), '') = '' then
          raise exception 'task_reason_required' using errcode = '22023';
        end if;
      end if;
      update public.tasks
         set deadline = v_deadline, soon_notified_at = null, overdue_notified_at = null
       where id = p_task;
      perform public.task_event(p_task, r.uid, 'deadline',
        jsonb_build_object('from', t.deadline, 'to', v_deadline), p_reason);
      -- «За N до срока» — за новым сроком; без срока такие напоминания уходят.
      if v_deadline is null then
        delete from public.task_reminders where task_id = p_task and before_minutes is not null;
      else
        update public.task_reminders
           set remind_at = v_deadline - make_interval(mins => before_minutes),
               sent_at = case when v_deadline - make_interval(mins => before_minutes) > now()
                              then null else sent_at end
         where task_id = p_task and before_minutes is not null;
      end if;
      if not v_boss then
        for v_creator in select user_id from public.task_members where task_id = p_task and role = 'creator' loop
          perform public.task_notify(p_task, v_creator, 'task.deadline',
            case when t.deadline is null then 'Исполнитель поставил срок' else 'Исполнитель перенёс срок' end, r.uid, 'all');
        end loop;
      else
        perform public.task_notify(p_task, m.user_id, 'task.deadline', 'Срок задачи изменён', r.uid, 'all')
           from public.task_members m where m.task_id = p_task and m.role = 'assignee';
      end if;
      v_changed := true;
    end if;
  end if;
  if v_changed then
    perform public.task_touch(p_task, r.uid);
  end if;
  select * into t from public.tasks where id = p_task;
  return public.task_json(t, r.uid, true);
end;
$function$;

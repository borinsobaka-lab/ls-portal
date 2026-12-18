-- Задача «На проверке» — не просрочена (решение владельца 2026-12-18): исполнитель
-- её сдал, ждут постановщика. Счётчик вкладки «Делаю», уведомление «Задача
-- просрочена» и сводка постановщику так считали и раньше (new / in_progress /
-- deferred); теперь так же — сводка «отдельно каждому» (task_json.batch.overdue),
-- фильтр «Просрочены» списка (task_list) и число просроченных проекта
-- (task_project_json). Тела функций — действующие, изменено только условие.

CREATE OR REPLACE FUNCTION public.task_json(t tasks, p_uid uuid, p_full boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v jsonb;
  s public.task_user_state;
  v_roles text[];
begin
  select * into s from public.task_user_state where task_id = t.id and user_id = p_uid;
  if p_full then
    v_roles := public.task_roles(t.id, p_uid);
  else
    select coalesce(array_agg(role order by role), '{}') into v_roles
      from public.task_members where task_id = t.id and user_id = p_uid;
  end if;
  v := jsonb_build_object(
    'id', t.id, 'number', t.number, 'title', t.title, 'status', t.status, 'urgent', t.urgent,
    'deadline', t.deadline, 'requires_review', t.requires_review, 'created_by', t.created_by,
    'created_at', t.created_at, 'updated_at', t.updated_at, 'completed_at', t.completed_at,
    'batch_id', t.batch_id,
    'project_id', t.project_id, 'stage_id', t.stage_id, 'recurrence_id', t.recurrence_id,
    'parent_id', t.parent_id,
    'parent_number', (select pt.number from public.tasks pt where pt.id = t.parent_id),
    'subtasks_total', (select count(*) from public.tasks st where st.parent_id = t.id),
    'subtasks_done', (select count(*) from public.tasks st
                       where st.parent_id = t.id and st.status in ('done', 'cancelled')),
    'result_required', t.result_required,
    'has_result', t.result_text is not null,
    'tags', coalesce((select jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'color', g.color)
                                       order by lower(g.name))
                        from public.task_tag_links l join public.task_tags g on g.id = l.tag_id
                       where l.task_id = t.id), '[]'),
    'project', case when t.project_id is not null then public.task_project_brief(t.project_id) end,
    'members', coalesce((select jsonb_agg(jsonb_build_object('user_id', m.user_id, 'role', m.role)
                                          order by m.added_at, m.user_id)
                           from public.task_members m where m.task_id = t.id), '[]'),
    'my_roles', to_jsonb(v_roles),
    'notify', coalesce(s.notify, 'all'),
    'unseen', s.seen_at is null or s.seen_at < t.activity_at,
    'check_total', (select count(*) from public.task_checklist_items i where i.task_id = t.id),
    'check_done', (select count(*) from public.task_checklist_items i
                    where i.task_id = t.id and i.done_at is not null),
    'files_count', (select count(*) from public.task_files f where f.task_id = t.id),
    'comments_count', (select count(*) from public.task_comments c
                        where c.task_id = t.id and c.deleted_at is null),
    'comments_new', (select count(*) from public.task_comments c
                      where c.task_id = t.id and c.deleted_at is null
                        and c.author_id is distinct from p_uid
                        and (s.seen_at is null or c.created_at > s.seen_at)),
    'has_description', btrim(t.description_text) <> ''
  );
  if t.batch_id is not null then
    v := v || jsonb_build_object('batch', (
      select jsonb_build_object(
               'total', count(*),
               'done', count(*) filter (where b.status = 'done'),
               'cancelled', count(*) filter (where b.status = 'cancelled'),
               'overdue', count(*) filter (where b.status in ('new', 'in_progress', 'deferred')
                                             and b.deadline < now()))
        from public.tasks b where b.batch_id = t.batch_id));
  end if;
  if p_full then
    v := v || jsonb_build_object(
      'description', t.description,
      'deadline_rule', public.task_deadline_rule_of(t.id),
      'result', case when t.result_text is not null then
                  jsonb_build_object('text', t.result_text, 'by', t.result_by, 'at', t.result_at) end,
      'parent', case when t.parent_id is null then null
                     when cardinality(public.task_roles(t.parent_id, p_uid)) > 0 then
                       (select public.task_brief(pt) from public.tasks pt where pt.id = t.parent_id)
                     else jsonb_build_object('number', (select pt.number from public.tasks pt
                                                         where pt.id = t.parent_id), 'hidden', true) end,
      'subtasks', coalesce((
        select jsonb_agg(public.task_brief(st) order by st.created_at, st.number)
          from public.tasks st
         where st.parent_id = t.id and cardinality(public.task_roles(st.id, p_uid)) > 0), '[]'),
      'source', case when t.source_chat_id is not null
                      and public.chat_role(t.source_chat_id, p_uid) is not null then
                  jsonb_build_object('chat_id', t.source_chat_id, 'seq', t.source_seq) end,
      'checklists', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', cl.id, 'title', cl.title,
                 'items', coalesce((
                   select jsonb_agg(jsonb_build_object(
                            'id', i.id, 'text', i.text, 'assignee_id', i.assignee_id,
                            'done_at', i.done_at, 'done_by', i.done_by)
                          order by i.sort_order, i.created_at)
                     from public.task_checklist_items i where i.checklist_id = cl.id), '[]'))
               order by cl.sort_order, cl.created_at)
          from public.task_checklists cl where cl.task_id = t.id), '[]'),
      'files', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', f.id, 'path', f.path, 'name', f.name, 'mime', f.mime, 'size', f.size,
                 'width', f.width, 'height', f.height, 'thumb', f.thumb_path,
                 'uploaded_by', f.uploaded_by, 'created_at', f.created_at)
               order by f.created_at)
          from public.task_files f where f.task_id = t.id), '[]'),
      'reminders', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', r.id, 'remind_at', r.remind_at, 'before_minutes', r.before_minutes,
                 'sent_at', r.sent_at)
               order by r.remind_at)
          from public.task_reminders r where r.task_id = t.id and r.user_id = p_uid), '[]'));
  end if;
  return v;
end;
$function$;

CREATE OR REPLACE FUNCTION public.task_list(p jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := public.chat_require_portal();
  p0 jsonb := coalesce(p, '{}'::jsonb);
  v_role text := coalesce(nullif(p0->>'role', ''), 'all');
  v_all boolean := coalesce(p0->>'scope', '') = 'all' and public.access_has_right(auth.uid(), 'tasks.admin');
  v_show_done boolean := coalesce((p0->>'show_done')::boolean, false);
  v_statuses text[] := case when jsonb_typeof(p0->'statuses') = 'array' and jsonb_array_length(p0->'statuses') > 0
                            then array(select jsonb_array_elements_text(p0->'statuses')) end;
  v_deadline text := nullif(p0->>'deadline', '');
  v_creator uuid := nullif(p0->>'creator', '')::uuid;
  v_assignee uuid := nullif(p0->>'assignee', '')::uuid;
  v_batch uuid := nullif(p0->>'batch', '')::uuid;
  v_project uuid := nullif(p0->>'project', '')::uuid;
  v_project_ok boolean := false;
  v_team boolean := coalesce(p0->>'scope', '') = 'team';
  v_led uuid[] := '{}';
  v_q text := btrim(coalesce(p0->>'q', ''));
  v_num bigint;
  v_tsq tsquery;
  v_check boolean := coalesce((p0->>'checklist_mine')::boolean, false);
  v_sort text := coalesce(nullif(p0->>'sort', ''), 'deadline');
  v_tag uuid := nullif(p0->>'tag', '')::uuid;
  v_done_days integer := case when nullif(p0->>'done_days', '') is not null
                                then least(greatest((p0->>'done_days')::int, 1), 366) end;
  v_limit integer := least(greatest(coalesce((p0->>'limit')::int, 100), 1), 200);
  v_offset integer := greatest(coalesce((p0->>'offset')::int, 0), 0);
  v_tz text;
  v_today timestamptz;
  v_tomorrow timestamptz;
  v_week_end timestamptz;
  v_dfrom timestamptz;
  v_dto timestamptz;
  v_cfrom timestamptz;
  v_cto timestamptz;
  v_done_from timestamptz;
  v_done_to timestamptz;
  v_rows jsonb;
  v_count integer;
begin
  select coalesce(max(timezone), 'Europe/Moscow') into v_tz
    from public.portal_user_settings where user_id = v_uid;
  v_today := ((now() at time zone v_tz)::date)::timestamp at time zone v_tz;
  v_tomorrow := ((now() at time zone v_tz)::date + 1)::timestamp at time zone v_tz;
  v_week_end := (date_trunc('week', (now() at time zone v_tz)) + interval '7 days') at time zone v_tz;
  v_dfrom := (nullif(p0->>'deadline_from', '')::date)::timestamp at time zone v_tz;
  v_dto := (nullif(p0->>'deadline_to', '')::date + 1)::timestamp at time zone v_tz;
  v_cfrom := (nullif(p0->>'created_from', '')::date)::timestamp at time zone v_tz;
  v_cto := (nullif(p0->>'created_to', '')::date + 1)::timestamp at time zone v_tz;
  v_done_from := (nullif(p0->>'completed_from', '')::date)::timestamp at time zone v_tz;
  v_done_to := (nullif(p0->>'completed_to', '')::date + 1)::timestamp at time zone v_tz;
  if v_project is not null then
    v_project_ok := public.task_project_role(v_project, v_uid) is not null
                    or public.access_has_right(v_uid, 'tasks.admin');
    if not v_project_ok then
      raise exception 'project_forbidden' using errcode = '42501';
    end if;
  end if;
  if v_team then
    v_led := array_remove(public.task_led_user_ids(v_uid), v_uid);
  end if;
  if v_q ~ '^#?[0-9]{1,15}$' then
    v_num := ltrim(v_q, '#')::bigint;
  elsif v_q <> '' then
    v_tsq := public.kb_prefix_tsquery(v_q);
  end if;

  with mine as (
    select m.task_id, array_agg(m.role) as roles
      from public.task_members m where m.user_id = v_uid group by m.task_id
  ),
  base as (
    select mine.task_id, mine.roles from mine where not v_team and v_project is null
    union all
    select t.id, '{}'::text[] from public.tasks t
     where v_all and not v_team and v_project is null
       and not exists (select 1 from mine where mine.task_id = t.id)
    union all
    select t.id, coalesce((select mine.roles from mine where mine.task_id = t.id), '{}')
      from public.tasks t
     where v_project_ok and t.project_id = v_project
    union all
    select t.id, coalesce((select mine.roles from mine where mine.task_id = t.id), '{}')
      from public.tasks t
     where v_team and t.id in (select x.task_id from public.task_members x
                                where x.role in ('assignee', 'coassignee') and x.user_id = any (v_led))
  ),
  picked as (
    select t as task,
           row_number() over (
             order by (t.status in ('done', 'cancelled')),
                      case when t.status in ('done', 'cancelled') then t.completed_at end desc nulls last,
                      case when v_sort = 'urgent' then t.urgent end desc nulls last,
                      case when v_sort = 'created' then t.number end desc nulls last,
                      t.deadline asc nulls last, t.urgent desc, t.created_at desc, t.number desc) as rn
      from base join public.tasks t on t.id = base.task_id
     where (v_role = 'all' and (cardinality(base.roles) > 0 or v_all or v_project_ok or v_team)
            or v_role = 'do' and 'assignee' = any (base.roles)
            or v_role = 'help' and 'coassignee' = any (base.roles)
            or v_role = 'assigned' and 'creator' = any (base.roles) and not 'assignee' = any (base.roles)
            or v_role = 'watch' and 'watcher' = any (base.roles))
       and (v_show_done or v_statuses is not null or v_done_from is not null or v_done_to is not null
            or t.status not in ('done', 'cancelled')
            or v_done_days is not null and t.status = 'done'
               and t.completed_at >= now() - make_interval(days => v_done_days))
       and (v_done_from is null or t.status = 'done' and t.completed_at >= v_done_from)
       and (v_done_to is null or t.status = 'done' and t.completed_at < v_done_to)
       and (v_statuses is null or t.status = any (v_statuses))
       and (v_deadline is null
            or v_deadline = 'overdue' and t.deadline < now()
                 and t.status in ('new', 'in_progress', 'deferred')
            or v_deadline = 'today' and t.deadline >= v_today and t.deadline < v_tomorrow
            or v_deadline = 'week' and t.deadline >= v_today and t.deadline < v_week_end
            or v_deadline = 'none' and t.deadline is null
            or v_deadline = 'range' and (v_dfrom is null or t.deadline >= v_dfrom)
                                     and (v_dto is null or t.deadline < v_dto))
       and (v_creator is null or exists (select 1 from public.task_members x
                                          where x.task_id = t.id and x.role = 'creator' and x.user_id = v_creator))
       and (v_assignee is null or exists (select 1 from public.task_members x
                                           where x.task_id = t.id and x.role = 'assignee' and x.user_id = v_assignee))
       and (v_batch is null or t.batch_id = v_batch)
       and (v_tag is null or exists (select 1 from public.task_tag_links tl
                                      where tl.task_id = t.id and tl.tag_id = v_tag))
       and (v_cfrom is null or t.created_at >= v_cfrom)
       and (v_cto is null or t.created_at < v_cto)
       and (v_q = '' or (v_num is not null and t.number = v_num)
            or (v_tsq is not null and t.search @@ v_tsq))
       and (not v_check or exists (select 1 from public.task_checklist_items i
                                    where i.task_id = t.id and i.assignee_id = v_uid and i.done_at is null))
     order by rn
     limit v_limit + 1 offset v_offset
  )
  select coalesce(jsonb_agg(public.task_json(picked.task, v_uid) order by picked.rn), '[]'), count(*)
    into v_rows, v_count
    from picked;

  if v_count > v_limit then
    v_rows := v_rows - v_limit;
  end if;
  return jsonb_build_object('rows', v_rows, 'has_more', v_count > v_limit);
end;
$function$;

CREATE OR REPLACE FUNCTION public.task_project_json(pr task_projects, p_uid uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select jsonb_build_object(
    'id', pr.id, 'title', pr.title, 'description', pr.description, 'color', pr.color,
    'kind', pr.kind, 'visibility', pr.visibility, 'deadline_rule', pr.deadline_rule,
    'requires_review', pr.requires_review, 'unit_id', pr.unit_id, 'unit_scope', pr.unit_scope,
    'with_subunits', pr.with_subunits, 'chat_id', pr.chat_id, 'archived_at', pr.archived_at,
    'created_at', pr.created_at,
    'my_role', public.task_project_role(pr.id, p_uid),
    'can_manage', public.task_project_manages(pr.id, p_uid),
    'member_count', (select count(*) from public.task_project_members m where m.project_id = pr.id),
    'open_count', (select count(*) from public.tasks t
                    where t.project_id = pr.id and t.status not in ('done', 'cancelled')),
    'overdue_count', (select count(*) from public.tasks t
                       where t.project_id = pr.id and t.status in ('new', 'in_progress', 'deferred')
                         and t.deadline < now()))
$function$;

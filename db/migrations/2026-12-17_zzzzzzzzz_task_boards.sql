-- Доски задач — как в таск-трекере владельца (решения владельца 2026-12-17).
--
-- 1. Этапы проекта: первый всегда «Входящие» (туда попадают новые задачи),
--    последний всегда «Готово» (там копятся завершённые). Их нельзя удалить,
--    переименовать и сдвинуть; новый этап встаёт перед «Готово». Новый
--    проект — «Входящие», «В планах нужно сделать», «Запланировано»,
--    «В процессе», «Готово». Проекты с нетронутым прежним набором («Новые»,
--    «В работе», «Готово») переведены на новый; у прочих добавлены
--    «Входящие» в начало и «Готово» в конец (если их там не было).
-- 2. Завершённая задача проекта сама встаёт в «Готово» (триггер
--    tasks_done_stage_bu); уже завершённые переложены туда.
-- 3. task_stages.sort_mode — порядок карточек в этапе: по сроку (deadline)
--    или по дате создания (created); RPC task_stage_sort (ведущие проекта),
--    отдаёт task_project_get.
-- 4. task_json: has_description, comments_new (чужие комментарии после того,
--    как человек последний раз открыл задачу) — значки карточки.
-- 5. «Мой план»: «Входящие» (не разложенные) и «Готово» (завершённые, до
--    300 последних) рисует портал; свои колонки по умолчанию — «В планах
--    нужно сделать», «Запланировано», «В процессе». Нетронутые прежние
--    колонки без разложенных задач — на новые.
-- Актуальные определения task_project_save, task_project_get, task_json,
-- task_plan_get, task_stage_save, task_stage_delete, task_stages_reorder — здесь.

alter table public.task_stages add column if not exists sort_mode text not null default 'deadline';
alter table public.task_stages drop constraint if exists task_stages_sort_mode_check;
alter table public.task_stages add constraint task_stages_sort_mode_check
  check (sort_mode in ('deadline', 'created'));

CREATE OR REPLACE FUNCTION public.task_project_save(p_id uuid, p jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := public.chat_require_portal();
  v_id uuid := p_id;
  v_title text := btrim(coalesce(p->>'title', ''));
  v_chat uuid;
  i integer := 0;
  s text;
begin
  if char_length(v_title) not between 1 and 120 then
    raise exception 'project_title_invalid' using errcode = '22023';
  end if;
  if v_id is null then
    insert into public.task_projects (title, description, color, kind, visibility, deadline_rule,
                                      requires_review, unit_id, unit_scope, with_subunits, created_by)
    values (v_title, nullif(btrim(coalesce(p->>'description', '')), ''), nullif(p->>'color', ''),
            coalesce(nullif(p->>'kind', ''), 'project'), coalesce(nullif(p->>'visibility', ''), 'closed'),
            coalesce(nullif(p->>'deadline_rule', ''), 'reason'),
            coalesce((p->>'requires_review')::boolean, false), nullif(p->>'unit_id', '')::uuid,
            coalesce(nullif(p->>'unit_scope', ''), 'all'), coalesce((p->>'with_subunits')::boolean, true),
            v_uid)
    returning id into v_id;
    insert into public.task_project_members (project_id, user_id, role) values (v_id, v_uid, 'owner');
    insert into public.task_project_members (project_id, user_id, role)
    select v_id, u, 'member' from unnest(public.task_uuid_array(p->'members')) u
     where u <> v_uid and public.is_portal_user(u)
     limit 1000
    on conflict do nothing;
    foreach s in array array['Входящие', 'В планах нужно сделать', 'Запланировано', 'В процессе', 'Готово'] loop
      i := i + 1;
      insert into public.task_stages (project_id, title, sort_order) values (v_id, s, i);
    end loop;
    insert into public.chat_chats (kind, title, created_by, settings)
    values ('project', left(v_title, 100), v_uid,
            jsonb_build_object('pin', 'all', 'post', 'all', 'add', 'admins', 'project_id', v_id))
    returning id into v_chat;
    update public.task_projects set chat_id = v_chat where id = v_id;
    perform public.task_project_sync_unit(v_id);
    perform public.chat_system_message(v_chat, v_uid,
      jsonb_build_object('type', 'project_created', 'title', v_title));
    perform public.chat_broadcast(v_chat, jsonb_build_object('type', 'chat'));
    return v_id;
  end if;

  if not public.task_project_manages(v_id, v_uid) then
    raise exception 'project_forbidden' using errcode = '42501';
  end if;
  update public.task_projects
     set title = v_title,
         description = nullif(btrim(coalesce(p->>'description', '')), ''),
         color = nullif(p->>'color', ''),
         kind = coalesce(nullif(p->>'kind', ''), kind),
         visibility = coalesce(nullif(p->>'visibility', ''), visibility),
         deadline_rule = coalesce(nullif(p->>'deadline_rule', ''), deadline_rule),
         requires_review = coalesce((p->>'requires_review')::boolean, requires_review),
         unit_id = case when p ? 'unit_id' then nullif(p->>'unit_id', '')::uuid else unit_id end,
         unit_scope = coalesce(nullif(p->>'unit_scope', ''), unit_scope),
         with_subunits = coalesce((p->>'with_subunits')::boolean, with_subunits),
         updated_at = now()
   where id = v_id
  returning chat_id into v_chat;
  if v_chat is not null then
    update public.chat_chats set title = left(v_title, 100) where id = v_chat;
    perform public.chat_broadcast(v_chat, jsonb_build_object('type', 'chat'));
  end if;
  perform public.task_project_sync_unit(v_id);
  return v_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.task_project_get(p_project uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := public.chat_require_portal();
  pr public.task_projects;
begin
  select * into pr from public.task_projects where id = p_project;
  if not found or not (pr.visibility = 'open' or public.task_project_role(p_project, v_uid) is not null
                       or public.access_has_right(v_uid, 'tasks.admin')) then
    raise exception 'project_not_found' using errcode = '42501';
  end if;
  return public.task_project_json(pr, v_uid) || jsonb_build_object(
    'members', coalesce((select jsonb_agg(jsonb_build_object('user_id', m.user_id, 'role', m.role,
                                                             'source', m.source)
                                          order by case m.role when 'owner' then 0 when 'moderator' then 1 else 2 end,
                                                   m.added_at)
                           from public.task_project_members m where m.project_id = p_project), '[]'),
    'stages', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'title', s.title, 'sort_mode', s.sort_mode)
                                         order by s.sort_order, s.created_at)
                          from public.task_stages s where s.project_id = p_project), '[]'));
end;
$function$;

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
               'overdue', count(*) filter (where b.status not in ('done', 'cancelled')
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

CREATE OR REPLACE FUNCTION public.task_plan_get()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := public.chat_require_portal();
begin
  -- Первый раз — стартовые колонки.
  if not exists (select 1 from public.task_plan_columns where user_id = v_uid)
     and not exists (select 1 from public.task_plan_items where user_id = v_uid) then
    insert into public.task_plan_columns (user_id, title, sort_order)
    values (v_uid, 'В планах нужно сделать', 0), (v_uid, 'Запланировано', 1),
           (v_uid, 'В процессе', 2);
  end if;
  return jsonb_build_object(
    'columns', coalesce((
      select jsonb_agg(jsonb_build_object('id', c.id, 'title', c.title) order by c.sort_order, c.created_at)
        from public.task_plan_columns c where c.user_id = v_uid), '[]'::jsonb),
    'cards', coalesce((
      select jsonb_agg(x.card order by x.ord)
        from (
          select row_number() over (order by coalesce(i.sort_order, 2147483647),
                                             t.deadline nulls last, t.created_at) as ord,
                 jsonb_build_object(
                   'column_id', i.column_id, 'sort_order', coalesce(i.sort_order, 0),
                   'added', coalesce(i.added, false), 'task', public.task_json(t, v_uid)) as card
            from public.tasks t
            left join public.task_plan_items i on i.task_id = t.id and i.user_id = v_uid
           where t.status not in ('done', 'cancelled')
             and (exists (select 1 from public.task_members m
                           where m.task_id = t.id and m.user_id = v_uid and m.role in ('assignee', 'coassignee'))
                  or (coalesce(i.added, false) and cardinality(public.task_roles(t.id, v_uid)) > 0))
          union all
          select 1000000 + row_number() over (order by d.completed_at desc nulls last, d.created_at desc),
                 jsonb_build_object('column_id', null, 'sort_order', 0, 'added', d.added,
                                    'task', public.task_json(d.tr, v_uid))
            from (
              select t as tr, t.completed_at, t.created_at, coalesce(i.added, false) as added
                from public.tasks t
                left join public.task_plan_items i on i.task_id = t.id and i.user_id = v_uid
               where t.status = 'done'
                 and (exists (select 1 from public.task_members m
                               where m.task_id = t.id and m.user_id = v_uid and m.role in ('assignee', 'coassignee'))
                      or (coalesce(i.added, false) and cardinality(public.task_roles(t.id, v_uid)) > 0))
               order by t.completed_at desc nulls last, t.created_at desc
               limit 300) d
        ) x), '[]'::jsonb));
end;
$function$;

-- Первый и последний этап проекта (null — этапов нет).
CREATE OR REPLACE FUNCTION public.task_stage_edge(p_project uuid, p_last boolean)
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select id from public.task_stages where project_id = p_project
   order by case when p_last then -sort_order else sort_order end,
            case when p_last then extract(epoch from created_at) * -1 else extract(epoch from created_at) end
   limit 1
$function$;
revoke all on function public.task_stage_edge(uuid, boolean) from public, anon, authenticated;
grant execute on function public.task_stage_edge(uuid, boolean) to service_role;

CREATE OR REPLACE FUNCTION public.task_stage_delete(p_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_project uuid;
  v_first uuid;
begin
  select project_id into v_project from public.task_stages where id = p_id;
  if v_project is null then
    return;
  end if;
  if not public.task_project_manages(v_project, public.chat_require_portal()) then
    raise exception 'project_forbidden' using errcode = '42501';
  end if;
  if p_id in (public.task_stage_edge(v_project, false), public.task_stage_edge(v_project, true)) then
    raise exception 'stage_fixed' using errcode = '22023';
  end if;
  v_first := public.task_stage_edge(v_project, false);
  update public.tasks set stage_id = v_first where stage_id = p_id;
  delete from public.task_stages where id = p_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.task_stage_save(p_project uuid, p_id uuid, p_title text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_id uuid := p_id;
  v_last uuid;
  v_order integer;
begin
  if not public.task_project_manages(p_project, public.chat_require_portal()) then
    raise exception 'project_forbidden' using errcode = '42501';
  end if;
  if char_length(btrim(coalesce(p_title, ''))) not between 1 and 60 then
    raise exception 'stage_title_invalid' using errcode = '22023';
  end if;
  if v_id is null then
    if (select count(*) from public.task_stages where project_id = p_project) >= 20 then
      raise exception 'too_many_stages' using errcode = '22023';
    end if;
    -- Новый этап — перед «Готово».
    v_last := public.task_stage_edge(p_project, true);
    select sort_order into v_order from public.task_stages where id = v_last;
    insert into public.task_stages (project_id, title, sort_order)
    values (p_project, btrim(p_title), coalesce(v_order, 1))
    returning id into v_id;
    update public.task_stages set sort_order = coalesce(v_order, 1) + 1 where id = v_last;
  else
    if v_id in (public.task_stage_edge(p_project, false), public.task_stage_edge(p_project, true)) then
      raise exception 'stage_fixed' using errcode = '22023';
    end if;
    update public.task_stages set title = btrim(p_title) where id = v_id and project_id = p_project;
  end if;
  return v_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.task_stages_reorder(p_project uuid, p_ids uuid[])
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_first uuid;
  v_last uuid;
begin
  if not public.task_project_manages(p_project, public.chat_require_portal()) then
    raise exception 'project_forbidden' using errcode = '42501';
  end if;
  v_first := public.task_stage_edge(p_project, false);
  v_last := public.task_stage_edge(p_project, true);
  update public.task_stages s set sort_order = o.n
    from unnest(p_ids) with ordinality as o(id, n)
   where s.id = o.id and s.project_id = p_project;
  -- «Входящие» и «Готово» остаются по краям.
  update public.task_stages set sort_order = -1000000 where id = v_first;
  update public.task_stages set sort_order = 1000000 where id = v_last and v_last <> v_first;
end;
$function$;

CREATE OR REPLACE FUNCTION public.task_stage_sort(p_id uuid, p_mode text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_project uuid;
begin
  if p_mode is null or p_mode not in ('deadline', 'created') then
    raise exception 'stage_sort_invalid' using errcode = '22023';
  end if;
  select project_id into v_project from public.task_stages where id = p_id;
  if v_project is null then
    raise exception 'project_not_found' using errcode = '42501';
  end if;
  if not public.task_project_manages(v_project, public.chat_require_portal()) then
    raise exception 'project_forbidden' using errcode = '42501';
  end if;
  update public.task_stages set sort_mode = p_mode where id = p_id;
end;
$function$;
comment on function public.task_stage_sort(uuid, text) is
  'Порядок карточек в этапе проекта: deadline — по сроку, created — по дате создания. Ведущим проекта.';
revoke all on function public.task_stage_sort(uuid, text) from public, anon;
grant execute on function public.task_stage_sort(uuid, text) to authenticated, service_role;

-- Завершённая задача проекта — в «Готово».
CREATE OR REPLACE FUNCTION public.tasks_done_stage_bu()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if new.status = 'done' and old.status is distinct from 'done' and new.project_id is not null then
    new.stage_id := coalesce(public.task_stage_edge(new.project_id, true), new.stage_id);
  end if;
  return new;
end;
$function$;
revoke all on function public.tasks_done_stage_bu() from public, anon, authenticated;
drop trigger if exists tasks_done_stage_bu on public.tasks;
create trigger tasks_done_stage_bu before update of status on public.tasks
  for each row execute function public.tasks_done_stage_bu();

-- Проекты с нетронутым прежним набором этапов — на новый.
do $$
declare
  r record;
begin
  for r in
    select s.project_id
      from public.task_stages s
     group by s.project_id
    having array_agg(s.title order by s.sort_order, s.created_at) = array['Новые', 'В работе', 'Готово']
  loop
    update public.task_stages set title = 'Входящие', sort_order = 1
     where project_id = r.project_id and title = 'Новые';
    update public.task_stages set title = 'В процессе', sort_order = 4
     where project_id = r.project_id and title = 'В работе';
    update public.task_stages set sort_order = 5
     where project_id = r.project_id and title = 'Готово';
    insert into public.task_stages (project_id, title, sort_order)
    values (r.project_id, 'В планах нужно сделать', 2), (r.project_id, 'Запланировано', 3);
  end loop;
end;
$$;

-- Прочие проекты: «Входящие» первым, «Готово» последним.
do $$
declare
  r record;
  v_first uuid;
  v_done uuid;
begin
  for r in select id from public.task_projects loop
    v_first := public.task_stage_edge(r.id, false);
    if v_first is null
       or (select title from public.task_stages where id = v_first) is distinct from 'Входящие' then
      insert into public.task_stages (project_id, title, sort_order)
      values (r.id, 'Входящие',
              coalesce((select min(sort_order) - 1 from public.task_stages where project_id = r.id), 0));
    end if;
    if (select title from public.task_stages where id = public.task_stage_edge(r.id, true))
       is distinct from 'Готово' then
      select id into v_done from public.task_stages
       where project_id = r.id and title = 'Готово' order by sort_order desc limit 1;
      if v_done is not null then
        update public.task_stages
           set sort_order = (select max(sort_order) + 1 from public.task_stages where project_id = r.id)
         where id = v_done;
      else
        insert into public.task_stages (project_id, title, sort_order)
        values (r.id, 'Готово',
                (select max(sort_order) + 1 from public.task_stages where project_id = r.id));
      end if;
    end if;
  end loop;
end;
$$;

-- Завершённые задачи проектов — в «Готово».
update public.tasks t
   set stage_id = public.task_stage_edge(t.project_id, true)
 where t.status = 'done' and t.project_id is not null
   and t.stage_id is distinct from public.task_stage_edge(t.project_id, true);

-- «Мой план» с нетронутыми прежними колонками, где ничего не разложено, — на новые.
do $$
declare
  r record;
begin
  for r in
    select c.user_id
      from public.task_plan_columns c
     group by c.user_id
    having array_agg(c.title order by c.sort_order, c.created_at) = array['Сегодня', 'На этой неделе', 'Потом']
       and not exists (select 1 from public.task_plan_items i
                        where i.user_id = c.user_id and i.column_id is not null)
  loop
    delete from public.task_plan_columns where user_id = r.user_id;
    insert into public.task_plan_columns (user_id, title, sort_order)
    values (r.user_id, 'В планах нужно сделать', 0), (r.user_id, 'Запланировано', 1),
           (r.user_id, 'В процессе', 2);
  end loop;
end;
$$;

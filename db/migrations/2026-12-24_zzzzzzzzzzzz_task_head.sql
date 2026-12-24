-- «Руководитель задачи» (решение владельца 2026-12-24).
--
-- Новая роль участника задачи `head` — рядом с исполнителем, один человек.
-- * Права — как у постановщика: принимает и возвращает работу, меняет срок,
--   людей, описание, отменяет и удаляет (`task_is_manager` → роль manager).
-- * О постановке узнаёт, как исполнитель; о смене статусов в задаче с
--   руководителем — и он, и исполнитель (вид уведомления `task.status` — там,
--   где раньше уведомления не было: взяли в работу, отложили, отменили,
--   возобновили). Просрочка, срок, результат, утренняя сводка — и ему.
-- * Список — `role = 'lead'` (вкладка «Руковожу»); задачи на проверке — в
--   счётчике «ждут проверки» и у постановщика, и у руководителя.
-- * Исполнитель руководителем своей же задачи не бывает: назначили его
--   исполнителем — роль руководителя снимается. Постановщик — может.
--
-- Поставить и сменить — `task_create` (`head`), `task_set_head`; прежняя
-- `task_set_members` руководителя не трогает. Тесты — db/task-head.test.ts.

alter table public.task_members drop constraint if exists task_members_role_check;
alter table public.task_members add constraint task_members_role_check
  check (role in ('creator', 'head', 'assignee', 'coassignee', 'watcher'));
create unique index if not exists task_members_head_uidx on public.task_members (task_id)
  where role = 'head';

-- 1. Права: руководитель задачи — как постановщик ---------------------------------

CREATE OR REPLACE FUNCTION public.task_is_manager(p_task uuid, p_uid uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select public.access_has_right(p_uid, 'tasks.admin')
      or exists (select 1 from public.task_members h
                  where h.task_id = p_task and h.user_id = p_uid and h.role = 'head')
      or exists (select 1 from public.task_members m
                  where m.task_id = p_task and m.user_id <> p_uid
                    and m.user_id = any (public.task_led_user_ids(p_uid)))
      or exists (select 1 from public.tasks t
                  join public.task_project_members pm on pm.project_id = t.project_id
                 where t.id = p_task and pm.user_id = p_uid and pm.role in ('owner', 'moderator'))
$function$;

CREATE OR REPLACE FUNCTION public.task_roles(p_task uuid, p_uid uuid)
 RETURNS text[]
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select coalesce((select array_agg(role order by role) from public.task_members
                    where task_id = p_task and user_id = p_uid), '{}')
      || case when p_uid is not null and public.task_is_manager(p_task, p_uid)
              then array['manager'] else '{}'::text[] end
      || case when p_uid is not null and exists (
                select 1 from public.tasks t
                  join public.task_project_members pm on pm.project_id = t.project_id
                 where t.id = p_task and pm.user_id = p_uid)
              then array['project'] else '{}'::text[] end
      || case when p_uid is not null and exists (
                select 1 from public.tasks t
                  join public.task_members pm on pm.task_id = t.parent_id
                 where t.id = p_task and pm.user_id = p_uid
                   and pm.role in ('creator', 'head', 'assignee', 'coassignee'))
              then array['parent'] else '{}'::text[] end
$function$;

CREATE OR REPLACE FUNCTION public.tasks_project_move_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null or new.project_id is null
     or new.project_id is not distinct from old.project_id then
    return new;
  end if;
  if public.access_has_right(v_uid, 'tasks.admin')
     or exists (select 1 from public.task_members m
                 where m.task_id = new.id and m.user_id = v_uid and m.role in ('creator', 'head'))
     or (old.project_id is not null and public.task_project_manages(old.project_id, v_uid)) then
    return new;
  end if;
  raise exception 'task_project_move_forbidden' using errcode = '42501';
end;
$function$;

-- 2. Постановка и состав --------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.task_create_as(p_uid uuid, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := p_uid;
  v_title text := btrim(coalesce(p->>'title', ''));
  v_assignees uuid[];
  v_order uuid[];
  v_co uuid[] := public.task_uuid_array(p->'coassignees');
  v_watch uuid[] := public.task_uuid_array(p->'watchers');
  v_separate boolean := coalesce(p->>'mode', '') = 'separate';
  v_batch uuid;
  v_deadline timestamptz := nullif(p->>'deadline', '')::timestamptz;
  v_desc jsonb := case when jsonb_typeof(p->'description') = 'array'
                        and jsonb_array_length(p->'description') > 0 then p->'description' end;
  v_lists jsonb := p->'checklists';
  v_task uuid;
  v_number bigint;
  v_out jsonb := '[]'::jsonb;
  a uuid;
  v_shared_list jsonb;
  v_project uuid := nullif(p->>'project_id', '')::uuid;
  v_stage uuid;
  v_review boolean := (p->>'requires_review')::boolean;
  v_parent uuid := nullif(p->>'parent_id', '')::uuid;
  v_src_chat uuid := case when jsonb_typeof(p->'source') = 'object'
                          then nullif(p->'source'->>'chat_id', '')::uuid end;
  v_src_seq bigint := case when jsonb_typeof(p->'source') = 'object'
                           then nullif(p->'source'->>'seq', '')::bigint end;
  v_numbers jsonb := '[]'::jsonb;
  v_head uuid := nullif(p->>'head', '')::uuid;
begin
  if v_uid is null or not public.is_portal_user(v_uid) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if v_project is not null then
    if public.task_project_role(v_project, v_uid) is null
       and not public.access_has_right(v_uid, 'tasks.admin') then
      raise exception 'project_forbidden' using errcode = '42501';
    end if;
    select id into v_stage from public.task_stages where project_id = v_project
     order by sort_order, created_at limit 1;
    if v_review is null then
      select requires_review into v_review from public.task_projects where id = v_project;
    end if;
  end if;
  if char_length(v_title) not between 1 and 300 then
    raise exception 'task_title_invalid' using errcode = '22023';
  end if;
  -- Подзадача — к задаче, которую человек видит.
  if v_parent is not null and cardinality(public.task_roles(v_parent, v_uid)) = 0 then
    raise exception 'task_not_found' using errcode = '42501';
  end if;
  -- Задача из сообщения — из чата, где человек участник.
  if v_src_chat is not null and (
       public.chat_role(v_src_chat, v_uid) is null
       or not exists (select 1 from public.chat_messages cm
                       where cm.chat_id = v_src_chat and cm.seq = v_src_seq
                         and cm.kind = 'text' and cm.deleted_at is null)) then
    raise exception 'task_source_invalid' using errcode = '42501';
  end if;
  -- Порядок исполнителей — как выбрали.
  select coalesce(array_agg(x::uuid order by o), '{}') into v_order
    from jsonb_array_elements_text(case when jsonb_typeof(p->'assignees') = 'array'
                                        then p->'assignees' else '[]' end) with ordinality as e(x, o);
  select coalesce(array_agg(u order by min_o), '{}') into v_assignees
    from (select u, min(o) as min_o from unnest(v_order) with ordinality as z(u, o) group by u) d;
  if cardinality(v_assignees) = 0 then
    v_assignees := array[v_uid];
  end if;
  if cardinality(v_assignees) > 300 then
    raise exception 'task_too_many_assignees' using errcode = '22023';
  end if;
  if v_head is not null and not public.is_portal_user(v_head) then
    raise exception 'task_bad_head' using errcode = '22023';
  end if;
  -- Руководитель — не ещё и соисполнитель или наблюдатель.
  v_co := array_remove(v_co, v_head);
  v_watch := array_remove(v_watch, v_head);
  perform public.access_reach_require(v_uid, 'task', v_assignees || v_co || v_head || array(
    select nullif(i->>'assignee_id', '')::uuid
      from jsonb_array_elements(case when jsonb_typeof(v_lists) = 'array' then v_lists else '[]' end) l
      cross join lateral jsonb_array_elements(
        case when jsonb_typeof(l->'items') = 'array' then l->'items' else '[]' end) i));
  perform public.access_reach_require(v_uid, 'watch', v_watch);
  if v_separate and cardinality(v_assignees) > 1 then
    v_batch := gen_random_uuid();
  end if;

  foreach a in array case when v_separate then v_assignees else array[v_assignees[1]] end loop
    insert into public.tasks (title, description, urgent, deadline, requires_review, created_by, batch_id,
                              project_id, stage_id, recurrence_id, parent_id, source_chat_id, source_seq,
                              result_required)
    values (v_title, v_desc, coalesce((p->>'urgent')::boolean, false), v_deadline,
            coalesce(v_review, false), v_uid, v_batch, v_project, v_stage,
            nullif(p->>'recurrence_id', '')::uuid, v_parent, v_src_chat,
            case when v_src_chat is not null then v_src_seq end,
            coalesce((p->>'result_required')::boolean, false))
    returning id, number into v_task, v_number;
    insert into public.task_members (task_id, user_id, role, added_by) values (v_task, v_uid, 'creator', v_uid);
    if v_head is not null and v_head <> a then
      insert into public.task_members (task_id, user_id, role, added_by) values (v_task, v_head, 'head', v_uid);
    end if;
    if v_separate then
      perform public.task_put_members(v_task, v_uid, a, v_co, v_watch);
    else
      perform public.task_put_members(v_task, v_uid, a, array_remove(v_assignees[2:], v_head) || v_co, v_watch);
    end if;
    perform public.task_put_checklists(v_task, v_uid, v_lists);
    -- Общая задача на нескольких: пункт на каждого исполнителя.
    if not v_separate and cardinality(v_assignees) > 1 then
      select jsonb_build_array(jsonb_build_object('title', 'Исполнители', 'items',
               jsonb_agg(jsonb_build_object('text', public.chat_display_name(u), 'assignee_id', u)
                         order by o)))
        into v_shared_list
        from unnest(v_assignees) with ordinality as z(u, o);
      perform public.task_put_checklists(v_task, v_uid, v_shared_list);
    end if;
    perform public.task_put_files(v_task, v_uid, p->'files');
    if jsonb_typeof(p->'reminder') = 'object' then
      perform public.task_put_reminder(v_task, v_uid, nullif(p->'reminder'->>'remind_at', '')::timestamptz,
                                       nullif(p->'reminder'->>'before_minutes', '')::int);
    end if;
    insert into public.task_user_state (task_id, user_id, seen_at) values (v_task, v_uid, now());
    perform public.task_event(v_task, v_uid, 'created',
      jsonb_build_object('batch_id', v_batch, 'deadline', v_deadline));
    perform public.task_notify(v_task, m.user_id,
              'task.assigned',
              case m.role when 'assignee' then 'Вам поставили задачу'
                          when 'head' then 'Вы руководитель задачи'
                          else 'Вы соисполнитель задачи' end,
              v_uid, 'mine')
       from public.task_members m
      where m.task_id = v_task and m.role in ('assignee', 'coassignee', 'head');
    perform public.task_broadcast(v_task);
    if v_parent is not null then
      perform public.task_event(v_parent, v_uid, 'subtask',
        jsonb_build_object('number', v_number, 'title', v_title));
    end if;
    v_out := v_out || jsonb_build_object('id', v_task, 'number', v_number);
    v_numbers := v_numbers || to_jsonb(v_number);
  end loop;
  if v_parent is not null then
    perform public.task_touch(v_parent, v_uid);
    perform public.task_broadcast(v_parent);
  end if;
  -- В чате сообщения — строка «Поставлена задача #N» со ссылкой на сообщение.
  if v_src_chat is not null then
    perform public.chat_system_message(v_src_chat, v_uid,
      jsonb_build_object('type', 'task_created', 'title', v_title, 'seq', v_src_seq,
                         'numbers', (select coalesce(jsonb_agg(x), '[]') from (
                                       select x from jsonb_array_elements(v_numbers) x limit 20) z),
                         'count', jsonb_array_length(v_numbers)));
    perform public.chat_broadcast(v_src_chat, jsonb_build_object('type', 'message'));
  end if;
  return jsonb_build_object('tasks', v_out, 'batch_id', v_batch);
end;
$function$;

CREATE OR REPLACE FUNCTION public.task_set_members(p_task uuid, p_assignee uuid, p_coassignees uuid[], p_watchers uuid[])
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  r record;
  v_before jsonb;
  v_after jsonb;
  v_added jsonb;
  v_removed jsonb;
  x record;
  v_head uuid;
begin
  select * into r from public.task_require(p_task, 'boss');
  select coalesce(jsonb_agg(jsonb_build_object('user_id', user_id, 'role', role)), '[]') into v_before
    from public.task_members where task_id = p_task and role <> 'creator';
  -- Проверяются только новые: кто уже в задаче, остаётся.
  perform public.access_reach_require(r.uid, 'task', array(
    select u from unnest(array[p_assignee] || coalesce(p_coassignees, '{}')) u
     where not exists (select 1 from public.task_members m
                        where m.task_id = p_task and m.user_id = u and m.role in ('assignee', 'coassignee'))));
  perform public.access_reach_require(r.uid, 'watch', array(
    select u from unnest(p_watchers) u
     where not exists (select 1 from public.task_members m where m.task_id = p_task and m.user_id = u)));
  -- Руководителя меняет task_set_head; стал исполнителем — больше не руководитель.
  select user_id into v_head from public.task_members where task_id = p_task and role = 'head';
  delete from public.task_members
   where task_id = p_task and role <> 'creator' and (role <> 'head' or user_id = p_assignee);
  perform public.task_put_members(p_task, r.uid, p_assignee,
    array_remove(p_coassignees, v_head), array_remove(p_watchers, v_head));
  select coalesce(jsonb_agg(jsonb_build_object('user_id', user_id, 'role', role)), '[]') into v_after
    from public.task_members where task_id = p_task and role <> 'creator';
  select coalesce(jsonb_agg(e), '[]') into v_added
    from jsonb_array_elements(v_after) e where not v_before @> jsonb_build_array(e);
  select coalesce(jsonb_agg(e), '[]') into v_removed
    from jsonb_array_elements(v_before) e where not v_after @> jsonb_build_array(e);
  if v_added = '[]'::jsonb and v_removed = '[]'::jsonb then
    return;
  end if;
  perform public.task_event(p_task, r.uid, 'members',
    jsonb_build_object('added', v_added, 'removed', v_removed));
  for x in select (e->>'user_id')::uuid as u, e->>'role' as role from jsonb_array_elements(v_added) e loop
    if x.role in ('assignee', 'coassignee') then
      perform public.task_notify(p_task, x.u, 'task.assigned',
        case x.role when 'assignee' then 'Вам поставили задачу' else 'Вы соисполнитель задачи' end,
        r.uid, 'mine');
    end if;
  end loop;
  perform public.task_touch(p_task, r.uid);
  perform public.task_broadcast(p_task,
    array(select (e->>'user_id')::uuid from jsonb_array_elements(v_removed) e));
end;
$function$;

create or replace function public.task_set_head(p_task uuid, p_user uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  r record;
  v_old uuid;
  v_removed jsonb;
begin
  select * into r from public.task_require(p_task, 'boss');
  perform 1 from public.tasks where id = p_task for update;
  select user_id into v_old from public.task_members where task_id = p_task and role = 'head';
  if v_old is not distinct from p_user then
    return;
  end if;
  if p_user is not null then
    if not public.is_portal_user(p_user)
       or exists (select 1 from public.task_members
                   where task_id = p_task and user_id = p_user and role = 'assignee') then
      raise exception 'task_bad_head' using errcode = '22023';
    end if;
    if not exists (select 1 from public.task_members
                    where task_id = p_task and user_id = p_user and role in ('creator', 'coassignee')) then
      perform public.access_reach_require(r.uid, 'task', array[p_user]);
    end if;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('user_id', m.user_id, 'role', m.role)), '[]') into v_removed
    from public.task_members m
   where m.task_id = p_task
     and (m.role = 'head' or m.user_id = p_user and m.role in ('coassignee', 'watcher'));
  delete from public.task_members m
   where m.task_id = p_task
     and (m.role = 'head' or m.user_id = p_user and m.role in ('coassignee', 'watcher'));
  if p_user is not null then
    insert into public.task_members (task_id, user_id, role, added_by) values (p_task, p_user, 'head', r.uid);
  end if;
  perform public.task_event(p_task, r.uid, 'members', jsonb_build_object(
    'added', case when p_user is null then '[]'::jsonb
                  else jsonb_build_array(jsonb_build_object('user_id', p_user, 'role', 'head')) end,
    'removed', v_removed));
  if p_user is not null then
    perform public.task_notify(p_task, p_user, 'task.assigned', 'Вы руководитель задачи', r.uid, 'mine');
  end if;
  perform public.task_touch(p_task, r.uid);
  perform public.task_broadcast(p_task, array_remove(array[v_old], null));
end;
$$;
revoke all on function public.task_set_head(uuid, uuid) from public, anon;
grant execute on function public.task_set_head(uuid, uuid) to authenticated, service_role;
comment on function public.task_set_head(uuid, uuid) is
  'Назначить или снять (null) руководителя задачи — постановщик, руководитель, ведущий проекта';

CREATE OR REPLACE FUNCTION public.task_watch(p_task uuid, p_on boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  r record;
begin
  select * into r from public.task_require(p_task, 'view');
  if p_on then
    if not r.roles && array['assignee', 'coassignee', 'watcher', 'head'] then
      insert into public.task_members (task_id, user_id, role, added_by) values (p_task, r.uid, 'watcher', r.uid);
    end if;
  else
    delete from public.task_members where task_id = p_task and user_id = r.uid and role = 'watcher';
  end if;
  perform public.task_broadcast(p_task, array[r.uid]);
end;
$function$;

CREATE OR REPLACE FUNCTION public.task_check_item_save(p_checklist uuid, p_id uuid, p_text text, p_assignee uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  r record;
  v_task uuid;
  v_id uuid := p_id;
  v_text text := btrim(coalesce(p_text, ''));
  v_prev uuid;
begin
  select task_id into v_task from public.task_checklists where id = p_checklist;
  if v_task is null then
    raise exception 'task_not_found' using errcode = '42501';
  end if;
  select * into r from public.task_require(v_task, 'worker');
  if char_length(v_text) not between 1 and 1000 then
    raise exception 'task_item_invalid' using errcode = '22023';
  end if;
  if p_assignee is not null and not public.is_portal_user(p_assignee) then
    raise exception 'task_bad_assignee' using errcode = '22023';
  end if;
  if p_assignee is not null
     and not exists (select 1 from public.task_members
                      where task_id = v_task and user_id = p_assignee and role in ('assignee', 'coassignee', 'head'))
     and p_assignee is distinct from (select assignee_id from public.task_checklist_items where id = v_id) then
    perform public.access_reach_require(r.uid, 'task', array[p_assignee]);
  end if;
  if v_id is null then
    if (select count(*) from public.task_checklist_items where checklist_id = p_checklist) >= 200 then
      raise exception 'task_too_many_items' using errcode = '22023';
    end if;
    insert into public.task_checklist_items (checklist_id, task_id, text, sort_order, assignee_id)
    values (p_checklist, v_task, v_text,
            coalesce((select max(sort_order) + 1 from public.task_checklist_items
                       where checklist_id = p_checklist), 1), p_assignee)
    returning id into v_id;
  else
    select assignee_id into v_prev from public.task_checklist_items where id = v_id and checklist_id = p_checklist;
    update public.task_checklist_items set text = v_text, assignee_id = p_assignee
     where id = v_id and checklist_id = p_checklist;
  end if;
  if p_assignee is not null and p_assignee is distinct from v_prev then
    if not exists (select 1 from public.task_members
                    where task_id = v_task and user_id = p_assignee and role <> 'creator') then
      delete from public.task_members where task_id = v_task and user_id = p_assignee and role = 'watcher';
      insert into public.task_members (task_id, user_id, role, added_by)
      values (v_task, p_assignee, 'coassignee', r.uid) on conflict do nothing;
      perform public.task_event(v_task, r.uid, 'members',
        jsonb_build_object('added', jsonb_build_array(jsonb_build_object('user_id', p_assignee, 'role', 'coassignee')),
                           'removed', '[]'::jsonb));
    end if;
    perform public.task_notify(v_task, p_assignee, 'task.assigned', 'Вам пункт чек-листа: ' || left(v_text, 100),
                               r.uid, 'mine');
  end if;
  perform public.task_broadcast(v_task);
  return v_id;
end;
$function$;

-- 3. Уведомления ----------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.task_set_status(p_task uuid, p_action text, p_comment text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  r record;
  t public.tasks;
  v_boss boolean;
  v_worker boolean;
  v_to text;
  v_who uuid;
  v_led boolean;
  v_kind text;
  v_title text;
  v_level text := 'all';
  v_tell text[] := '{}';
begin
  select * into r from public.task_require(p_task, 'view');
  select * into t from public.tasks where id = p_task for update;
  v_boss := r.roles && array['creator', 'manager'];
  v_worker := v_boss or r.roles && array['assignee', 'coassignee'];

  if p_action = 'start' and v_worker and t.status in ('new', 'deferred') then
    v_to := 'in_progress';
  elsif p_action = 'defer' and v_worker and t.status in ('new', 'in_progress') then
    v_to := 'deferred';
  elsif p_action = 'complete' and (v_boss or 'assignee' = any (r.roles))
        and t.status in ('new', 'in_progress', 'deferred') then
    v_to := case when t.requires_review and not v_boss then 'review' else 'done' end;
  elsif p_action = 'accept' and v_boss and t.status = 'review' then
    v_to := 'done';
  elsif p_action = 'return' and v_boss and t.status in ('review', 'done') then
    if t.status = 'review' and coalesce(btrim(p_comment), '') = '' then
      raise exception 'task_comment_required' using errcode = '22023';
    end if;
    v_to := 'in_progress';
  elsif p_action = 'cancel' and v_boss and t.status not in ('done', 'cancelled') then
    v_to := 'cancelled';
  elsif p_action = 'reopen' and (v_boss or 'assignee' = any (r.roles)) and t.status in ('done', 'cancelled') then
    v_to := 'in_progress';
  else
    raise exception 'task_status_forbidden' using errcode = '42501';
  end if;
  -- «Нужен результат»: завершить — только с написанным результатом.
  if p_action = 'complete' and t.result_required and t.result_text is null then
    raise exception 'task_result_required' using errcode = '22023';
  end if;

  update public.tasks
     set status = v_to,
         completed_at = case when v_to in ('done', 'cancelled') then now() end
   where id = p_task;
  perform public.task_event(p_task, r.uid, 'status',
    jsonb_build_object('from', t.status, 'to', v_to, 'action', p_action), p_comment);

  -- Есть руководитель — о каждой смене статуса узнают и он, и исполнитель;
  -- «Принята» и «Отменена» не постановщиком — и постановщик.
  v_led := exists (select 1 from public.task_members where task_id = p_task and role = 'head');
  if v_to = 'review' then
    v_kind := 'task.review'; v_title := 'Задача ждёт проверки'; v_level := 'mine';
    v_tell := array['creator', 'head'];
  elsif v_to = 'done' and p_action = 'accept' then
    v_kind := 'task.accepted'; v_title := 'Задача принята';
    v_tell := case when v_led then array['assignee', 'head', 'creator'] else array['assignee'] end;
  elsif v_to = 'done' then
    v_kind := 'task.done'; v_title := 'Задача завершена';
    v_tell := case when v_led then array['creator', 'head', 'assignee'] else array['creator'] end;
  elsif p_action = 'return' then
    v_kind := 'task.returned'; v_title := 'Задачу вернули на доработку'; v_level := 'mine';
    v_tell := array['assignee', 'coassignee', 'head'];
  elsif v_led then
    v_kind := 'task.status';
    v_title := case p_action when 'start' then 'Задачу взяли в работу'
                             when 'defer' then 'Задачу отложили'
                             when 'cancel' then 'Задачу отменили'
                             else 'Задачу возобновили' end;
    v_tell := case when p_action = 'cancel' then array['assignee', 'head', 'creator']
                   else array['assignee', 'head'] end;
  end if;
  for v_who in select distinct user_id from public.task_members
                where task_id = p_task and role = any (v_tell) loop
    perform public.task_notify(p_task, v_who, v_kind, v_title, r.uid, v_level);
  end loop;

  -- Родительской задаче — строка истории о завершённой подзадаче.
  if t.parent_id is not null and v_to in ('done', 'cancelled') then
    perform public.task_event(t.parent_id, r.uid, 'subtask_status',
      jsonb_build_object('number', t.number, 'title', t.title, 'to', v_to));
    perform public.task_broadcast(t.parent_id);
  end if;
  perform public.task_touch(p_task, r.uid);
  select * into t from public.tasks where id = p_task;
  return public.task_json(t, r.uid, true);
end;
$function$;;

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
        for v_creator in select distinct user_id from public.task_members
                          where task_id = p_task and role in ('creator', 'head') loop
          perform public.task_notify(p_task, v_creator, 'task.deadline',
            case when t.deadline is null then 'Исполнитель поставил срок' else 'Исполнитель перенёс срок' end, r.uid, 'all');
        end loop;
      else
        perform public.task_notify(p_task, m.user_id, 'task.deadline', 'Срок задачи изменён', r.uid, 'all')
           from (select distinct on (x.user_id) x.* from public.task_members x
                  where x.task_id = p_task and x.role in ('assignee', 'head', 'creator')
                  order by x.user_id, x.role <> 'assignee', x.role <> 'head') m where m.task_id = p_task
            and (m.role in ('assignee', 'head')
                 or m.role = 'creator' and exists (select 1 from public.task_members h
                                                    where h.task_id = p_task and h.role = 'head'));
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

CREATE OR REPLACE FUNCTION public.task_set_result(p_task uuid, p_text text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  r record;
  t public.tasks;
  v_text text := nullif(btrim(coalesce(p_text, '')), '');
begin
  select * into r from public.task_require(p_task, 'worker');
  select * into t from public.tasks where id = p_task for update;
  if char_length(v_text) > 5000 then
    raise exception 'task_result_invalid' using errcode = '22023';
  end if;
  if v_text is distinct from t.result_text then
    update public.tasks
       set result_text = v_text,
           result_by = case when v_text is null then null else r.uid end,
           result_at = case when v_text is null then null else now() end
     where id = p_task;
    perform public.task_event(p_task, r.uid, 'result',
      jsonb_build_object('cleared', v_text is null));
    -- Постановщику — что получилось, пока задача в работе (при завершении
    -- результат и так придёт в «Задача завершена» / «ждёт проверки»).
    if v_text is not null and t.status in ('new', 'in_progress', 'deferred') then
      perform public.task_notify(p_task, m.user_id, 'task.result', 'Исполнитель записал результат', r.uid, 'all')
         from (select distinct x.user_id from public.task_members x
                where x.task_id = p_task and x.role in ('creator', 'head')) m;
    end if;
    perform public.task_touch(p_task, r.uid);
  end if;
  select * into t from public.tasks where id = p_task;
  return public.task_json(t, r.uid, true);
end;
$function$;

CREATE OR REPLACE FUNCTION public.task_tick(p_now timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  r record;
  v_soon integer := 0;
  v_overdue integer := 0;
  v_reminders integer := 0;
  v_digests integer := 0;
  v_local timestamp;
begin
  -- Срок через час — исполнителю и соисполнителям (если задачу ставили не впритык).
  for r in
    update public.tasks t set soon_notified_at = p_now
     where t.id in (select id from public.tasks
                     where status in ('new', 'in_progress') and soon_notified_at is null
                       and deadline > p_now and deadline <= p_now + interval '1 hour'
                       and created_at < deadline - interval '1 hour'
                     limit 500)
    returning t.id
  loop
    perform public.task_notify(r.id, m.user_id, 'task.soon', 'Срок задачи через час', null, 'mine')
       from public.task_members m where m.task_id = r.id and m.role in ('assignee', 'coassignee');
    v_soon := v_soon + 1;
  end loop;

  -- Просрочена — один раз, исполнителю, соисполнителям и руководителю задачи.
  for r in
    update public.tasks t set overdue_notified_at = p_now
     where t.id in (select id from public.tasks
                     where status not in ('done', 'cancelled') and overdue_notified_at is null
                       and deadline <= p_now
                     limit 500)
    returning t.id, t.status
  loop
    if r.status in ('new', 'in_progress', 'deferred') then
      perform public.task_notify(r.id, m.user_id, 'task.overdue', 'Задача просрочена', null, 'mine')
         from public.task_members m where m.task_id = r.id and m.role in ('assignee', 'coassignee', 'head');
      perform public.task_broadcast(r.id);
      v_overdue := v_overdue + 1;
    end if;
  end loop;

  -- Свои напоминания.
  for r in
    update public.task_reminders rm set sent_at = p_now
     where rm.id in (select id from public.task_reminders
                      where sent_at is null and remind_at <= p_now limit 500)
    returning rm.task_id, rm.user_id
  loop
    if exists (select 1 from public.tasks where id = r.task_id and status not in ('done', 'cancelled'))
       and cardinality(public.task_roles(r.task_id, r.user_id)) > 0 then
      perform public.task_notify(r.task_id, r.user_id, 'task.reminder', 'Напоминание о задаче', null, 'mine');
      v_reminders := v_reminders + 1;
    end if;
  end loop;

  -- Сводка постановщику и руководителю задачи: просроченное у исполнителей, раз в день с 9:00 его
  -- времени.
  for r in
    select m.user_id, count(distinct t.id) as n, bool_or(m.role = 'creator') as own,
           coalesce(max(s.timezone), 'Europe/Moscow') as tz
      from public.task_members m
      join public.tasks t on t.id = m.task_id
      left join public.portal_user_settings s on s.user_id = m.user_id
      left join public.task_user_state st on st.task_id = t.id and st.user_id = m.user_id
     where m.role in ('creator', 'head')
       and t.status in ('new', 'in_progress', 'deferred') and t.deadline < p_now
       and coalesce(st.notify, 'all') = 'all'
       and not exists (select 1 from public.task_members a
                        where a.task_id = t.id and a.role = 'assignee' and a.user_id = m.user_id)
     group by m.user_id
  loop
    v_local := p_now at time zone r.tz;
    continue when extract(hour from v_local) < 9;
    continue when exists (select 1 from public.task_digest_log
                           where user_id = r.user_id and day = v_local::date);
    insert into public.task_digest_log (user_id, day) values (r.user_id, v_local::date);
    perform public.notif_send(r.user_id, 'task.digest', 'Просроченные задачи у исполнителей',
      r.n || ' ' || case when r.n % 10 = 1 and r.n % 100 <> 11 then 'задача просрочена'
                         when r.n % 10 between 2 and 4 and r.n % 100 not between 12 and 14
                              then 'задачи просрочены'
                         else 'задач просрочено' end,
      '/tasks?role=' || case when r.own then 'assigned' else 'lead' end || '&deadline=overdue', null, 'taskdigest');
    v_digests := v_digests + 1;
  end loop;
  delete from public.task_digest_log where day < (p_now - interval '30 days')::date;

  return jsonb_build_object('recurring', public.task_recurrence_tick(p_now), 'soon', v_soon, 'overdue', v_overdue, 'reminders', v_reminders,
                            'digests', v_digests);
end;
$function$;

-- 4. Списки и счётчики ----------------------------------------------------------------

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
  v_desc boolean := coalesce(p0->>'dir', '') = 'desc';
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
             order by case when not v_desc then k.v end asc nulls last,
                      case when v_desc then k.v end desc nulls last,
                      (t.status in ('done', 'cancelled')),
                      case when t.status in ('done', 'cancelled') then t.completed_at end desc nulls last,
                      case when v_sort = 'urgent' then t.urgent end desc nulls last,
                      case when v_sort = 'created' then t.number end desc nulls last,
                      case when v_sort = 'deadline' and v_desc then t.deadline end desc nulls last,
                      t.deadline asc nulls last, t.urgent desc, t.created_at desc, t.number desc) as rn
      from base join public.tasks t on t.id = base.task_id
      -- Ключ сортировки по столбцу; у «Порядка» (срок, срочные, новые) его нет.
      cross join lateral (
        select case v_sort
                 when 'title' then translate(lower(btrim(t.title)), 'ё', 'е')
                 when 'status' then array_position(
                   array['new', 'in_progress', 'review', 'deferred', 'done', 'cancelled'], t.status)::text
                 when 'assignee' then (
                   select (select translate(lower(nullif(btrim(pr.full_name), '')), 'ё', 'е')
                             from public.profiles pr where pr.id = x.user_id)
                     from public.task_members x
                    where x.task_id = t.id and x.role = 'assignee' limit 1)
                 when 'creator' then (
                   select (select translate(lower(nullif(btrim(pr.full_name), '')), 'ё', 'е')
                             from public.profiles pr where pr.id = x.user_id)
                     from public.task_members x
                    where x.task_id = t.id and x.role = 'creator' limit 1)
               end as v) k
     where (v_role = 'all' and (cardinality(base.roles) > 0 or v_all or v_project_ok or v_team)
            or v_role = 'do' and 'assignee' = any (base.roles)
            or v_role = 'help' and 'coassignee' = any (base.roles)
            or v_role = 'assigned' and 'creator' = any (base.roles) and not 'assignee' = any (base.roles)
            or v_role = 'lead' and 'head' = any (base.roles)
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

CREATE OR REPLACE FUNCTION public.task_counters()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with mine as (
    select t.id, t.status, t.deadline, t.activity_at, m.role
      from public.task_members m join public.tasks t on t.id = m.task_id
     where m.user_id = auth.uid()
  ),
  flags as (
    select mine.id,
           bool_or(role = 'assignee' and status in ('new', 'in_progress', 'deferred') and deadline < now()) as overdue,
           bool_or(role in ('creator', 'head') and status = 'review') as review,
           bool_or(role = 'creator' and status = 'review') as review_own,
           bool_or(role = 'head' and status = 'review') as review_lead,
           bool_or(role in ('assignee', 'coassignee', 'head') and status not in ('done', 'cancelled')
                   and not exists (select 1 from public.task_user_state s
                                    where s.task_id = mine.id and s.user_id = auth.uid()
                                      and s.seen_at >= mine.activity_at)) as unseen
      from mine group by mine.id
  )
  select jsonb_build_object(
    'overdue', count(*) filter (where overdue),
    'review', count(*) filter (where review),
    'review_own', count(*) filter (where review_own),
    'review_lead', count(*) filter (where review_lead),
    'unseen', count(*) filter (where unseen),
    'badge', count(*) filter (where overdue or review or unseen),
    'checklist', (select count(distinct i.task_id)
                    from public.task_checklist_items i
                    join public.tasks t on t.id = i.task_id
                   where i.assignee_id = auth.uid() and i.done_at is null
                     and t.status not in ('done', 'cancelled')),
    'leader', exists (select 1 from public.org_unit_members u
                       where u.user_id = auth.uid() and u.member_role in ('head', 'deputy'))
              or coalesce(public.access_has_right(auth.uid(), 'tasks.admin'), false))
    from flags
$function$;

CREATE OR REPLACE FUNCTION public.task_recurrences_list()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := public.chat_require_portal();
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', r.id, 'task', r.task, 'title', r.task->>'title',
             'owner_id', r.owner_id, 'mine', r.owner_id = v_uid,
             'my_role', case when r.task->>'head' = v_uid::text then 'head'
                             when coalesce(r.task->'assignees' ? v_uid::text, false) then 'assignee'
                             when coalesce(r.task->'coassignees' ? v_uid::text, false) then 'coassignee'
                             when coalesce(r.task->'watchers' ? v_uid::text, false) then 'watcher' end,
             'project', case when nullif(r.task->>'project_id', '') is not null
                             then public.task_project_brief((r.task->>'project_id')::uuid) end,
             'rule', r.rule, 'at_time', to_char(r.at_time, 'HH24:MI'),
             'tz', r.tz, 'mode', r.mode, 'active', r.active, 'next_run_at', r.next_run_at,
             'last_run_at', r.last_run_at,
             'last_error', case when r.owner_id = v_uid then r.last_error end,
             'last_task', case when r.owner_id = v_uid
               then (select jsonb_build_object('number', t.number, 'status', t.status)
                       from public.tasks t where t.id = r.last_task_id)
               else (select jsonb_build_object('number', t.number, 'status', t.status)
                       from public.tasks t
                      where t.recurrence_id = r.id
                        and exists (select 1 from public.task_members m
                                     where m.task_id = t.id and m.user_id = v_uid)
                      order by t.created_at desc limit 1) end)
           order by r.active desc, r.next_run_at nulls last)
      from public.task_recurrences r
     where r.owner_id = v_uid
        or (r.active and (r.task->'assignees' ? v_uid::text
                       or r.task->>'head' = v_uid::text
                       or r.task->'coassignees' ? v_uid::text
                       or r.task->'watchers' ? v_uid::text))), '[]');
end;
$function$;

-- 5. Передача задач сотрудника ----------------------------------------------------------

CREATE OR REPLACE FUNCTION public.task_transfer_all(p_from uuid, p_to uuid, p_roles text[] DEFAULT ARRAY['assignee'::text])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := public.chat_require_portal();
  v_roles text[] := coalesce(p_roles, array['assignee']);
  v_reason constant text := 'Передача задач сотрудника';
  v_task uuid;
  v_touched uuid[] := '{}';
  v_work uuid[] := '{}';
  v_assignee integer := 0;
  v_creator integer := 0;
  v_co integer := 0;
  v_head integer := 0;
  v_added jsonb;
  v_name text;
begin
  if not public.task_transfer_allowed(v_uid, p_from) then
    raise exception 'task_transfer_forbidden' using errcode = '42501';
  end if;
  if p_to is null or p_to = p_from or not public.is_portal_user(p_to) then
    raise exception 'task_bad_assignee' using errcode = '22023';
  end if;
  if cardinality(v_roles) = 0 or not v_roles <@ array['assignee', 'creator', 'coassignee', 'head'] then
    raise exception 'task_transfer_invalid' using errcode = '22023';
  end if;

  perform public.access_reach_require(v_uid, 'task', array[p_to]);

  if 'assignee' = any (v_roles) then
    for v_task in
      select t.id from public.task_members m join public.tasks t on t.id = m.task_id
       where m.user_id = p_from and m.role = 'assignee' and t.status not in ('done', 'cancelled')
       order by t.number for update of t
    loop
      delete from public.task_members where task_id = v_task and user_id = p_from and role = 'assignee';
      delete from public.task_members where task_id = v_task and user_id = p_to and role <> 'creator';
      insert into public.task_members (task_id, user_id, role, added_by)
      values (v_task, p_to, 'assignee', v_uid);
      perform public.task_event(v_task, v_uid, 'delegated',
        jsonb_build_object('from', p_from, 'to', p_to), v_reason);
      v_assignee := v_assignee + 1;
      v_touched := v_touched || v_task;
      v_work := v_work || v_task;
    end loop;
  end if;

  if 'coassignee' = any (v_roles) then
    for v_task in
      select t.id from public.task_members m join public.tasks t on t.id = m.task_id
       where m.user_id = p_from and m.role = 'coassignee' and t.status not in ('done', 'cancelled')
       order by t.number for update of t
    loop
      delete from public.task_members where task_id = v_task and user_id = p_from and role = 'coassignee';
      v_added := '[]'::jsonb;
      if not exists (select 1 from public.task_members
                      where task_id = v_task and user_id = p_to and role <> 'creator') then
        insert into public.task_members (task_id, user_id, role, added_by)
        values (v_task, p_to, 'coassignee', v_uid);
        v_added := jsonb_build_array(jsonb_build_object('user_id', p_to, 'role', 'coassignee'));
      end if;
      perform public.task_event(v_task, v_uid, 'members',
        jsonb_build_object('added', v_added,
          'removed', jsonb_build_array(jsonb_build_object('user_id', p_from, 'role', 'coassignee'))),
        v_reason);
      v_co := v_co + 1;
      v_touched := v_touched || v_task;
      v_work := v_work || v_task;
    end loop;
  end if;

  if 'head' = any (v_roles) then
    for v_task in
      select t.id from public.task_members m join public.tasks t on t.id = m.task_id
       where m.user_id = p_from and m.role = 'head' and t.status not in ('done', 'cancelled')
       order by t.number for update of t
    loop
      delete from public.task_members where task_id = v_task and user_id = p_from and role = 'head';
      v_added := '[]'::jsonb;
      if not exists (select 1 from public.task_members
                      where task_id = v_task and user_id = p_to and role = 'assignee') then
        delete from public.task_members
         where task_id = v_task and user_id = p_to and role in ('coassignee', 'watcher');
        insert into public.task_members (task_id, user_id, role, added_by) values (v_task, p_to, 'head', v_uid);
        v_added := jsonb_build_array(jsonb_build_object('user_id', p_to, 'role', 'head'));
      end if;
      perform public.task_event(v_task, v_uid, 'members',
        jsonb_build_object('added', v_added,
          'removed', jsonb_build_array(jsonb_build_object('user_id', p_from, 'role', 'head'))),
        v_reason);
      v_head := v_head + 1;
      v_touched := v_touched || v_task;
    end loop;
  end if;

  if 'creator' = any (v_roles) then
    for v_task in
      select t.id from public.task_members m join public.tasks t on t.id = m.task_id
       where m.user_id = p_from and m.role = 'creator' and t.status not in ('done', 'cancelled')
       order by t.number for update of t
    loop
      update public.task_members set user_id = p_to, added_by = v_uid, added_at = now()
       where task_id = v_task and user_id = p_from and role = 'creator';
      perform public.task_event(v_task, v_uid, 'creator',
        jsonb_build_object('from', p_from, 'to', p_to), v_reason);
      v_creator := v_creator + 1;
      v_touched := v_touched || v_task;
    end loop;
  end if;

  -- Его неотмеченные пункты чек-листов в переданных задачах — новому человеку.
  update public.task_checklist_items
     set assignee_id = p_to
   where task_id = any (v_work) and assignee_id = p_from and done_at is null;

  for v_task in select distinct x from unnest(v_touched) x loop
    perform public.task_touch(v_task, v_uid);
    perform public.task_broadcast(v_task, array[p_from]);
  end loop;

  if v_assignee + v_co + v_creator + v_head > 0 then
    select coalesce(nullif(btrim(pr.full_name), ''), 'сотрудника') into v_name
      from public.profiles pr where pr.id = p_from;
    perform public.notif_send(p_to, 'task.assigned', 'Вам передали задачи',
      'Задачи ' || coalesce(v_name, 'сотрудника') || ': исполнитель — ' || v_assignee
        || ', соисполнитель — ' || v_co || ', постановщик — ' || v_creator
        || case when v_head > 0 then ', руководитель — ' || v_head else '' end,
      case when v_assignee > 0 then '/tasks?role=do'
           when v_creator > 0 then '/tasks?role=assigned'
           when v_head > 0 then '/tasks?role=lead' else '/tasks?role=help' end,
      v_uid);
  end if;
  return jsonb_build_object('assignee', v_assignee, 'creator', v_creator, 'coassignee', v_co, 'head', v_head);
end;
$function$;

CREATE OR REPLACE FUNCTION public.task_transfer_preview(p_from uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := public.chat_require_portal();
begin
  if not public.task_transfer_allowed(v_uid, p_from) then
    raise exception 'task_transfer_forbidden' using errcode = '42501';
  end if;
  return (
    select jsonb_build_object(
             'assignee', count(*) filter (where m.role = 'assignee'),
             'creator', count(*) filter (where m.role = 'creator'),
             'coassignee', count(*) filter (where m.role = 'coassignee'),
             'head', count(*) filter (where m.role = 'head'))
      from public.task_members m join public.tasks t on t.id = m.task_id
     where m.user_id = p_from and t.status not in ('done', 'cancelled'));
end;
$function$;

CREATE OR REPLACE FUNCTION public.task_transfer_sources()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := public.chat_require_portal();
  v_admin boolean := coalesce(public.access_has_right(v_uid, 'tasks.admin'), false);
  v_led uuid[] := array_remove(public.task_led_user_ids(v_uid), v_uid);
begin
  return (
    select coalesce(jsonb_agg(jsonb_build_object('user_id', x.user_id, 'name', x.name, 'open', x.open_count)
                              order by x.name), '[]'::jsonb)
      from (
        select m.user_id,
               coalesce(nullif(btrim(pr.full_name), ''), 'Бывший сотрудник') as name,
               count(distinct t.id) as open_count
          from public.task_members m
          join public.tasks t on t.id = m.task_id
          left join public.profiles pr on pr.id = m.user_id
         where m.role in ('assignee', 'creator', 'coassignee', 'head')
           and t.status not in ('done', 'cancelled')
           and (v_admin or m.user_id = any (v_led))
           and not public.is_portal_user(m.user_id)
         group by m.user_id, pr.full_name
      ) x);
end;
$function$;

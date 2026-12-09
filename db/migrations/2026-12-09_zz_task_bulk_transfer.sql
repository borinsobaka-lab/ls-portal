-- ============================================================================
-- Задачи: массовые действия и передача задач сотрудника (2026-12-09).
--
-- `task_bulk(p_tasks, p, p_reason)` — одно действие над несколькими задачами
-- (до 200): `assignee` (передать — как `task_delegate`), `deadline`,
-- `project_id`, `urgent` (как `task_update`), `status` — `complete` или
-- `cancel` (как `task_set_status`). Права — те же, что у действия над одной
-- задачей: каждая задача меняется своей функцией в своей точке сохранения;
-- не получилось — задача пропускается и попадает в `failed` (номер и
-- название — только если человек её видит).
--
-- Передача задач сотрудника (увольнение, перевод, отпуск):
--   * `task_transfer_preview(p_from)` — сколько у человека открытых задач по
--     ролям;
--   * `task_transfer_all(p_from, p_to, p_roles)` — открытые задачи человека
--     переходят другому: `assignee` (прежний исполнитель из задачи уходит),
--     `creator` (постановщик), `coassignee`; его неотмеченные пункты
--     чек-листов в этих задачах — тоже. В истории — «передал(а) задачу» /
--     «постановщик»; новому — одно уведомление на всю передачу;
--   * `task_transfer_sources()` — люди без доступа к порталу, у которых
--     остались открытые задачи (их нет в справочнике «Компании»).
-- Передаёт «Администратор задач» (`tasks.admin`) — задачи любого человека,
-- и руководитель или заместитель — задачи людей своих подразделений и ниже
-- (`task_transfer_allowed`). Таблицы закрыты браузеру. Идемпотентно.
-- ============================================================================

create or replace function public.task_bulk(p_tasks uuid[], p jsonb, p_reason text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := public.chat_require_portal();
  p0 jsonb := coalesce(p, '{}'::jsonb);
  v_patch jsonb;
  v_task uuid;
  v_ok integer := 0;
  v_failed jsonb := '[]'::jsonb;
  v_err text;
begin
  if cardinality(coalesce(p_tasks, '{}')) = 0 then
    return jsonb_build_object('ok', 0, 'failed', '[]'::jsonb);
  end if;
  if cardinality(p_tasks) > 200 then
    raise exception 'task_bulk_too_many' using errcode = '22023';
  end if;
  if not p0 ?| array['assignee', 'deadline', 'project_id', 'urgent', 'status']
     or (p0 ? 'status' and coalesce(p0->>'status', '') not in ('complete', 'cancel')) then
    raise exception 'task_bulk_invalid' using errcode = '22023';
  end if;
  select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) into v_patch
    from jsonb_each(p0) e where e.key in ('deadline', 'project_id', 'urgent');

  for v_task in select t.id from public.tasks t where t.id = any (p_tasks) order by t.number loop
    begin
      if p0 ? 'assignee' then
        perform public.task_delegate(v_task, nullif(p0->>'assignee', '')::uuid, p_reason);
      end if;
      if v_patch <> '{}'::jsonb then
        perform public.task_update(v_task, v_patch, p_reason);
      end if;
      if p0 ? 'status' then
        perform public.task_set_status(v_task, p0->>'status', p_reason);
      end if;
      v_ok := v_ok + 1;
    exception when others then
      v_err := sqlerrm;
      v_failed := v_failed || (
        select case when cardinality(public.task_roles(v_task, v_uid)) > 0
                    then jsonb_build_object('number', t.number, 'title', t.title, 'error', v_err)
                    else jsonb_build_object('number', null, 'title', null, 'error', 'task_not_found') end
          from public.tasks t where t.id = v_task);
    end;
  end loop;
  return jsonb_build_object('ok', v_ok, 'failed', v_failed);
end;
$$;

-- Может ли вызывающий передавать задачи этого человека.
create or replace function public.task_transfer_allowed(p_uid uuid, p_from uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select p_uid is not null and p_from is not null and public.is_portal_user(p_uid)
     and (coalesce(public.access_has_right(p_uid, 'tasks.admin'), false)
          or (p_from <> p_uid and p_from = any (public.task_led_user_ids(p_uid))))
$$;

create or replace function public.task_transfer_preview(p_from uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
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
             'coassignee', count(*) filter (where m.role = 'coassignee'))
      from public.task_members m join public.tasks t on t.id = m.task_id
     where m.user_id = p_from and t.status not in ('done', 'cancelled'));
end;
$$;

create or replace function public.task_transfer_all(p_from uuid, p_to uuid, p_roles text[] default array['assignee'])
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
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
  v_added jsonb;
  v_name text;
begin
  if not public.task_transfer_allowed(v_uid, p_from) then
    raise exception 'task_transfer_forbidden' using errcode = '42501';
  end if;
  if p_to is null or p_to = p_from or not public.is_portal_user(p_to) then
    raise exception 'task_bad_assignee' using errcode = '22023';
  end if;
  if cardinality(v_roles) = 0 or not v_roles <@ array['assignee', 'creator', 'coassignee'] then
    raise exception 'task_transfer_invalid' using errcode = '22023';
  end if;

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
    perform public.task_chat_sync(v_task);
    perform public.task_touch(v_task, v_uid);
    perform public.task_broadcast(v_task, array[p_from]);
  end loop;

  if v_assignee + v_co + v_creator > 0 then
    select coalesce(nullif(btrim(pr.full_name), ''), 'сотрудника') into v_name
      from public.profiles pr where pr.id = p_from;
    perform public.notif_send(p_to, 'task.assigned', 'Вам передали задачи',
      'Задачи ' || coalesce(v_name, 'сотрудника') || ': исполнитель — ' || v_assignee
        || ', соисполнитель — ' || v_co || ', постановщик — ' || v_creator,
      case when v_assignee > 0 then '/tasks?role=do'
           when v_creator > 0 then '/tasks?role=assigned' else '/tasks?role=help' end,
      v_uid);
  end if;
  return jsonb_build_object('assignee', v_assignee, 'creator', v_creator, 'coassignee', v_co);
end;
$$;

create or replace function public.task_transfer_sources()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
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
         where m.role in ('assignee', 'creator', 'coassignee')
           and t.status not in ('done', 'cancelled')
           and (v_admin or m.user_id = any (v_led))
           and not public.is_portal_user(m.user_id)
         group by m.user_id, pr.full_name
      ) x);
end;
$$;

do $$
declare
  f text;
begin
  revoke all on function public.task_transfer_allowed(uuid, uuid) from public, anon, authenticated;
  foreach f in array array[
    'public.task_bulk(uuid[], jsonb, text)',
    'public.task_transfer_preview(uuid)',
    'public.task_transfer_all(uuid, uuid, text[])',
    'public.task_transfer_sources()'
  ] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

notify pgrst, 'reload schema';

-- ============================================================================
-- Задачи: отчёт руководителя (2026-12-09) — «Подчинённые» с периодом.
--
-- `task_team_report(p)` — по людям (исполнитель задачи): сейчас — в работе,
-- просрочено, на проверке; за период `from`–`to` (дни в поясе человека, по
-- умолчанию последние 30 дней, не больше года) — закрыто, из них в срок и с
-- опозданием (задачи со сроком; момент сдачи — последняя отправка на
-- проверку, без неё — завершение), переносов срока исполнителем на позже,
-- возвратов с проверки. Люди — подразделений, где вызывающий руководитель
-- или заместитель, и ниже (`task_led_user_ids`, без него самого); с правом
-- `tasks.admin` и `all: true` — все люди портала. У человека — его
-- подразделения из этой области, `units` — их справочник (для разреза).
-- Только чтение; таблицы по-прежнему закрыты браузеру. Идемпотентно.
-- ============================================================================

create or replace function public.task_team_report(p jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := public.chat_require_portal();
  p0 jsonb := coalesce(p, '{}'::jsonb);
  v_admin boolean := coalesce(public.access_has_right(v_uid, 'tasks.admin'), false);
  v_all boolean := v_admin and coalesce((p0->>'all')::boolean, false);
  v_tz text;
  v_from_d date;
  v_to_d date;
  v_from timestamptz;
  v_to timestamptz;
  v_people uuid[];
  v_units uuid[];
  v_rows jsonb;
begin
  select coalesce(max(timezone), 'Europe/Moscow') into v_tz
    from public.portal_user_settings where user_id = v_uid;
  v_to_d := coalesce(nullif(p0->>'to', '')::date, (now() at time zone v_tz)::date);
  v_from_d := coalesce(nullif(p0->>'from', '')::date, v_to_d - 29);
  if v_from_d > v_to_d or v_to_d - v_from_d > 366 then
    raise exception 'task_report_period' using errcode = '22023';
  end if;
  v_from := v_from_d::timestamp at time zone v_tz;
  v_to := (v_to_d + 1)::timestamp at time zone v_tz;

  if v_all then
    v_people := array(select public.portal_people_ids());
    v_units := array(select u.id from public.org_units u);
  else
    v_people := array_remove(public.task_led_user_ids(v_uid), v_uid);
    v_units := array(
      select distinct sub.id
        from public.org_unit_members lead
        join public.org_units sub on sub.id = lead.unit_id or lead.unit_id = any (sub.path)
       where lead.user_id = v_uid and lead.member_role in ('head', 'deputy'));
  end if;

  with ppl as (select distinct u as user_id from unnest(v_people) u),
  mine as (
    select m.user_id, t.id, t.status, t.deadline, t.completed_at
      from public.task_members m join public.tasks t on t.id = m.task_id
     where m.role = 'assignee' and m.user_id = any (v_people)
  ),
  now_state as (
    select user_id,
           count(*) filter (where status in ('new', 'in_progress', 'deferred')) as open_count,
           count(*) filter (where status in ('new', 'in_progress', 'deferred') and deadline < now()) as overdue_count,
           count(*) filter (where status = 'review') as review_count
      from mine group by user_id
  ),
  closed as (
    select mine.user_id, mine.deadline,
           coalesce((select max(e.created_at) from public.task_events e
                      where e.task_id = mine.id and e.kind = 'status' and e.data->>'to' = 'review'),
                    mine.completed_at) as handed_at
      from mine
     where mine.status = 'done' and mine.completed_at >= v_from and mine.completed_at < v_to
  ),
  closed_agg as (
    select user_id,
           count(*) as closed_count,
           count(*) filter (where deadline is not null and handed_at <= deadline) as on_time_count,
           count(*) filter (where deadline is not null and handed_at > deadline) as late_count
      from closed group by user_id
  ),
  ev as (
    select mine.user_id,
           count(*) filter (where e.kind = 'deadline' and e.actor_id = mine.user_id
                              and nullif(e.data->>'from', '') is not null
                              and nullif(e.data->>'to', '') is not null
                              and (e.data->>'to')::timestamptz > (e.data->>'from')::timestamptz) as moves_count,
           count(*) filter (where e.kind = 'status' and e.data->>'action' = 'return'
                              and e.data->>'from' = 'review') as returns_count
      from mine join public.task_events e on e.task_id = mine.id
     where e.kind in ('deadline', 'status') and e.created_at >= v_from and e.created_at < v_to
     group by mine.user_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'user_id', ppl.user_id,
           'units', (select coalesce(jsonb_agg(distinct om.unit_id), '[]'::jsonb)
                       from public.org_unit_members om
                      where om.user_id = ppl.user_id and om.unit_id = any (v_units)),
           'open', coalesce(n.open_count, 0),
           'overdue', coalesce(n.overdue_count, 0),
           'review', coalesce(n.review_count, 0),
           'closed', coalesce(c.closed_count, 0),
           'on_time', coalesce(c.on_time_count, 0),
           'late', coalesce(c.late_count, 0),
           'moves', coalesce(ev.moves_count, 0),
           'returns', coalesce(ev.returns_count, 0))), '[]'::jsonb)
    into v_rows
    from ppl
    left join now_state n on n.user_id = ppl.user_id
    left join closed_agg c on c.user_id = ppl.user_id
    left join ev on ev.user_id = ppl.user_id;

  return jsonb_build_object(
    'from', v_from_d, 'to', v_to_d, 'can_all', v_admin, 'all', v_all,
    'units', (select coalesce(jsonb_agg(jsonb_build_object('id', u.id, 'name', u.name, 'parent_id', u.parent_id)
                                        order by cardinality(u.path), u.sort_order, u.name), '[]'::jsonb)
                from public.org_units u where u.id = any (v_units)),
    'people', v_rows);
end;
$$;

-- Пункт «Подчинённые» — и «Администратору задач» (отчёт по всей компании).
create or replace function public.task_counters()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with mine as (
    select t.id, t.status, t.deadline, t.activity_at, m.role
      from public.task_members m join public.tasks t on t.id = m.task_id
     where m.user_id = auth.uid()
  ),
  flags as (
    select mine.id,
           bool_or(role = 'assignee' and status in ('new', 'in_progress', 'deferred') and deadline < now()) as overdue,
           bool_or(role = 'creator' and status = 'review') as review,
           bool_or(role in ('assignee', 'coassignee') and status not in ('done', 'cancelled')
                   and not exists (select 1 from public.task_user_state s
                                    where s.task_id = mine.id and s.user_id = auth.uid()
                                      and s.seen_at >= mine.activity_at)) as unseen
      from mine group by mine.id
  )
  select jsonb_build_object(
    'overdue', count(*) filter (where overdue),
    'review', count(*) filter (where review),
    'unseen', count(*) filter (where unseen),
    'badge', count(*) filter (where overdue or review or unseen),
    'leader', exists (select 1 from public.org_unit_members u
                       where u.user_id = auth.uid() and u.member_role in ('head', 'deputy'))
              or coalesce(public.access_has_right(auth.uid(), 'tasks.admin'), false))
    from flags
$$;

do $$
begin
  revoke all on function public.task_team_report(jsonb) from public, anon;
  grant execute on function public.task_team_report(jsonb) to authenticated;
end $$;

notify pgrst, 'reload schema';

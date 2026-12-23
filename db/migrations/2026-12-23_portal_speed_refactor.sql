-- Скорость под нагрузкой (2026-12-23, рефакторинг реализованных разделов).
--
-- Поведение не меняется: те же ответы функций, те же права. Меняется только
-- цена запросов, которые идут у каждого человека портала много раз в день.
-- Замеры — на локальной базе с 500 сотрудниками (deploy/load/seed.sql),
-- цифры — в описании Pull Request и в CLAUDE.md.
--
-- 1. База знаний: список видимых баз (auth_kb_view_base_ids) стоит в
--    политиках kb_bases, kb_tags, kb_node_tags и в kb_search. Внутри он звал
--    auth_kb_access_node_ids() на каждую строку kb_node_access — цена росла
--    с числом списков «кто видит». Теперь — один раз на запрос.
-- 2. «Академия»: счётчик рейки acad_access (в общем запросе счётчиков
--    каркаса у каждого) дважды считал курсы человека; acad_pairs для одного
--    человека разворачивал всех людей каждой роли портала и проверял
--    is_portal_user на каждую строку. Теперь курсы считаются один раз, а
--    для одного человека назначения ролей берутся от него (access_applicable).
-- 3. Уведомления: проверка часового пояса (portal_tz_valid) читала
--    pg_timezone_names — это чтение всей базы поясов с диска, ~6 мс на
--    вызов; она идёт на каждого получателя с тихими часами и на каждое
--    уведомление о задаче со сроком. Теперь — поиск по таблице названий.
-- 4. Индексы под запросы, которые иначе идут по всей таблице, и уборка
--    лишних.

-- ---- 1. База знаний ---------------------------------------------------------

create or replace function public.auth_kb_view_base_ids()
returns uuid[]
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(array(
    select unnest(public.auth_kb_grant_base_ids())
    union
    select a.base_id from public.kb_node_access a
     where a.node_id = any ((select public.auth_kb_access_node_ids())::uuid[])
  ), '{}')
$$;

-- ---- 2. «Академия» ----------------------------------------------------------

-- Ученики курсов. Ответ прежний; при заданном p_user роли портала берутся
-- от человека (access_applicable — те же условия срока и состава, что у
-- access_assignment_user_ids), а is_portal_user считается один раз.
create or replace function public.acad_pairs(p_course uuid default null, p_user uuid default null)
returns table (course_id uuid, user_id uuid, assigned_at timestamptz, due_date date)
language sql
stable
security definer
set search_path = public
as $$
  with a as (
    select * from public.acad_assignments x where p_course is null or x.course_id = p_course
  ),
  raw as (
    select a.course_id, a.user_id, a.created_at as assigned_at, a.due_date, a.due_days
      from a
     where a.subject_type = 'user' and (p_user is null or a.user_id = p_user)
    union all
    select a.course_id, r.user_id, greatest(a.created_at, min(r.created_at)), a.due_date, a.due_days
      from a
      join public.user_roles r
        on r.role::text = a.role
       and (cardinality(a.studio_ids) = 0 or r.studio_id = any (a.studio_ids))
     where a.subject_type = 'role' and (p_user is null or r.user_id = p_user)
     group by a.id, a.course_id, r.user_id, a.created_at, a.due_date, a.due_days
    union all
    -- Роль портала: кому она сейчас действует (все люди).
    select a.course_id, u.user_id, greatest(a.created_at, min(x.created_at)), a.due_date, a.due_days
      from a
      join public.access_assignments x on x.role_id = a.access_role_id
      cross join lateral public.access_assignment_user_ids(
        x.subject_type, x.user_id, x.unit_id, x.position_id, x.unit_members, x.with_subunits) u(user_id)
     where a.subject_type = 'access_role' and p_user is null
       and (x.valid_from is null or x.valid_from <= now())
       and (x.valid_until is null or x.valid_until > now())
     group by a.id, a.course_id, u.user_id, a.created_at, a.due_date, a.due_days
    union all
    -- Роль портала: один человек — от его действующих назначений.
    select a.course_id, p_user, greatest(a.created_at, min(x.created_at)), a.due_date, a.due_days
      from a
      join public.access_applicable(p_user) x on x.role_id = a.access_role_id
     where a.subject_type = 'access_role' and p_user is not null
     group by a.id, a.course_id, a.created_at, a.due_date, a.due_days
    union all
    select a.course_id, m.user_id, greatest(a.created_at, min(m.created_at)), a.due_date, a.due_days
      from a
      join public.org_units un on un.id = a.unit_id or (a.with_subunits and a.unit_id = any (un.path))
      join public.org_unit_members m on m.unit_id = un.id
     where a.subject_type = 'unit' and (p_user is null or m.user_id = p_user)
     group by a.id, a.course_id, m.user_id, a.created_at, a.due_date, a.due_days
    union all
    select a.course_id, pu.user_id, greatest(a.created_at, pu.created_at), a.due_date, a.due_days
      from a
      join public.portal_users pu on pu.position_id = a.position_id
     where a.subject_type = 'position' and (p_user is null or pu.user_id = p_user)
  )
  select raw.course_id, raw.user_id, min(raw.assigned_at),
         min(coalesce(raw.due_date,
                      case when raw.due_days is not null
                           then (raw.assigned_at at time zone 'Asia/Tbilisi')::date + raw.due_days end))
    from raw
   where case when p_user is null then public.is_portal_user(raw.user_id)
              else (select public.is_portal_user(p_user)) end
   group by raw.course_id, raw.user_id
$$;

-- Права и счётчики «Академии»: курсы человека и «проверяет ответы» — один
-- раз за вызов (было два и три).
create or replace function public.acad_access()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_ids uuid[] := public.acad_user_course_ids(v_uid);
  v_review boolean := public.acad_can_review(v_uid);
begin
  return jsonb_build_object(
    'is_admin', public.acad_is_admin(v_uid),
    'can_create', public.acad_can_create(v_uid),
    'can_review', v_review,
    'my_courses', cardinality(v_ids),
    'my_open', (
      select count(*) from unnest(v_ids) c(id)
       where not exists (select 1 from public.acad_enrollments e
                          where e.course_id = c.id and e.user_id = v_uid
                            and e.completed_at is not null)),
    'to_review', case when v_review
                      then (select count(*) from public.acad_attempts
                             where status = 'review' and user_id <> v_uid)
                      else 0 end,
    'new_completions', case when v_review
                      then (select count(*) from public.acad_enrollments e
                             where e.completed_at > now() - interval '30 days'
                               and e.user_id <> v_uid
                               and not exists (
                                 select 1 from public.acad_completion_seen v
                                  where v.viewer_id = v_uid and v.course_id = e.course_id
                                    and v.user_id = e.user_id))
                      else 0 end
  );
end;
$$;

-- ---- 3. Часовой пояс уведомлений -------------------------------------------

-- Названия поясов этой версии Postgres — копия pg_timezone_names (то же
-- множество, что принимала проверка). Пояса нет в таблице (обновили базу
-- поясов) — прежняя проверка по pg_timezone_names.
create table if not exists public.portal_tz_names (name text primary key);

alter table public.portal_tz_names enable row level security;
revoke all on public.portal_tz_names from public, anon, authenticated;

insert into public.portal_tz_names (name)
select name from pg_timezone_names
on conflict (name) do nothing;

create or replace function public.portal_tz_valid(p_tz text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.portal_tz_names where name = p_tz)
      or exists (select 1 from pg_timezone_names where name = p_tz)
$$;

-- ---- 4. Индексы --------------------------------------------------------------

-- «Закреплено» у каждого сообщения страницы чата (chat_message_json) и
-- удаление сообщения ищут закреп по сообщению; ключ таблицы начинается с
-- чата — без индекса это проход всей таблицы на сообщение.
create index if not exists chat_pins_message_idx on public.chat_pins (message_id);

-- «Медиа», «Файлы» и «Ссылки» в сведениях о чате: без индекса — проход по
-- всей истории чата, пока не наберётся страница.
create index if not exists chat_messages_files_idx on public.chat_messages (chat_id, seq)
  where deleted_at is null and jsonb_array_length(attachments) > 0;
create index if not exists chat_messages_links_idx on public.chat_messages (chat_id, seq)
  where deleted_at is null and body_text ~ 'https?://';

-- Лента «Уведомлений»: скрытые строки пушей чатов (feed = false) в общем
-- индексе шли вперемешку с видимыми и отбрасывались по одной.
create index if not exists notif_items_feed_idx on public.notif_items (user_id, updated_at desc)
  where feed;

-- Ежедневная уборка уведомлений: внешний ключ «on delete set null» у писем
-- и сообщений мессенджеров без индекса — проход таблицы на каждое удалённое
-- уведомление.
create index if not exists portal_email_deliveries_notif_idx
  on public.portal_email_deliveries (notif_id) where notif_id is not null;
create index if not exists messenger_deliveries_notif_idx
  on public.messenger_deliveries (notif_id) where notif_id is not null;

-- Удаление этапа доски: tasks.stage_id «on delete set null».
create index if not exists tasks_stage_idx on public.tasks (stage_id) where stage_id is not null;

-- Лишние индексы: упоминания читаются только построчно (v_uid = any
-- (mentions)) — GIN по ним не использует ни одна функция, а пишется на
-- каждое сообщение; второй — точная копия schedule_bookings_charged_idx.
drop index if exists public.chat_messages_mentions_idx;
drop index if exists public.schedule_bookings_charged_cm_idx;

-- ============================================================================
-- 5. «Мой план»: кандидатов берём от человека, а не из всех задач компании.
--    Раньше из-за «или добавлена вручную» планировщик обходил tasks целиком и
--    звал task_roles() для каждой чужой задачи (60 000 задач — 15 с). Условие
--    отбора прежнее, ответ тот же.
-- ============================================================================
create or replace function public.task_plan_done(p_offset integer, p_limit integer default 100)
returns jsonb
language plpgsql
stable security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := public.chat_require_portal();
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
  v_limit integer := least(greatest(coalesce(p_limit, 100), 1), 500);
  v_cards jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object('column_id', null, 'sort_order', 0, 'added', d.added,
                                               'task', public.task_json(d.tr, v_uid))
                            order by d.completed_at desc nulls last, d.created_at desc), '[]'::jsonb)
    into v_cards
    from (
      select t as tr, t.completed_at, t.created_at, coalesce(i.added, false) as added
        from (select m.task_id from public.task_members m
               where m.user_id = v_uid and m.role in ('assignee', 'coassignee')
              union
              select pi.task_id from public.task_plan_items pi
               where pi.user_id = v_uid and pi.added) c
        join public.tasks t on t.id = c.task_id
        left join public.task_plan_items i on i.task_id = t.id and i.user_id = v_uid
       where t.status = 'done'
         and (exists (select 1 from public.task_members m
                       where m.task_id = t.id and m.user_id = v_uid and m.role in ('assignee', 'coassignee'))
              or (coalesce(i.added, false) and cardinality(public.task_roles(t.id, v_uid)) > 0))
       order by t.completed_at desc nulls last, t.created_at desc
       limit v_limit + 1 offset v_offset) d;
  return jsonb_build_object(
    'cards', (select coalesce(jsonb_agg(c order by n), '[]'::jsonb)
                from jsonb_array_elements(v_cards) with ordinality x(c, n) where n <= v_limit),
    'has_more', jsonb_array_length(v_cards) > v_limit);
end;
$function$;

create or replace function public.task_plan_get()
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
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
      select jsonb_agg(jsonb_build_object('id', c.id, 'title', c.title, 'color', c.color)
                       order by c.sort_order, c.created_at)
        from public.task_plan_columns c where c.user_id = v_uid), '[]'::jsonb),
    'fixed_colors', coalesce((
      select jsonb_object_agg(f.stage, f.color)
        from public.task_plan_stage_colors f where f.user_id = v_uid), '{}'::jsonb),
    'cards', coalesce((
      with cand as materialized (
        -- Мои задачи и добавленные вручную — только они могут попасть на доску.
        select m.task_id from public.task_members m
         where m.user_id = v_uid and m.role in ('assignee', 'coassignee')
        union
        select pi.task_id from public.task_plan_items pi
         where pi.user_id = v_uid and pi.added)
      select jsonb_agg(x.card order by x.ord)
        from (
          select row_number() over (order by coalesce(i.sort_order, 2147483647),
                                             t.deadline nulls last, t.created_at) as ord,
                 jsonb_build_object(
                   'column_id', i.column_id, 'sort_order', coalesce(i.sort_order, 0),
                   'added', coalesce(i.added, false), 'task', public.task_json(t, v_uid),
                   'returned', case when ev.data->>'action' = 'return'
                                    then jsonb_build_object('comment', ev.reason, 'at', ev.created_at) end) as card
            from cand c
            join public.tasks t on t.id = c.task_id
            left join public.task_plan_items i on i.task_id = t.id and i.user_id = v_uid
            -- Последняя смена статуса: «вернули на доработку» — пометка на карточке.
            left join lateral (
              select e.data, e.reason, e.created_at from public.task_events e
               where e.task_id = t.id and e.kind = 'status'
               order by e.id desc limit 1) ev on t.status in ('new', 'in_progress', 'deferred')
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
                from cand c
                join public.tasks t on t.id = c.task_id
                left join public.task_plan_items i on i.task_id = t.id and i.user_id = v_uid
               where t.status = 'done'
                 and (exists (select 1 from public.task_members m
                               where m.task_id = t.id and m.user_id = v_uid and m.role in ('assignee', 'coassignee'))
                      or (coalesce(i.added, false) and cardinality(public.task_roles(t.id, v_uid)) > 0))
               order by t.completed_at desc nulls last, t.created_at desc
               limit 50) d
        ) x), '[]'::jsonb));
end;
$function$;

-- ============================================================================
-- 6. Календарь.
--    cal_tick (раз в минуту): события «рядом с сейчас» берём индексом — раньше
--    обходились участники всех событий за всю историю. Условия прежние.
--    cal_events_range и cal_tick — без JIT: компиляция шла дольше запроса
--    (как у an_onec_aggregate). cal_calendars_list — чужие личные календари
--    не проверяем (cal_level у них всегда null).
-- ============================================================================
create index if not exists cal_events_single_ends_idx
  on public.cal_events (ends_at) where rrule is null;

create or replace function public.cal_tick(p_now timestamp with time zone default now())
returns integer
language plpgsql
security definer
set search_path to 'public'
set jit to 'off'
as $function$
declare
  r record;
  n integer := 0;
  v_title text;
begin
  delete from public.cal_reminder_log where sent_at < p_now - interval '30 days';
  for r in
    with near as materialized (
      select s.id from public.cal_events s
       where s.rrule is null
         and s.ends_at >= p_now - interval '1 day'
         and s.starts_at < p_now + interval '8 days'
      union all
      select s.id from public.cal_events s
       where s.rrule is not null
         and s.starts_at < p_now + interval '8 days'
         and (nullif(s.rrule->>'until', '') is null
              or (s.rrule->>'until')::date >= (p_now at time zone s.tz)::date - 2))
    select e.id, e.title, e.all_day, e.tz, e.location, e.video, o.occ, e.ends_at - e.starts_at as dur,
           a.user_id, m.minutes, e.series_id
      from near
      join public.cal_events e on e.id = near.id
      cross join lateral public.cal_occurrences(e, p_now - interval '1 day', p_now + interval '8 days') o(occ)
      join public.cal_attendees a on a.event_id = e.id and a.response <> 'declined'
      cross join lateral unnest(coalesce(a.reminders, e.reminders)) m(minutes)
     where o.occ - make_interval(mins => m.minutes) <= p_now
       and o.occ - make_interval(mins => m.minutes) > p_now - interval '10 minutes'
       and public.is_portal_user(a.user_id)
       and not exists (select 1 from public.cal_reminder_log l
                        where l.event_id = e.id and l.occ_start = o.occ and l.user_id = a.user_id
                          and l.minutes = m.minutes)
     limit 2000
  loop
    insert into public.cal_reminder_log (event_id, occ_start, user_id, minutes)
    values (r.id, r.occ, r.user_id, r.minutes)
    on conflict do nothing;
    continue when not found;
    v_title := case
      when r.all_day then r.title
      when r.minutes <= 0 then 'Начинается: ' || r.title
      when r.minutes < 60 then 'Через ' || r.minutes || ' мин: ' || r.title
      else r.title end;
    perform public.notif_send_ex(r.user_id, 'cal.remind', v_title,
      public.cal_when_text(r.occ, r.occ + r.dur, r.all_day, r.tz, r.user_id)
        || coalesce(' · ' || r.location, '')
        || case when r.video then ' · видеовстреча' else '' end,
      public.cal_url(r.id, r.occ), null, 'calremind:' || r.id::text, false, true);
    n := n + 1;
  end loop;
  return n;
end;
$function$;

alter function public.cal_events_range(timestamp with time zone, timestamp with time zone, uuid[])
  set jit to 'off';

create or replace function public.cal_calendars_list()
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := public.chat_require_portal();
begin
  perform public.cal_personal_id(v_uid);
  return coalesce((
    select jsonb_agg(public.cal_calendar_json(c, v_uid) order by (c.kind = 'personal') desc, lower(c.name))
      from public.cal_calendars c
     where (c.kind <> 'personal' or c.owner_id = v_uid)
       and public.cal_level(c.id, v_uid) is not null), '[]'::jsonb);
end;
$function$;

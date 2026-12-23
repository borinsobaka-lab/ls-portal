-- Дни по Москве и счётчики клуба в общем запросе (решения владельца 2026-12-23).
--
-- 1. «День» базы знаний, «Академии» и сроков ролей считался по Тбилиси
--    (наследство Base40). Сеть работает в России: срок курса «через N дней»
--    (acad_pairs), «сегодня» базы знаний и Академии (kb_today — просрочка
--    курса, дни чтения, периоды аналитики) и сроки назначений ролей
--    (access_today) — по network_tz() (Москва). Тела функций прежние,
--    заменён только пояс.
-- 2. Счётчики меню клуба (обратная связь, комментарии о тренерах на
--    модерации, заявки клиентов, непрочитанные NPS) шли четырьмя запросами
--    раз в минуту с каждой вкладки. Теперь — часть `club` общего запроса
--    счётчиков (portal_shell_counts_v2) и событие Realtime `shell` сотрудникам
--    клуба, когда строки меняются.

-- ---------------------------------------------------------------------------
-- 1. Дни по Москве
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.kb_today()
 RETURNS date
 LANGUAGE sql
 STABLE
AS $function$
  select (now() at time zone public.network_tz())::date
$function$
;

CREATE OR REPLACE FUNCTION public.access_today()
 RETURNS date
 LANGUAGE sql
 STABLE
AS $function$
  select (now() at time zone public.network_tz())::date
$function$
;

CREATE OR REPLACE FUNCTION public.acad_pairs(p_course uuid DEFAULT NULL::uuid, p_user uuid DEFAULT NULL::uuid)
 RETURNS TABLE(course_id uuid, user_id uuid, assigned_at timestamp with time zone, due_date date)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
                           then (raw.assigned_at at time zone public.network_tz())::date + raw.due_days end))
    from raw
   where case when p_user is null then public.is_portal_user(raw.user_id)
              else (select public.is_portal_user(p_user)) end
   group by raw.course_id, raw.user_id
$function$
;

CREATE OR REPLACE FUNCTION public.kb_analytics_overview(p_base uuid, p_days integer DEFAULT 30)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  days integer := least(greatest(coalesce(p_days, 30), 1), 366);
  d_to date := public.kb_today();
  d_from date := public.kb_today() - (least(greatest(coalesce(p_days, 30), 1), 366) - 1);
  p_from date := d_from - days;
  t_from timestamptz := (d_from::timestamp at time zone public.network_tz());
  t_prev timestamptz := (p_from::timestamp at time zone public.network_tz());
  result jsonb;
begin
  perform public.kb_analytics_guard(p_base);

  with kb_an_people as materialized (select * from public.kb_base_people(p_base)),
  kb_an_pairs as materialized (select * from public.kb_base_pairs(p_base)),
  -- Пары сводятся по статьям сразу (300 строк вместо 150 000 на 500 × 300):
  -- итоги, «Прочитали не все» и разделы считаются из сводки.
  per_art as materialized (
    select x.node_id,
           count(*)::integer as audience,
           (count(*) filter (where x.state = 'current'))::integer as cur,
           (count(*) filter (where x.state = 'outdated'))::integer as old,
           (count(*) filter (where x.state = 'current' and x.scrolled))::integer as done
      from (
        select pr.node_id, public.kb_read_state(r, pr.published_at) as state,
               coalesce(r.max_scroll, 0) >= 90 as scrolled
          from kb_an_pairs pr
          left join public.kb_reads r on r.node_id = pr.node_id and r.user_id = pr.user_id
      ) x
     group by x.node_id
  ),
  days_cur as materialized (
    select d.* from public.kb_read_days d
     where d.base_id = p_base and d.day between d_from and d_to
       and d.user_id in (select user_id from kb_an_people)
  ),
  days_prev as (
    select d.* from public.kb_read_days d
     where d.base_id = p_base and d.day between p_from and d_from - 1
       and d.user_id in (select user_id from kb_an_people)
  ),
  srch as (
    select * from public.kb_search_log s
     where s.base_id = p_base and s.created_at >= t_prev
       and s.user_id in (select user_id from kb_an_people)
  ),
  articles as (
    select n.id, n.parent_id, n.title, n.published_at, n.path
      from public.kb_nodes n
     where n.base_id = p_base and n.kind = 'article' and n.status = 'published' and n.reader_visible
  )
  select jsonb_build_object(
    'from', d_from, 'to', d_to, 'days', days,
    'people', (select count(*) from kb_an_people),
    'articles', (select count(*) from articles),
    'pairs', (select coalesce(sum(audience), 0) from per_art),
    'read_current', (select coalesce(sum(cur), 0) from per_art),
    'read_outdated', (select coalesce(sum(old), 0) from per_art),
    'completed', (select coalesce(sum(done), 0) from per_art),
    'never_read', (select count(*) from per_art where cur = 0 and old = 0),
    'current', jsonb_build_object(
      'views', (select coalesce(sum(views), 0) from days_cur),
      'readers', (select count(distinct user_id) from days_cur where views > 0 or seconds > 0),
      'seconds', (select coalesce(sum(seconds), 0) from days_cur),
      'searches', (select count(*) from srch where created_at >= t_from),
      'zero_searches', (select count(*) from srch where created_at >= t_from and results = 0)
    ),
    'previous', jsonb_build_object(
      'views', (select coalesce(sum(views), 0) from days_prev),
      'readers', (select count(distinct user_id) from days_prev where views > 0 or seconds > 0),
      'seconds', (select coalesce(sum(seconds), 0) from days_prev),
      'searches', (select count(*) from srch where created_at < t_from),
      'zero_searches', (select count(*) from srch where created_at < t_from and results = 0)
    ),
    'daily', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'day', g.day::date,
               'views', coalesce(x.views, 0),
               'readers', coalesce(x.readers, 0),
               'seconds', coalesce(x.seconds, 0)) order by g.day), '[]')
        from generate_series(d_from, d_to, interval '1 day') g(day)
        left join (
          select day, sum(views)::integer as views, sum(seconds)::integer as seconds,
                 count(distinct user_id) filter (where views > 0 or seconds > 0)::integer as readers
            from days_cur group by day
        ) x on x.day = g.day::date
    ),
    'top_articles', (
      select coalesce(jsonb_agg(t order by t.views desc, t.seconds desc), '[]') from (
        select a.id, a.title, sum(dc.views)::integer as views,
               count(distinct dc.user_id)::integer as readers, sum(dc.seconds)::integer as seconds
          from days_cur dc join articles a on a.id = dc.node_id
         group by a.id, a.title
         having sum(dc.views) > 0 or sum(dc.seconds) > 0
         order by sum(dc.views) desc, sum(dc.seconds) desc
         limit 10
      ) t
    ),
    'attention', (
      select coalesce(jsonb_agg(t order by t.share, t.published_at desc), '[]') from (
        select a.id, a.title, a.published_at, pa.audience,
               pa.cur as read_current, pa.old as read_outdated,
               pa.cur::numeric / pa.audience as share
          from per_art pa join articles a on a.id = pa.node_id
         where pa.cur < pa.audience
         order by pa.cur::numeric / pa.audience, a.published_at desc
         limit 8
      ) t
    ),
    'sections', (
      select coalesce(jsonb_agg(t order by t.sort_order nulls last, t.title), '[]') from (
        select f.id, f.title, f.icon, f.sort_order,
               count(a.id)::integer as articles,
               coalesce(sum(pa.audience), 0)::integer as pairs,
               coalesce(sum(pa.cur), 0)::integer as read_current,
               coalesce(sum(pa.old), 0)::integer as read_outdated
          from public.kb_nodes f
          join articles a on a.path[1] = f.id
          left join per_art pa on pa.node_id = a.id
         where f.base_id = p_base and f.kind = 'folder' and f.parent_id is null and f.reader_visible
         group by f.id, f.title, f.icon, f.sort_order
      ) t
    ),
    'top_queries', (
      select coalesce(jsonb_agg(t order by t.count desc, t.query), '[]') from (
        select query, count(*)::integer as count, count(distinct user_id)::integer as users,
               max(results)::integer as results, count(clicked_node_id)::integer as clicks
          from srch where created_at >= t_from
         group by query order by count(*) desc, query limit 15
      ) t
    ),
    'zero_queries', (
      select coalesce(jsonb_agg(t order by t.count desc, t.last_at desc), '[]') from (
        select query, count(*)::integer as count, count(distinct user_id)::integer as users,
               max(created_at) as last_at
          from srch where created_at >= t_from
         group by query having max(results) = 0
         order by count(*) desc, max(created_at) desc limit 15
      ) t
    )
  ) into result;
  return result;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.kb_analytics_search(p_base uuid, p_days integer DEFAULT 30)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  days integer := least(greatest(coalesce(p_days, 30), 1), 366);
  d_to date := public.kb_today();
  d_from date := public.kb_today() - (least(greatest(coalesce(p_days, 30), 1), 366) - 1);
  t_from timestamptz := (d_from::timestamp at time zone public.network_tz());
  t_prev timestamptz := ((d_from - days)::timestamp at time zone public.network_tz());
  result jsonb;
begin
  perform public.kb_analytics_guard(p_base);

  with srch as materialized (
    select * from public.kb_search_log s
     where s.base_id = p_base and s.created_at >= t_prev
       and s.user_id in (select user_id from public.kb_base_people(p_base))
  )
  select jsonb_build_object(
    'from', d_from, 'to', d_to, 'days', days,
    'current', jsonb_build_object(
      'searches', (select count(*) from srch where created_at >= t_from),
      'zero_searches', (select count(*) from srch where created_at >= t_from and results = 0)
    ),
    'previous', jsonb_build_object(
      'searches', (select count(*) from srch where created_at < t_from),
      'zero_searches', (select count(*) from srch where created_at < t_from and results = 0)
    ),
    'top_queries', (
      select coalesce(jsonb_agg(t order by t.count desc, t.query), '[]') from (
        select query, count(*)::integer as count, count(distinct user_id)::integer as users,
               max(results)::integer as results, count(clicked_node_id)::integer as clicks
          from srch where created_at >= t_from
         group by query order by count(*) desc, query limit 15
      ) t
    ),
    'zero_queries', (
      select coalesce(jsonb_agg(t order by t.count desc, t.last_at desc), '[]') from (
        select query, count(*)::integer as count, count(distinct user_id)::integer as users,
               max(created_at) as last_at
          from srch where created_at >= t_from
         group by query having max(results) = 0
         order by count(*) desc, max(created_at) desc limit 15
      ) t
    )
  ) into result;
  return result;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.kb_ratings_report(p_base uuid, p_days integer DEFAULT 30)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  days integer := least(greatest(coalesce(p_days, 30), 1), 366);
  d_to date := public.kb_today();
  d_from date := d_to - (days - 1);
  t_from timestamptz := case when p_days is null then '-infinity'::timestamptz
                             else (d_from::timestamp at time zone public.network_tz()) end;
  t_prev timestamptz := case when p_days is null then '-infinity'::timestamptz
                             else ((d_from - days)::timestamp at time zone public.network_tz()) end;
  result jsonb;
begin
  perform public.kb_analytics_guard(p_base);

  with rt as materialized (
    select r.* from public.kb_ratings r
     where r.base_id = p_base and r.rated_at >= t_prev
  ),
  cur as (select * from rt where rated_at >= t_from),
  prv as (select * from rt where rated_at < t_from)
  select jsonb_build_object(
    'from', case when p_days is null then null else d_from end,
    'to', d_to,
    'current', (
      select jsonb_build_object(
        'count', count(*), 'people', count(distinct user_id),
        'bad', count(*) filter (where score = 1),
        'ok', count(*) filter (where score = 2),
        'good', count(*) filter (where score = 3))
        from cur
    ),
    'previous', (
      select jsonb_build_object(
        'count', count(*), 'people', count(distinct user_id),
        'bad', count(*) filter (where score = 1),
        'ok', count(*) filter (where score = 2),
        'good', count(*) filter (where score = 3))
        from prv
    ),
    'articles', (
      select coalesce(jsonb_agg(t order by t.count desc, t.last_at desc), '[]') from (
        select n.id, n.title, n.parent_id, n.status, n.feedback_enabled,
               count(*)::integer as count,
               (count(*) filter (where c.score = 1))::integer as bad,
               (count(*) filter (where c.score = 2))::integer as ok,
               (count(*) filter (where c.score = 3))::integer as good,
               max(c.rated_at) as last_at
          from cur c join public.kb_nodes n on n.id = c.node_id
         group by n.id, n.title, n.parent_id, n.status, n.feedback_enabled
      ) t
    ),
    'log', (
      select coalesce(jsonb_agg(t order by t.rated_at desc, t.id desc), '[]') from (
        select c.id, c.node_id, n.title, c.user_id, p.full_name, p.avatar_url, c.score,
               c.created_at, c.rated_at,
               c.version_at < coalesce(n.published_at, n.created_at) as outdated
          from cur c
          join public.kb_nodes n on n.id = c.node_id
          left join public.profiles p on p.id = c.user_id
         order by c.rated_at desc, c.id desc
         limit 1000
      ) t
    )
  ) into result
    from (select 1) one;
  return result;
end;
$function$
;

-- ---------------------------------------------------------------------------
-- 2. Счётчики клуба — часть общего запроса
-- ---------------------------------------------------------------------------

-- Что ждёт действия в клубах сотрудника. Security invoker: строки считает RLS
-- вызывающего — ровно те, что он видит на страницах разделов. p — клубы
-- раздела, как их считает портал по правам («Доступы»):
--   {"feedback": [uuid…], "nps": [uuid…], "requests": [uuid…]}
-- Раздела нет в p — его счётчик 0. У обратной связи, комментариев и NPS
-- считаются и строки без клуба (как на страницах).
create or replace function public.club_shell_counts(p jsonb)
returns jsonb
language plpgsql
stable
set search_path = public
as $$
declare
  v_feedback uuid[];
  v_nps uuid[];
  v_requests uuid[];
  v_out jsonb := jsonb_build_object('feedback', 0, 'comments', 0, 'requests', 0, 'nps', 0);
begin
  if p ? 'feedback' and jsonb_typeof(p -> 'feedback') = 'array' then
    select coalesce(array_agg(x::uuid), '{}') into v_feedback
      from jsonb_array_elements_text(p -> 'feedback') x;
    v_out := v_out || jsonb_build_object(
      'feedback', (select count(*) from public.feedback f
                    where f.status = 'pending'
                      and (f.studio_id = any (v_feedback) or f.studio_id is null)),
      'comments', (select count(*) from public.client_trainer_comments c
                    where c.status = 'pending'
                      and (c.studio_id = any (v_feedback) or c.studio_id is null)));
  end if;
  if p ? 'nps' and jsonb_typeof(p -> 'nps') = 'array' then
    select coalesce(array_agg(x::uuid), '{}') into v_nps
      from jsonb_array_elements_text(p -> 'nps') x;
    v_out := v_out || jsonb_build_object(
      'nps', (select count(*) from public.nps_responses n
               where n.read_at is null
                 and (n.studio_id = any (v_nps) or n.studio_id is null)));
  end if;
  if p ? 'requests' and jsonb_typeof(p -> 'requests') = 'array' then
    select coalesce(array_agg(x::uuid), '{}') into v_requests
      from jsonb_array_elements_text(p -> 'requests') x;
    v_out := v_out || jsonb_build_object(
      'requests', (select count(*) from public.client_requests r
                    where r.processed_at is null and r.studio_id = any (v_requests)));
  end if;
  return v_out;
end;
$$;

comment on function public.club_shell_counts(jsonb) is
  'Счётчики меню клуба: неотработанная обратная связь, комментарии о тренерах на модерации, заявки клиентов, непрочитанные NPS — в клубах из p, по RLS вызывающего.';

revoke all on function public.club_shell_counts(jsonb) from public, anon;
grant execute on function public.club_shell_counts(jsonb) to authenticated, service_role;

-- Общий запрос счётчиков с частью `club`. Security invoker: прежние части
-- считает portal_shell_counts (свои проверки внутри), клуб — RLS вызывающего.
-- Часть, что не посчиталась, — null, остальные приходят.
create or replace function public.portal_shell_counts_v2(
  p_parts text[] default null,
  p_club jsonb default null
)
returns jsonb
language plpgsql
stable
set search_path = public
as $$
declare
  v_parts text[] := coalesce(
    p_parts, array['notifications', 'chats', 'tasks', 'calendar', 'academy', 'bugs', 'club']);
  v_out jsonb;
  v_club jsonb;
begin
  -- Проверка «человек портала» — внутри (и при одной части `club`).
  v_out := public.portal_shell_counts(array_remove(v_parts, 'club'));
  if 'club' = any (v_parts) then
    begin
      v_club := public.club_shell_counts(coalesce(p_club, '{}'::jsonb));
    exception when others then
      v_club := null;
    end;
    v_out := v_out || jsonb_build_object('club', v_club);
  end if;
  return v_out;
end;
$$;

comment on function public.portal_shell_counts_v2(text[], jsonb) is
  'Счётчики каркаса портала одним запросом: части portal_shell_counts и club — счётчики меню клуба (p_club — клубы разделов). Любому человеку портала.';

revoke all on function public.portal_shell_counts_v2(text[], jsonb) from public, anon;
grant execute on function public.portal_shell_counts_v2(text[], jsonb) to authenticated, service_role;

-- Событие «пересчитай счётчики клуба» — сотрудникам клубов изменённых строк;
-- строка без клуба — суперадминистраторам (остальных догонит страховочный
-- опрос). Одно событие на человека за команду, сколько бы строк она ни тронула.
create or replace function public.club_counts_shell_aiud()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.portal_shell_broadcast(u.user_id, array['club'])
     from (
       select distinct ur.user_id
         from (select distinct studio_id from changed) c
         join public.user_roles ur on ur.studio_id = c.studio_id
        where ur.role in ('owner', 'admin', 'trainer')
       union
       select r.user_id
         from public.access_user_rights r
        where r.portal and r.rights @> array['portal.admin']
          and exists (select 1 from changed where studio_id is null)
     ) u;
  return null;
end;
$$;

revoke all on function public.club_counts_shell_aiud() from public, anon, authenticated;

do $$
declare
  t text;
begin
  foreach t in array array['feedback', 'client_trainer_comments', 'client_requests', 'nps_responses']
  loop
    execute format('drop trigger if exists %I on public.%I', t || '_club_shell_ai', t);
    execute format('drop trigger if exists %I on public.%I', t || '_club_shell_au', t);
    execute format('drop trigger if exists %I on public.%I', t || '_club_shell_ad', t);
    execute format(
      'create trigger %I after insert on public.%I referencing new table as changed
         for each statement execute function public.club_counts_shell_aiud()',
      t || '_club_shell_ai', t);
    execute format(
      'create trigger %I after update on public.%I referencing new table as changed
         for each statement execute function public.club_counts_shell_aiud()',
      t || '_club_shell_au', t);
    execute format(
      'create trigger %I after delete on public.%I referencing old table as changed
         for each statement execute function public.club_counts_shell_aiud()',
      t || '_club_shell_ad', t);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Событие задачи несёт автора
-- ---------------------------------------------------------------------------

-- Портал после своего действия уже перезапросил списки — собственное событие
-- заставляло его делать это второй раз. В событии теперь `by` — кто сделал
-- (null — сервер: сроки, регулярные задачи): своё событие вкладка, только что
-- записавшая сама, пропускает; чужие обрабатывает как раньше.
create or replace function public.task_broadcast(p_task uuid, p_also uuid[] default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  r record;
  v_number bigint;
begin
  if to_regprocedure('realtime.send(jsonb,text,text,boolean)') is null then
    return;
  end if;
  select number into v_number from public.tasks where id = p_task;
  begin
    for r in
      select distinct user_id from public.task_members where task_id = p_task
      union
      select u from unnest(coalesce(p_also, '{}'::uuid[])) u
    loop
      perform realtime.send(
        jsonb_build_object('type', 'task', 'task_id', p_task, 'number', v_number,
                           'by', auth.uid()),
        'task', 'user:' || r.user_id::text, true);
    end loop;
  exception when others then
    null;
  end;
end;
$$;

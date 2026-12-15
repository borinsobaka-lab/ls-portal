-- ============================================================================
-- «Скорость и ошибки» (2026-12-15): свой сбор ошибок браузера и замеров
-- скорости портала. Без сторонних сервисов — данные остаются на нашем
-- сервере. Хранится 30 дней, выборочно (портал шлёт не каждый замер).
--
-- portal_telemetry — событие: вид (error — ошибка в браузере, vital —
-- показатель загрузки страницы LCP / CLS / INP / TTFB, nav — переход между
-- разделами, rpc — запрос к базе), имя, число (мс; у CLS — доля), страница —
-- шаблон маршрута (`/_authenticated/tasks/$number`, не адрес с номерами),
-- версия портала, класс устройства, у ошибки — стек. Персональных данных нет:
-- ни адресов с параметрами, ни текстов запросов; длины режет база.
--
-- weight — сколько запросов стоит за строкой: быстрые запросы портал
-- записывает выборочно (каждый 20-й, потом каждый 100-й), медленные — все;
-- отчёт считает число, перцентили и долю медленных с весами.
--
-- Таблицы закрыты браузеру. Отправить — portal_telemetry_submit (любой
-- человек портала; до 50 событий за вызов, до 300 в час на человека — лишнее
-- молча отбрасывается), отчёт — portal_telemetry_overview (portal.admin),
-- чистка — portal_telemetry_housekeeping (service_role, раз в сутки).
-- Идемпотентно.
-- ============================================================================

-- user_id без внешнего ключа: ключ потребовал бы индекс по человеку (удаление
-- учётной записи иначе читало бы всю таблицу), а строки и так живут 30 дней.
create table if not exists public.portal_telemetry (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  user_id uuid,
  kind text not null,
  name text not null,
  value real,
  weight smallint not null default 1,
  route text,
  version text,
  device text,
  detail jsonb,
  constraint portal_telemetry_kind_check check (kind in ('error', 'vital', 'nav', 'rpc')),
  constraint portal_telemetry_device_check check (device in ('phone', 'desktop')),
  constraint portal_telemetry_lengths_check check (
    char_length(name) between 1 and 200
    and char_length(coalesce(route, '')) <= 120
    and char_length(coalesce(version, '')) <= 20
    and (detail is null or pg_column_size(detail) <= 4096)
  )
);

-- Отчёт за период и чистка — по времени.
create index if not exists portal_telemetry_created_idx
  on public.portal_telemetry (created_at);

-- Предел на человека: счётчик текущего часа (одна строка на человека, а не
-- индекс по человеку на всей таблице замеров).
create table if not exists public.portal_telemetry_quota (
  user_id uuid primary key references auth.users (id) on delete cascade,
  hour_start timestamptz not null,
  used integer not null default 0
);

alter table public.portal_telemetry enable row level security;
alter table public.portal_telemetry_quota enable row level security;
revoke all on public.portal_telemetry from public, anon, authenticated;
revoke all on public.portal_telemetry_quota from public, anon, authenticated;

-- Приём пачки замеров. Событие: {kind, name, value, weight, route, version,
-- device, stack}. Непонятное событие пропускается, ошибок наружу нет — сбор
-- не должен мешать работе портала. Возвращает, сколько записано.
create or replace function public.portal_telemetry_submit(p_events jsonb)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_hour timestamptz := date_trunc('hour', now());
  v_used integer;
  v_room integer;
  v_count integer := 0;
begin
  if v_uid is null or not coalesce(public.is_portal_user(v_uid), false) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_events is null or jsonb_typeof(p_events) <> 'array' then
    return 0;
  end if;

  -- Счётчик часа; строка заблокирована до конца транзакции — параллельные
  -- вкладки одного человека предел не обойдут.
  insert into public.portal_telemetry_quota as q (user_id, hour_start, used)
  values (v_uid, v_hour, 0)
  on conflict (user_id) do update
    set used = case when q.hour_start = excluded.hour_start then q.used else 0 end,
        hour_start = excluded.hour_start
  returning q.used into v_used;
  v_room := 300 - v_used;
  if v_room <= 0 then
    return 0;
  end if;

  with raw as (
    select e.item, e.ord
      from jsonb_array_elements(p_events) with ordinality as e (item, ord)
     where e.ord <= 50 and jsonb_typeof(e.item) = 'object'
  ),
  parsed as (
    select r.ord,
           r.item ->> 'kind' as kind,
           -- Без переводов строк и без параметров адресов («?…» у ссылок).
           left(btrim(regexp_replace(
             regexp_replace(coalesce(r.item ->> 'name', ''), '(https?://[^\s?#)]*)[?#][^\s)]*', '\1', 'g'),
             '\s+', ' ', 'g')), 200) as name,
           case when jsonb_typeof(r.item -> 'value') = 'number'
                then least(greatest((r.item -> 'value')::numeric, 0), 600000)
           end as value,
           case when jsonb_typeof(r.item -> 'weight') = 'number'
                then least(greatest(round((r.item -> 'weight')::numeric), 1), 1000)::smallint
                else 1::smallint
           end as weight,
           -- Шаблон маршрута: всё после «?» и «#» отрезается.
           nullif(left(btrim(split_part(split_part(coalesce(r.item ->> 'route', ''), '?', 1), '#', 1)), 120), '') as route,
           nullif(left(btrim(coalesce(r.item ->> 'version', '')), 20), '') as version,
           case when r.item ->> 'device' = 'phone' then 'phone' else 'desktop' end as device,
           nullif(left(regexp_replace(coalesce(r.item ->> 'stack', ''),
             '(https?://[^\s?#)]*)[?#][^\s):]*', '\1', 'g'), 1500), '') as stack
      from raw r
  ),
  valid as (
    select p.*
      from parsed p
     where p.name <> ''
       and case p.kind
             when 'error' then true
             when 'vital' then p.name in ('LCP', 'CLS', 'INP', 'TTFB') and p.value is not null
             when 'nav' then p.name = 'nav' and p.value is not null
             when 'rpc' then p.name ~ '^(rpc/)?[A-Za-z0-9_]{1,80}$' and p.value is not null
             else false
           end
     order by p.ord
     limit v_room
  ),
  ins as (
    insert into public.portal_telemetry
      (user_id, kind, name, value, weight, route, version, device, detail)
    select v_uid, v.kind, v.name, v.value,
           case when v.kind = 'rpc' then v.weight else 1 end,
           v.route, v.version, v.device,
           case when v.kind = 'error' and v.stack is not null
                then jsonb_build_object('stack', v.stack) end
      from valid v
    returning 1
  )
  select count(*)::int into v_count from ins;

  if v_count > 0 then
    update public.portal_telemetry_quota set used = used + v_count where user_id = v_uid;
  end if;
  return v_count;
end;
$$;

-- Отчёт за p_days дней (1–30): страницы, запросы, ошибки.
--   pages    — страница × устройство × показатель (LCP, CLS, INP, TTFB, nav):
--              число замеров, p50 / p75 / p95;
--   requests — имя запроса: сколько раз (оценка по весам), p50, p95, самый
--              долгий, доля медленных (от 800 мс);
--   errors   — по тексту: сколько раз, у скольких людей, первая и последняя,
--              версии, страницы, устройства, пример стека.
create or replace function public.portal_telemetry_overview(p_days integer default 7)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_days integer := least(greatest(coalesce(p_days, 7), 1), 30);
  v_since timestamptz := now() - make_interval(days => v_days);
  v_result jsonb;
begin
  if not coalesce(public.access_has_right(auth.uid(), 'portal.admin'), false) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  with ev as (
    select * from public.portal_telemetry t where t.created_at >= v_since
  ),
  pages as (
    select coalesce(e.route, '') as route, e.device, e.name as metric,
           count(*)::int as n,
           percentile_cont(0.5) within group (order by e.value) as p50,
           percentile_cont(0.75) within group (order by e.value) as p75,
           percentile_cont(0.95) within group (order by e.value) as p95
      from ev e
     where e.kind in ('vital', 'nav') and e.value is not null
     group by 1, 2, 3
  ),
  rpc_w as (
    select e.name, e.value, e.weight,
           sum(e.weight) over (partition by e.name order by e.value, e.id) as cum,
           sum(e.weight) over (partition by e.name) as total
      from ev e
     where e.kind = 'rpc' and e.value is not null
  ),
  requests as (
    select w.name,
           max(w.total)::int as n,
           count(*)::int as samples,
           min(w.value) filter (where w.cum >= 0.5 * w.total) as p50,
           min(w.value) filter (where w.cum >= 0.95 * w.total) as p95,
           max(w.value) as max,
           coalesce(sum(w.weight) filter (where w.value >= 800), 0)::int as slow
      from rpc_w w
     group by w.name
  ),
  errors as (
    select e.name as message,
           count(*)::int as n,
           count(distinct e.user_id)::int as users,
           min(e.created_at) as first_at,
           max(e.created_at) as last_at,
           (array_agg(distinct e.version) filter (where e.version is not null))[1:10] as versions,
           (array_agg(distinct e.route) filter (where e.route is not null))[1:10] as routes,
           array_agg(distinct e.device) as devices,
           (array_agg(e.detail ->> 'stack' order by e.created_at desc)
              filter (where e.detail ? 'stack'))[1] as stack
      from ev e
     where e.kind = 'error'
     group by e.name
  )
  select jsonb_build_object(
    'days', v_days,
    'since', v_since,
    'events', (select count(*) from ev),
    'pages', coalesce((
      select jsonb_agg(to_jsonb(x) order by x.n desc, x.route)
        from (select * from pages order by n desc, route limit 2000) x), '[]'::jsonb),
    'requests', coalesce((
      select jsonb_agg(to_jsonb(x) order by x.slow desc, x.n desc, x.name)
        from (select * from requests order by slow desc, n desc, name limit 500) x), '[]'::jsonb),
    'errors', coalesce((
      select jsonb_agg(to_jsonb(x) order by x.last_at desc)
        from (select * from errors order by last_at desc limit 200) x), '[]'::jsonb)
  ) into v_result;
  return v_result;
end;
$$;

-- Чистка: замеры старше 30 дней и счётчики прошлых суток. Сколько удалено.
create or replace function public.portal_telemetry_housekeeping()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  delete from public.portal_telemetry where created_at < now() - interval '30 days';
  get diagnostics v_count = row_count;
  delete from public.portal_telemetry_quota where hour_start < now() - interval '1 day';
  return v_count;
end;
$$;

revoke all on function public.portal_telemetry_submit(jsonb) from public, anon;
revoke all on function public.portal_telemetry_overview(integer) from public, anon;
revoke all on function public.portal_telemetry_housekeeping() from public, anon, authenticated;
grant execute on function public.portal_telemetry_submit(jsonb) to authenticated;
grant execute on function public.portal_telemetry_overview(integer) to authenticated;
grant execute on function public.portal_telemetry_housekeeping() to service_role;

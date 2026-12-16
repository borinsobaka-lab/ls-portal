-- Календарь: «Каждый месяц» по выбранным числам (решение владельца 2026-12-16).
-- rrule.monthdays — числа месяца 1…31 (до 31 штук); числа нет в месяце
-- (31-е в апреле, 30-е в феврале) — повторение в последний день месяца.
-- Без monthdays — как раньше: число дня начала события. Актуальные
-- определения cal_rrule_valid и cal_occurrences — здесь.

create or replace function public.cal_rrule_valid(p jsonb)
 returns boolean
 language plpgsql
 immutable
as $function$
begin
  if p is null then
    return true;
  end if;
  if jsonb_typeof(p) <> 'object' or coalesce(p->>'freq', '') not in ('daily', 'workdays', 'weekly', 'monthly', 'yearly') then
    return false;
  end if;
  if p ? 'interval' and (jsonb_typeof(p->'interval') <> 'number' or (p->>'interval')::numeric not between 1 and 99) then
    return false;
  end if;
  if p->>'freq' = 'weekly' and (coalesce(jsonb_typeof(p->'weekdays'), '') <> 'array'
       or jsonb_array_length(p->'weekdays') not between 1 and 7
       or exists (select 1 from jsonb_array_elements(p->'weekdays') x
                   where jsonb_typeof(x) <> 'number' or x::text::numeric not between 1 and 7)) then
    return false;
  end if;
  if p ? 'monthdays' and (p->>'freq' <> 'monthly'
       or coalesce(jsonb_typeof(p->'monthdays'), '') <> 'array'
       or jsonb_array_length(p->'monthdays') not between 1 and 31
       or exists (select 1 from jsonb_array_elements(p->'monthdays') x
                   where jsonb_typeof(x) <> 'number' or x::text::numeric not in
                         (select g from generate_series(1, 31) g))) then
    return false;
  end if;
  if nullif(p->>'until', '') is not null then
    perform (p->>'until')::date;
  end if;
  return true;
exception when others then
  return false;
end;
$function$;

CREATE OR REPLACE FUNCTION public.cal_occurrences(e cal_events, p_from timestamp with time zone, p_to timestamp with time zone)
 RETURNS SETOF timestamp with time zone
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_dur interval := e.ends_at - e.starts_at;
  v_local timestamp := e.starts_at at time zone e.tz;
  v_d0 date := (e.starts_at at time zone e.tz)::date;
  v_t0 time := (e.starts_at at time zone e.tz)::time;
  v_freq text := e.rrule->>'freq';
  v_int integer := greatest(coalesce((e.rrule->>'interval')::numeric::int, 1), 1);
  v_days int[];
  v_mdays int[];
  v_until date := nullif(e.rrule->>'until', '')::date;
  v_first date;
  v_last date;
  v_dow0 integer;
  v_last0 integer;
begin
  if e.rrule is null then
    if e.starts_at < p_to and (e.ends_at > p_from or e.starts_at >= p_from) then
      return next e.starts_at;
    end if;
    return;
  end if;
  v_dow0 := extract(isodow from v_d0)::int;
  if jsonb_typeof(e.rrule->'weekdays') = 'array' then
    v_days := array(select x::int from jsonb_array_elements_text(e.rrule->'weekdays') x);
  end if;
  if jsonb_typeof(e.rrule->'monthdays') = 'array' then
    v_mdays := array(select x::numeric::int from jsonb_array_elements_text(e.rrule->'monthdays') x);
  end if;
  v_first := greatest(v_d0, ((p_from - v_dur) at time zone e.tz)::date - 1);
  v_last := (p_to at time zone e.tz)::date + 1;
  if v_until is not null then
    v_last := least(v_last, v_until);
  end if;
  v_last := least(v_last, v_first + 800);
  if v_last < v_first then
    return;
  end if;
  v_last0 := extract(day from v_local)::int;
  return query
    select s.o
      from (select (d.day + v_t0) at time zone e.tz as o, d.day
              from (select g::date as day from generate_series(v_first, v_last, interval '1 day') g) d) s
     where case v_freq
             when 'daily' then (s.day - v_d0) % v_int = 0
             when 'workdays' then not public.work_day_off(s.day)
             when 'weekly' then extract(isodow from s.day)::int = any (coalesce(v_days, array[v_dow0]))
                            and ((s.day - (v_d0 - (v_dow0 - 1))) / 7) % v_int = 0
             when 'monthly' then extract(day from s.day)::int = any (array(
                                   select least(m, extract(day from (date_trunc('month', s.day) + interval '1 month - 1 day'))::int)
                                     from unnest(coalesce(v_mdays, array[v_last0])) m))
                            and ((extract(year from s.day)::int * 12 + extract(month from s.day)::int)
                                 - (extract(year from v_d0)::int * 12 + extract(month from v_d0)::int)) % v_int = 0
             when 'yearly' then extract(month from s.day) = extract(month from v_d0)
                            and extract(day from s.day)::int =
                                  least(v_last0, extract(day from (date_trunc('month', s.day) + interval '1 month - 1 day'))::int)
                            and (extract(year from s.day)::int - extract(year from v_d0)::int) % v_int = 0
             else false
           end
       and s.o >= e.starts_at
       and not (s.o = any (e.exdates))
       and s.o < p_to and (s.o + v_dur > p_from or s.o >= p_from)
     order by s.o;
end;
$function$;


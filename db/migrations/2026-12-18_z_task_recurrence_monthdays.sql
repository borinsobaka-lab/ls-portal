-- Регулярные задачи «Каждый месяц» — по нескольким числам (решение владельца
-- 2026-12-18: повтор выбирается, как в «Календаре», — сегментами, у месяца —
-- кнопки чисел 1…31). Правило: `{"freq": "monthly", "monthdays": [1, 15]}`;
-- прежнее `{"freq": "monthly", "monthday": 5}` по-прежнему действует (портал
-- при сохранении пишет уже `monthdays`). Числа нет в месяце (31 в апреле) —
-- последний день месяца. Остальное — как в 2026-11-08_zzz_task_projects.sql.

create or replace function public.task_rec_next(p_rule jsonb, p_after date)
 returns date
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
declare
  v_freq text := p_rule->>'freq';
  d date := p_after;
  v_days int[];
  v_mdays int[];
  v_last int;
  i integer;
begin
  if v_freq = 'after_close' then
    return null;
  end if;
  if jsonb_typeof(p_rule->'weekdays') = 'array' then
    v_days := array(select x::int from jsonb_array_elements_text(p_rule->'weekdays') x);
  end if;
  if jsonb_typeof(p_rule->'monthdays') = 'array' and jsonb_array_length(p_rule->'monthdays') > 0 then
    v_mdays := array(select least(greatest(x::numeric::int, 1), 31)
                       from jsonb_array_elements_text(p_rule->'monthdays') x);
  else
    v_mdays := array[least(greatest(coalesce((p_rule->>'monthday')::int, 1), 1), 31)];
  end if;
  for i in 1..400 loop
    d := d + 1;
    if v_freq = 'monthly' then
      v_last := extract(day from (date_trunc('month', d) + interval '1 month - 1 day'))::int;
      if extract(day from d)::int = any (array(select least(m, v_last) from unnest(v_mdays) m)) then
        return d;
      end if;
    elsif v_freq = 'daily'
       or (v_freq = 'workdays' and not public.work_day_off(d))
       or (v_freq = 'weekly' and extract(isodow from d)::int = any (coalesce(v_days, array[1]))) then
      return d;
    end if;
  end loop;
  return null;
end;
$function$;

revoke all on function public.task_rec_next(jsonb, date) from public, anon, authenticated;

create or replace function public.task_rec_valid(p_rule jsonb)
 returns boolean
 language sql
 immutable
as $function$
  select p_rule->>'freq' in ('daily', 'workdays', 'weekly', 'monthly', 'after_close')
     and (p_rule->>'freq' <> 'weekly' or (jsonb_typeof(p_rule->'weekdays') = 'array'
          and jsonb_array_length(p_rule->'weekdays') between 1 and 7))
     and (p_rule->>'freq' <> 'monthly'
          or (case when p_rule ? 'monthdays' then
                     jsonb_typeof(p_rule->'monthdays') = 'array'
                     and jsonb_array_length(p_rule->'monthdays') between 1 and 31
                     and not exists (select 1 from jsonb_array_elements(p_rule->'monthdays') x
                                      where jsonb_typeof(x) <> 'number'
                                         or x::text::numeric not between 1 and 31
                                         or x::text::numeric <> trunc(x::text::numeric))
                   else coalesce((p_rule->>'monthday')::int, 0) between 1 and 31 end))
     and (p_rule->>'freq' <> 'after_close' or coalesce((p_rule->>'after_days')::int, -1) between 0 and 365)
$function$;

-- ИИ-агенты (MCP), «Календарь» (аудит 2026-12-26): смена времени, пояса или
-- повтора серии удаляет её изменённые и отменённые повторения
-- (cal_event_save). Портал предупреждает об этом в форме, агенту нужно знать
-- заранее, есть ли что терять: cal_event_series_changes — сколько у серии
-- изменённых (отдельные события с series_id) и отменённых (exdates)
-- повторений. Данных события не отдаёт; видит тот, кто видит событие.

create or replace function public.cal_event_series_changes(p_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  e public.cal_events := public.cal_require_event(p_id, 'view');
  v_changed integer := 0;
begin
  perform public.chat_require_portal();
  if e.rrule is null then
    return jsonb_build_object('changed', 0, 'cancelled', 0);
  end if;
  select count(*) into v_changed from public.cal_events c where c.series_id = e.id;
  -- Изменённое повторение тоже стоит в exdates серии — отменённые считаем без них.
  return jsonb_build_object(
    'changed', v_changed,
    'cancelled', greatest(coalesce(cardinality(e.exdates), 0) - v_changed, 0));
end;
$$;

revoke all on function public.cal_event_series_changes(uuid) from public, anon;
grant execute on function public.cal_event_series_changes(uuid) to authenticated, service_role;

comment on function public.cal_event_series_changes(uuid) is
  'Сколько у повторяющегося события изменённых (changed) и отменённых (cancelled) повторений — их сбросит смена времени, пояса или повтора серии. Тому, кто видит событие.';

-- Календарь: цвет события, звонок у события, описание с форматированием
-- (решения владельца 2026-12-17).
--
-- * cal_events.color — цвет события (ключ палитры Google: tomato, basil…;
--   null — цвет календаря). Список ключей — cal_event_colors(), он же в
--   портале (lib/calendar/logic.ts, EVENT_COLORS). Сетка получает его как
--   event_color (cal_events_range), карточка — color (cal_event_json),
--   выгрузка в Google — color (cal_google_export_rows → colorId).
-- * Звонок у события — cal_events.video (флаг был, теперь его ставит форма).
--   Комната Kinescope Speak — одна на событие, создаётся при первом входе:
--   cal_event_call_join (видит событие и звонок включён; комнаты нет —
--   needs_room) и cal_event_call_set_room (только service_role; комнату
--   создаёт сервер портала, lib/calendar/call.functions.ts). Комната
--   выключенного звонка и удалённого события — в chat_call_room_purge
--   (её разбирает уборка звонков чатов, call_id = id события).
-- * Описание — Markdown из редактора; предел — 20000 знаков (было 5000).
-- * «Место» портал больше не показывает и не заполняет (колонка осталась).
--
-- Актуальные определения cal_event_json, cal_events_range, cal_event_save,
-- cal_event_occurrence_save, cal_events_cleanup_ad, cal_google_export_rows — здесь.

alter table public.cal_events add column if not exists color text;
alter table public.cal_events add column if not exists call_room_id text;
alter table public.cal_events add column if not exists call_room_link text;

create or replace function public.cal_event_colors()
 returns text[]
 language sql
 immutable
as $function$
  select array['radicchio', 'cherry', 'flamingo', 'tomato', 'tangerine', 'pumpkin', 'mango',
               'banana', 'citron', 'avocado', 'pistachio', 'basil', 'sage', 'eucalyptus',
               'peacock', 'cobalt', 'blueberry', 'lavender', 'wisteria', 'grape', 'amethyst',
               'graphite', 'birch', 'cocoa']
$function$;
revoke all on function public.cal_event_colors() from public, anon;
grant execute on function public.cal_event_colors() to authenticated, service_role;

alter table public.cal_events drop constraint if exists cal_events_color_check;
alter table public.cal_events add constraint cal_events_color_check
  check (color is null or color = any (public.cal_event_colors()));

alter table public.cal_events drop constraint if exists cal_events_description_check;
alter table public.cal_events add constraint cal_events_description_check
  check (description is null or char_length(description) <= 20000);

alter table public.cal_events drop constraint if exists cal_events_call_room_check;
alter table public.cal_events add constraint cal_events_call_room_check
  check ((call_room_id is null) = (call_room_link is null)
         and (call_room_link is null or char_length(call_room_link) <= 1000));

create or replace function public.cal_event_json(e cal_events, p_uid uuid, p_occ timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  c public.cal_calendars;
  v_occ timestamptz := coalesce(p_occ, e.starts_at);
  v_end timestamptz := coalesce(p_occ, e.starts_at) + (e.ends_at - e.starts_at);
  a public.cal_attendees;
  v_level text := public.cal_level(e.calendar_id, p_uid);
begin
  select * into c from public.cal_calendars where id = e.calendar_id;
  select * into a from public.cal_attendees where event_id = e.id and user_id = p_uid;
  return jsonb_build_object(
    'id', e.id,
    'calendar', jsonb_build_object('id', c.id, 'name', c.name, 'color', c.color, 'kind', c.kind,
                                   'visible', v_level is not null),
    'title', e.title, 'description', e.description, 'location', e.location,
    'all_day', e.all_day, 'tz', e.tz,
    'starts_at', e.starts_at, 'ends_at', e.ends_at,
    'occ_start', v_occ, 'occ_end', v_end,
    'day_from', (v_occ at time zone e.tz)::date,
    'day_to', case when e.all_day then ((v_end at time zone e.tz) - interval '1 minute')::date
                   else (v_end at time zone e.tz)::date end,
    'rrule', e.rrule, 'series_id', e.series_id, 'original_start', e.original_start,
    'video', e.video, 'color', e.color, 'reminders', to_jsonb(e.reminders),
    'my_reminders', case when a.user_id is not null then to_jsonb(coalesce(a.reminders, e.reminders)) end,
    'my_response', a.response,
    'organizer_id', e.organizer_id,
    'attendees', coalesce((
      select jsonb_agg(jsonb_build_object('user_id', x.user_id, 'response', x.response)
                       order by (x.user_id = e.organizer_id) desc, x.added_at)
        from public.cal_attendees x where x.event_id = e.id), '[]'::jsonb),
    'can_edit', public.cal_event_access(e, p_uid) = 'edit',
    'created_at', e.created_at);
end;
$function$;

create or replace function public.cal_events_range(p_from timestamp with time zone, p_to timestamp with time zone, p_calendars uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := public.chat_require_portal();
  v_personal uuid := (select id from public.cal_calendars where kind = 'personal' and owner_id = v_uid);
  v_mine boolean;
begin
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > interval '400 days' then
    raise exception 'cal_invalid' using errcode = '22023';
  end if;
  v_mine := v_personal = any (coalesce(p_calendars, '{}'));
  return coalesce((
    with cals as (
      select c.id, c.color, public.cal_level(c.id, v_uid) as lvl
        from public.cal_calendars c
       where c.id = any (coalesce(p_calendars, '{}'))
    ), ev as (
      select e as r, k.color as cal_color, k.lvl
        from public.cal_events e join cals k on k.id = e.calendar_id
       where k.lvl is not null
         and e.starts_at < p_to
         and (case when e.rrule is null then e.ends_at >= p_from
                   else nullif(e.rrule->>'until', '') is null
                        or (e.rrule->>'until')::date >= (p_from at time zone e.tz)::date - 1 end)
      union all
      select e, coalesce((select c.color from public.cal_calendars c where c.id = v_personal), 'blue'),
             public.cal_level(e.calendar_id, v_uid)
        from public.cal_events e
        join public.cal_attendees a on a.event_id = e.id and a.user_id = v_uid and a.response <> 'declined'
       where v_mine
         and not exists (select 1 from cals k where k.id = e.calendar_id and k.lvl is not null)
         and e.starts_at < p_to
         and (case when e.rrule is null then e.ends_at >= p_from
                   else nullif(e.rrule->>'until', '') is null
                        or (e.rrule->>'until')::date >= (p_from at time zone e.tz)::date - 1 end)
    )
    select jsonb_agg(jsonb_build_object(
             'id', (ev.r).id, 'occ', o.occ, 'start', o.occ, 'end', o.occ + ((ev.r).ends_at - (ev.r).starts_at),
             'all_day', (ev.r).all_day,
             'day_from', (o.occ at time zone (ev.r).tz)::date,
             'day_to', ((o.occ + ((ev.r).ends_at - (ev.r).starts_at)) at time zone (ev.r).tz - interval '1 minute')::date,
             'title', (ev.r).title, 'location', (ev.r).location, 'calendar_id', (ev.r).calendar_id,
             'color', ev.cal_color, 'event_color', (ev.r).color, 'recurring', (ev.r).rrule is not null or (ev.r).series_id is not null,
             'video', (ev.r).video,
             'my_response', (select a.response from public.cal_attendees a
                              where a.event_id = (ev.r).id and a.user_id = v_uid),
             'attendees', (select count(*) from public.cal_attendees a where a.event_id = (ev.r).id),
             'can_edit', coalesce(ev.lvl in ('edit', 'manage'), false) or (ev.r).organizer_id is not distinct from v_uid,
             'organizer_id', (ev.r).organizer_id)
           order by o.occ)
      from ev
      cross join lateral public.cal_occurrences(ev.r, p_from, p_to) o(occ)), '[]'::jsonb);
end;
$function$;

create or replace function public.cal_event_save(p_id uuid, p jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := public.chat_require_portal();
  v_new boolean := p_id is null;
  o public.cal_events;
  n public.cal_events;
  v_day_from date;
  v_day_to date;
  v_target uuid[];
  v_added uuid[] := '{}';
  v_removed uuid[] := '{}';
  v_time_changed boolean := false;
  v_place_changed boolean := false;
  v_u uuid;
  r record;
begin
  if p is null or jsonb_typeof(p) <> 'object' then
    raise exception 'cal_invalid' using errcode = '22023';
  end if;
  if v_new then
    n.id := gen_random_uuid();
    n.calendar_id := coalesce(nullif(p->>'calendar_id', '')::uuid, public.cal_personal_id(v_uid));
    n.tz := public.cal_user_tz(v_uid);
    n.all_day := false;
    n.exdates := '{}';
    n.video := false;
    n.reminders := '{15}';
    n.organizer_id := v_uid;
    n.created_by := v_uid;
    n.created_at := now();
    if coalesce(public.cal_level(n.calendar_id, v_uid), '') not in ('edit', 'manage') then
      raise exception 'cal_forbidden' using errcode = '42501';
    end if;
  else
    o := public.cal_require_event(p_id, 'edit', true);
    n := o;
    if p ? 'calendar_id' and nullif(p->>'calendar_id', '')::uuid is distinct from o.calendar_id then
      n.calendar_id := nullif(p->>'calendar_id', '')::uuid;
      if n.series_id is not null
         or coalesce(public.cal_level(n.calendar_id, v_uid), '') not in ('edit', 'manage') then
        raise exception 'cal_forbidden' using errcode = '42501';
      end if;
    end if;
  end if;

  if p ? 'title' then n.title := btrim(coalesce(p->>'title', '')); end if;
  if p ? 'description' then n.description := nullif(btrim(coalesce(p->>'description', '')), ''); end if;
  if p ? 'location' then n.location := nullif(btrim(coalesce(p->>'location', '')), ''); end if;
  if p ? 'all_day' then n.all_day := coalesce((p->>'all_day')::boolean, false); end if;
  if p ? 'tz' and nullif(p->>'tz', '') is not null then
    if not exists (select 1 from pg_timezone_names where name = p->>'tz') then
      raise exception 'cal_invalid' using errcode = '22023';
    end if;
    n.tz := p->>'tz';
  end if;
  if p ? 'starts_at' then n.starts_at := (p->>'starts_at')::timestamptz; end if;
  if p ? 'ends_at' then n.ends_at := (p->>'ends_at')::timestamptz; end if;
  if p ? 'rrule' then n.rrule := case when jsonb_typeof(p->'rrule') = 'object' then p->'rrule' end; end if;
  if p ? 'video' then n.video := coalesce((p->>'video')::boolean, false); end if;
  if p ? 'color' then
    n.color := nullif(p->>'color', '');
    if n.color is not null and not (n.color = any (public.cal_event_colors())) then
      raise exception 'cal_invalid' using errcode = '22023';
    end if;
  end if;
  -- Звонок выключили — комнату Kinescope удалит уборка звонков.
  if not n.video and n.call_room_id is not null then
    insert into public.chat_call_room_purge (call_id, room_id) values (n.id, n.call_room_id)
    on conflict do nothing;
    n.call_room_id := null;
    n.call_room_link := null;
  end if;
  if p ? 'reminders' then n.reminders := coalesce(public.cal_reminders_parse(p->'reminders'), '{}'); end if;

  if coalesce(n.title, '') = '' then
    raise exception 'cal_title_required' using errcode = '22023';
  end if;
  if n.starts_at is null then
    raise exception 'cal_invalid' using errcode = '22023';
  end if;
  n.ends_at := coalesce(n.ends_at, n.starts_at);
  if n.all_day then
    -- Весь день: с полуночи первого дня до полуночи после последнего.
    v_day_from := (n.starts_at at time zone n.tz)::date;
    v_day_to := greatest(((n.ends_at at time zone n.tz) - interval '1 minute')::date, v_day_from);
    n.starts_at := v_day_from::timestamp at time zone n.tz;
    n.ends_at := (v_day_to + 1)::timestamp at time zone n.tz;
  end if;
  if n.ends_at < n.starts_at then
    raise exception 'cal_end_before_start' using errcode = '22023';
  end if;
  if n.ends_at - n.starts_at > interval '366 days' then
    raise exception 'cal_invalid' using errcode = '22023';
  end if;
  if not public.cal_rrule_valid(n.rrule) or (n.series_id is not null and n.rrule is not null) then
    raise exception 'cal_rrule_invalid' using errcode = '22023';
  end if;
  if n.rrule is not null and nullif(n.rrule->>'until', '') is not null
     and (n.rrule->>'until')::date < (n.starts_at at time zone n.tz)::date then
    raise exception 'cal_rrule_invalid' using errcode = '22023';
  end if;

  if not v_new then
    v_time_changed := n.starts_at is distinct from o.starts_at or n.ends_at is distinct from o.ends_at
                      or n.all_day is distinct from o.all_day or n.tz is distinct from o.tz
                      or n.rrule is distinct from o.rrule;
    v_place_changed := n.location is distinct from o.location or n.video is distinct from o.video;
    if v_time_changed and o.rrule is not null then
      delete from public.cal_events where series_id = o.id;
      n.exdates := '{}';
    end if;
  end if;
  n.updated_at := now();

  if v_new then
    insert into public.cal_events select n.*;
  else
    update public.cal_events
       set calendar_id = n.calendar_id, title = n.title, description = n.description, location = n.location,
           all_day = n.all_day, starts_at = n.starts_at, ends_at = n.ends_at, tz = n.tz, rrule = n.rrule,
           exdates = n.exdates, video = n.video, reminders = n.reminders, updated_at = n.updated_at,
           color = n.color, call_room_id = n.call_room_id, call_room_link = n.call_room_link
     where id = n.id;
  end if;

  -- Участники: организатор всегда в списке.
  if v_new then
    insert into public.cal_attendees (event_id, user_id, response, responded_at)
    values (n.id, coalesce(n.organizer_id, v_uid), 'accepted', now())
    on conflict do nothing;
  end if;
  if p ? 'attendees' then
    if jsonb_typeof(p->'attendees') <> 'array' or jsonb_array_length(p->'attendees') > 200 then
      raise exception 'cal_invalid' using errcode = '22023';
    end if;
    v_target := array(
      select distinct x::uuid from jsonb_array_elements_text(p->'attendees') x
       where public.is_portal_user(x::uuid)
      union
      select n.organizer_id where n.organizer_id is not null);
    select coalesce(array_agg(a.user_id), '{}') into v_removed
      from public.cal_attendees a
     where a.event_id = n.id and not (a.user_id = any (v_target));
    delete from public.cal_attendees where event_id = n.id and user_id = any (v_removed);
    with ins as (
      insert into public.cal_attendees (event_id, user_id)
      select n.id, u from unnest(v_target) u
      on conflict do nothing
      returning user_id)
    select coalesce(array_agg(user_id), '{}') into v_added from ins;
  end if;

  -- Уведомления.
  for r in select a.user_id, a.response from public.cal_attendees a where a.event_id = n.id and a.user_id <> v_uid loop
    if r.user_id = any (v_added) then
      perform public.notif_send_ex(r.user_id, 'cal.invite', 'Приглашение: ' || n.title,
        public.cal_when_text(n.starts_at, n.ends_at, n.all_day, n.tz, r.user_id)
          || case when n.rrule is not null then ' · повторяется' else '' end
          || ' · ' || public.chat_display_name(v_uid),
        public.cal_url(n.id, case when n.series_id is not null then n.starts_at end),
        v_uid, 'cal:' || n.id::text, false, true);
    elsif (v_time_changed or v_place_changed) and r.response <> 'declined' then
      perform public.notif_send_ex(r.user_id, 'cal.change',
        case when v_time_changed then 'Встреча перенесена: ' else 'Встреча изменена: ' end || n.title,
        public.cal_when_text(n.starts_at, n.ends_at, n.all_day, n.tz, r.user_id)
          || coalesce(' · ' || n.location, ''),
        public.cal_url(n.id, case when n.series_id is not null then n.starts_at end),
        v_uid, 'cal:' || n.id::text, false, true);
    end if;
  end loop;
  foreach v_u in array v_removed loop
    continue when v_u = v_uid;
    perform public.notif_send_ex(v_u, 'cal.change', 'Вас убрали из встречи', n.title,
      null, v_uid, null, false, true);
  end loop;

  perform public.cal_broadcast(n.id, v_removed);
  return n.id;
end;
$function$;

create or replace function public.cal_event_occurrence_save(p_id uuid, p_occ timestamp with time zone, p jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  s public.cal_events := public.cal_require_event(p_id, 'edit', true);
  v_new uuid := gen_random_uuid();
begin
  if s.rrule is null then
    return public.cal_event_save(p_id, p);
  end if;
  if p_occ is null or not exists (
       select 1 from public.cal_occurrences(s, p_occ, p_occ + interval '1 second') o where o = p_occ) then
    raise exception 'cal_occurrence_not_found' using errcode = 'P0002';
  end if;
  insert into public.cal_events
    (id, calendar_id, title, description, location, all_day, starts_at, ends_at, tz, rrule, exdates,
     series_id, original_start, video, reminders, organizer_id, created_by, color)
  values (v_new, s.calendar_id, s.title, s.description, s.location, s.all_day, p_occ,
          p_occ + (s.ends_at - s.starts_at), s.tz, null, '{}', s.id, p_occ, s.video, s.reminders,
          s.organizer_id, auth.uid(), s.color);
  insert into public.cal_attendees (event_id, user_id, response, responded_at, reminders)
  select v_new, a.user_id, a.response, a.responded_at, a.reminders
    from public.cal_attendees a where a.event_id = s.id;
  update public.cal_events set exdates = array_append(exdates, p_occ), updated_at = now() where id = s.id;
  return public.cal_event_save(v_new, coalesce(p, '{}'::jsonb) - 'rrule' - 'calendar_id');
end;
$function$;

create or replace function public.cal_events_cleanup_ad()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  delete from public.notif_items where group_key = 'cal:' || old.id::text;
  if old.call_room_id is not null then
    insert into public.chat_call_room_purge (call_id, room_id) values (old.id, old.call_room_id)
    on conflict do nothing;
  end if;
  return null;
end;
$function$;

create or replace function public.cal_google_export_rows(p_user uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  g public.cal_google_accounts;
  v_personal uuid;
  v_from timestamptz := now() - interval '30 days';
begin
  select * into g from public.cal_google_accounts where user_id = p_user;
  if not found then
    return null;
  end if;
  select id into v_personal from public.cal_calendars where kind = 'personal' and owner_id = p_user;
  return jsonb_build_object(
    'export_enabled', g.export_enabled and public.is_portal_user(p_user),
    'export_target', g.export_target,
    'own_calendar_id', g.own_calendar_id,
    'tz', public.cal_user_tz(p_user),
    'events', case when g.export_enabled and public.is_portal_user(p_user) then coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', e.id, 'title', e.title, 'description', e.description, 'location', e.location,
               'all_day', e.all_day, 'starts_at', e.starts_at, 'ends_at', e.ends_at, 'tz', e.tz,
               'day_from', (e.starts_at at time zone e.tz)::date,
               'day_to', ((e.ends_at at time zone e.tz) - interval '1 minute')::date,
               'rrule', e.rrule, 'exdates', to_jsonb(e.exdates),
               'video', e.video, 'color', e.color,
               'reminders', to_jsonb(coalesce(e.my_reminders, e.reminders)),
               'off_weekdays', case when e.rrule->>'freq' = 'workdays' then (
                 select coalesce(jsonb_agg(d::date order by d), '[]'::jsonb)
                   from generate_series(greatest((e.starts_at at time zone e.tz)::date, (v_from at time zone e.tz)::date),
                                        (now() at time zone e.tz)::date + 400, interval '1 day') d
                  where extract(isodow from d) <= 5 and public.work_day_off(d::date)
                    and (nullif(e.rrule->>'until', '') is null or d::date <= (e.rrule->>'until')::date)) end)
             order by e.starts_at)
        from (select e.*, a.reminders as my_reminders
                from public.cal_events e
                left join public.cal_attendees a on a.event_id = e.id and a.user_id = p_user
               where (case when e.rrule is null then e.ends_at >= v_from
                           else nullif(e.rrule->>'until', '') is null
                                or (e.rrule->>'until')::date >= (v_from at time zone e.tz)::date end)
                 and ((g.export_personal and e.calendar_id = v_personal)
                      or (g.export_invites and a.user_id is not null and e.calendar_id is distinct from v_personal)
                      or (e.calendar_id = any (g.export_shared) and public.cal_level(e.calendar_id, p_user) is not null))
                 -- Встречу, от которой отказался, не выгружаем, даже из своего календаря.
                 and coalesce(a.response, '') <> 'declined'
               order by e.starts_at
               limit 3000) e), '[]'::jsonb) else '[]'::jsonb end,
    'links', coalesce((
      select jsonb_agg(jsonb_build_object('event_id', l.event_id, 'gcal_id', l.gcal_id,
                                          'gevent_id', l.gevent_id, 'hash', l.hash))
        from public.cal_google_links l where l.user_id = p_user), '[]'::jsonb));
end;
$function$;

-- Войти в звонок события: проверки и ссылка комнаты (нет — сервер создаст).
create or replace function public.cal_event_call_join(p_id uuid)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_uid uuid := public.chat_require_portal();
  e public.cal_events := public.cal_require_event(p_id, 'view');
begin
  if not e.video then
    raise exception 'cal_call_off' using errcode = '22023';
  end if;
  return jsonb_build_object('event_id', e.id, 'title', e.title,
                            'link', e.call_room_link, 'needs_room', e.call_room_link is null);
end;
$function$;
revoke all on function public.cal_event_call_join(uuid) from public, anon;
grant execute on function public.cal_event_call_join(uuid) to authenticated, service_role;

-- Комната, созданная сервером. Уже есть (успел другой) — отдаёт её, used = false:
-- лишнюю комнату сервер удаляет. Звонок выключили или события нет — link = null.
create or replace function public.cal_event_call_set_room(p_id uuid, p_room_id text, p_link text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_link text;
begin
  update public.cal_events set call_room_id = p_room_id, call_room_link = p_link
   where id = p_id and video and call_room_id is null
  returning call_room_link into v_link;
  if found then
    return jsonb_build_object('link', v_link, 'used', true);
  end if;
  select call_room_link into v_link from public.cal_events where id = p_id and video;
  return jsonb_build_object('link', v_link, 'used', false);
end;
$function$;
revoke all on function public.cal_event_call_set_room(uuid, text, text) from public, anon, authenticated;
grant execute on function public.cal_event_call_set_room(uuid, text, text) to service_role;

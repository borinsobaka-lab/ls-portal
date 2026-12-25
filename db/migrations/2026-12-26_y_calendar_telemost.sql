-- Календарь: звонок события в Яндекс Телемосте (решение владельца 2026-12-25).
--
-- Третий вариант рядом с LadyFitPro и Zoom: cal_events.call_provider =
-- 'telemost', встреча — в Телемосте того, кто его выбрал
-- (cal_events.telemost_user_id). Подключение — один раз (OAuth Яндекса):
-- cal_telemost_accounts (ключи — шифртекстом сервера портала),
-- cal_telemost_oauth_states — одноразовые ключи входа.
--
-- Проще, чем Zoom: у встречи Телемоста нет ни названия, ни времени, и удалить
-- её через API нельзя. Поэтому ссылка создаётся один раз (cal_telemost_meetings,
-- строка на событие; нет ссылки — её ещё надо создать), при переносе события не
-- меняется, а после удаления события остаётся в Телемосте (владелец согласен).
-- Нужна ли событию ссылка, решает триггер на cal_events; создаёт сервер
-- (lib/calendar/telemost-sync.server.ts): cal_telemost_claim → cal_telemost_finish.
-- У серии ссылка одна, изменённое повторение — по ней же.
-- Все таблицы закрыты браузеру.

alter table public.cal_events add column if not exists telemost_user_id uuid;
alter table public.cal_events drop constraint if exists cal_events_call_provider_check;
alter table public.cal_events add constraint cal_events_call_provider_check
  check (call_provider in ('meet', 'zoom', 'telemost'));

create table if not exists public.cal_telemost_accounts (
  user_id uuid primary key references auth.users(id) on delete cascade,
  yandex_user_id text,
  yandex_login text,
  token_cipher text not null,
  access_cipher text not null,
  access_until timestamptz not null,
  -- Ключ обновления живёт столько же, сколько основной: продлеваем заранее.
  refresh_at timestamptz not null,
  token_lease_until timestamptz,
  status text not null default 'ok' check (status in ('ok', 'revoked')),
  last_error text check (last_error is null or char_length(last_error) <= 500),
  connected_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.cal_telemost_oauth_states (
  state_hash text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  -- Вход из формы события — в отдельном окне: после него окно закрывается.
  popup boolean not null default false,
  expires_at timestamptz not null
);

create table if not exists public.cal_telemost_meetings (
  event_id uuid primary key references public.cal_events(id) on delete cascade,
  user_id uuid not null,
  meeting_id text,
  join_url text check (join_url is null or char_length(join_url) <= 1000),
  lease_until timestamptz,
  retry_at timestamptz,
  attempts integer not null default 0,
  last_error text check (last_error is null or char_length(last_error) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists cal_telemost_meetings_wait_idx on public.cal_telemost_meetings (created_at)
  where join_url is null;
create index if not exists cal_telemost_meetings_user_idx on public.cal_telemost_meetings (user_id);

alter table public.cal_telemost_accounts enable row level security;
alter table public.cal_telemost_oauth_states enable row level security;
alter table public.cal_telemost_meetings enable row level security;
revoke all on public.cal_telemost_accounts, public.cal_telemost_oauth_states, public.cal_telemost_meetings
  from anon, authenticated;
grant select, insert, update, delete on public.cal_telemost_accounts, public.cal_telemost_oauth_states,
  public.cal_telemost_meetings to service_role;

-- ---- Нужна ли событию ссылка Телемоста --------------------------------------------------

create or replace function public.cal_telemost_mark(p_event uuid)
returns void language plpgsql security definer set search_path to 'public' as $function$
declare
  e public.cal_events;
begin
  select * into e from public.cal_events where id = p_event;
  if e.id is null then
    return;
  end if;
  if not e.video or e.call_provider <> 'telemost' or e.telemost_user_id is null
     or (e.series_id is not null and exists (
           select 1 from public.cal_events s
            where s.id = e.series_id and s.video and s.call_provider = 'telemost')) then
    delete from public.cal_telemost_meetings where event_id = e.id;
    return;
  end if;
  delete from public.cal_telemost_meetings where event_id = e.id and user_id <> e.telemost_user_id;
  insert into public.cal_telemost_meetings (event_id, user_id) values (e.id, e.telemost_user_id)
  on conflict (event_id) do nothing;
end;
$function$;

create or replace function public.cal_events_telemost()
returns trigger language plpgsql security definer set search_path to 'public' as $function$
declare
  v_child uuid;
begin
  if tg_op = 'INSERT' then
    if new.video and new.call_provider = 'telemost' then
      perform public.cal_telemost_mark(new.id);
    end if;
    return null;
  end if;
  if (new.call_provider <> 'telemost' and old.call_provider <> 'telemost')
     or (new.video, new.call_provider, new.telemost_user_id)
        is not distinct from (old.video, old.call_provider, old.telemost_user_id) then
    return null;
  end if;
  perform public.cal_telemost_mark(new.id);
  -- Изменённые повторения шли по ссылке серии — теперь, может быть, нужны свои.
  for v_child in select c.id from public.cal_events c where c.series_id = new.id loop
    perform public.cal_telemost_mark(v_child);
  end loop;
  return null;
end;
$function$;

drop trigger if exists cal_events_telemost_aiu on public.cal_events;
create trigger cal_events_telemost_aiu after insert or update on public.cal_events
  for each row execute function public.cal_events_telemost();

-- ---- Для карточки события и страницы «Интеграция» -------------------------------------

create or replace function public.cal_event_telemost(e public.cal_events)
returns jsonb language sql stable security definer set search_path to 'public' as $function$
  select jsonb_build_object(
    'url', m.join_url,
    'state', case when m.join_url is not null then 'ready'
                  when z.user_id is null or z.status <> 'ok' then 'disconnected'
                  when m.last_error is not null then 'error'
                  else 'pending' end,
    'error', m.last_error,
    'user_id', coalesce(m.user_id, e.telemost_user_id))
    from (select 1) one
    left join lateral (
      select x.* from public.cal_telemost_meetings x
       where x.event_id in (e.id, e.series_id)
       order by (x.event_id = e.id) desc limit 1) m on true
    left join public.cal_telemost_accounts z on z.user_id = coalesce(m.user_id, e.telemost_user_id)
$function$;

create or replace function public.cal_telemost_get()
returns jsonb language plpgsql stable security definer set search_path to 'public' as $function$
declare
  v_uid uuid := public.chat_require_portal();
  z public.cal_telemost_accounts;
begin
  select * into z from public.cal_telemost_accounts where user_id = v_uid;
  if not found then
    return null;
  end if;
  return jsonb_build_object(
    'email', z.yandex_login, 'status', z.status, 'last_error', z.last_error, 'connected_at', z.connected_at,
    'upcoming', (select count(*) from public.cal_telemost_meetings m join public.cal_events e on e.id = m.event_id
                  where m.user_id = v_uid and m.join_url is not null
                    and (e.ends_at >= now()
                         or (e.rrule is not null
                             and (nullif(e.rrule->>'until', '') is null
                                  or (e.rrule->>'until')::date >= (now() at time zone e.tz)::date)))));
end;
$function$;
comment on function public.cal_telemost_get() is
  'Подключение Яндекс Телемоста вызывающего: аккаунт Яндекса, состояние, сколько предстоящих событий со ссылкой; null — не подключён';

-- ---- Серверу портала -------------------------------------------------------------------

create or replace function public.cal_telemost_claim(p_limit integer default 10, p_event uuid default null)
returns jsonb language plpgsql security definer set search_path to 'public' as $function$
declare
  v jsonb;
begin
  with pick as (
    select m.event_id
      from public.cal_telemost_meetings m
      join public.cal_telemost_accounts z on z.user_id = m.user_id and z.status = 'ok'
     where m.join_url is null
       and (m.lease_until is null or m.lease_until < now())
       and (case when p_event is null then m.attempts < 12 and (m.retry_at is null or m.retry_at <= now())
                 else m.event_id = p_event
                      or m.event_id = (select c.series_id from public.cal_events c where c.id = p_event) end)
     order by m.created_at
     limit greatest(1, least(p_limit, 100))
     for update of m skip locked
  ), upd as (
    update public.cal_telemost_meetings m set lease_until = now() + interval '2 minutes'
      from pick where m.event_id = pick.event_id
    returning m.event_id, m.user_id
  )
  select coalesce(jsonb_agg(to_jsonb(upd)), '[]'::jsonb) into v from upd;
  return v;
end;
$function$;

-- Итог. Пока создавали ссылку, событие удалили или звонок выключили — ссылка не нужна.
create or replace function public.cal_telemost_finish(
  p_event uuid, p_user uuid, p_meeting text, p_url text,
  p_error text default null, p_retry_minutes integer default 5)
returns void language plpgsql security definer set search_path to 'public' as $function$
begin
  if p_error is not null then
    update public.cal_telemost_meetings
       set lease_until = null, attempts = attempts + 1, last_error = left(p_error, 500),
           retry_at = now() + make_interval(mins => greatest(1, p_retry_minutes)), updated_at = now()
     where event_id = p_event and user_id = p_user and join_url is null;
  else
    update public.cal_telemost_meetings
       set meeting_id = p_meeting, join_url = p_url, lease_until = null, retry_at = null, attempts = 0,
           last_error = null, updated_at = now()
     where event_id = p_event and user_id = p_user and join_url is null;
    if found then
      -- Ссылка появилась — её надо передать и в Google Календарь участников.
      update public.cal_events set updated_at = now() where id = p_event or series_id = p_event;
    end if;
  end if;
  if exists (select 1 from public.cal_events where id = p_event) then
    perform public.cal_broadcast(p_event);
  end if;
end;
$function$;

-- Право продлить ключ: null — его сейчас продлевает другой контейнер.
create or replace function public.cal_telemost_token_lease(p_user uuid)
returns text language sql security definer set search_path to 'public' as $function$
  update public.cal_telemost_accounts set token_lease_until = now() + interval '40 seconds'
   where user_id = p_user and status = 'ok' and (token_lease_until is null or token_lease_until < now())
  returning token_cipher;
$function$;

revoke all on function public.cal_telemost_mark(uuid), public.cal_events_telemost(),
  public.cal_event_telemost(public.cal_events), public.cal_telemost_get(),
  public.cal_telemost_claim(integer, uuid),
  public.cal_telemost_finish(uuid, uuid, text, text, text, integer),
  public.cal_telemost_token_lease(uuid) from public, anon, authenticated;
grant execute on function public.cal_telemost_get() to authenticated, service_role;
grant execute on function public.cal_telemost_claim(integer, uuid),
  public.cal_telemost_finish(uuid, uuid, text, text, text, integer),
  public.cal_telemost_token_lease(uuid) to service_role;

-- ---- Прежние функции с третьим вариантом звонка -----------------------------------------

CREATE OR REPLACE FUNCTION public.cal_event_save(p_id uuid, p jsonb)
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
    n.call_provider := 'meet';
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
  -- Где звонок: LadyFitPro, Zoom или Яндекс Телемост. Zoom и Телемост выбирает
  -- тот, кто их подключил, — встреча создаётся в его аккаунте; дальше событие правит любой, кому можно.
  if p ? 'call_provider' then
    n.call_provider := coalesce(nullif(p->>'call_provider', ''), 'meet');
    if n.call_provider not in ('meet', 'zoom', 'telemost') then
      raise exception 'cal_invalid' using errcode = '22023';
    end if;
  end if;
  if not n.video then
    n.call_provider := 'meet';
  end if;
  if n.call_provider <> 'zoom' then
    n.zoom_user_id := null;
  elsif n.zoom_user_id is null
        -- Zoom того, кто выбрал, отключён, а ссылки так и нет — звонок берёт на себя тот, кто правит.
        or (not exists (select 1 from public.cal_zoom_accounts z
                         where z.user_id = n.zoom_user_id and z.status = 'ok')
            and exists (select 1 from public.cal_zoom_accounts z where z.user_id = v_uid and z.status = 'ok')
            and not exists (select 1 from public.cal_zoom_meetings m
                             where m.event_id in (n.id, n.series_id) and m.join_url is not null)) then
    if not exists (select 1 from public.cal_zoom_accounts z where z.user_id = v_uid and z.status = 'ok') then
      raise exception 'cal_zoom_not_connected' using errcode = '22023';
    end if;
    n.zoom_user_id := v_uid;
  end if;
  if n.call_provider <> 'telemost' then
    n.telemost_user_id := null;
  elsif n.telemost_user_id is null
        -- Телемост того, кто выбрал, отключён, а ссылки так и нет — как у Zoom.
        or (not exists (select 1 from public.cal_telemost_accounts z
                         where z.user_id = n.telemost_user_id and z.status = 'ok')
            and exists (select 1 from public.cal_telemost_accounts z where z.user_id = v_uid and z.status = 'ok')
            and not exists (select 1 from public.cal_telemost_meetings m
                             where m.event_id in (n.id, n.series_id) and m.join_url is not null)) then
    if not exists (select 1 from public.cal_telemost_accounts z where z.user_id = v_uid and z.status = 'ok') then
      raise exception 'cal_telemost_not_connected' using errcode = '22023';
    end if;
    n.telemost_user_id := v_uid;
  end if;
  -- Звонок выключили или он теперь не в портале — комнату Kinescope удалит уборка звонков.
  if (not n.video or n.call_provider <> 'meet') and n.call_room_id is not null then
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
    v_place_changed := n.location is distinct from o.location or n.video is distinct from o.video
                       or n.call_provider is distinct from o.call_provider;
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
           color = n.color, call_room_id = n.call_room_id, call_room_link = n.call_room_link,
           call_provider = n.call_provider, zoom_user_id = n.zoom_user_id,
           telemost_user_id = n.telemost_user_id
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
    perform public.access_reach_require(v_uid, 'meet', array(
      select u from unnest(v_target) u
       where u is distinct from n.organizer_id
         and not exists (select 1 from public.cal_attendees a where a.event_id = n.id and a.user_id = u)));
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

  -- Новым участникам — личное сообщение с карточкой встречи от того, кто позвал.
  perform public.cal_event_send_cards(n.id, v_uid, v_added);

  perform public.cal_broadcast(n.id, v_removed);
  return n.id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.cal_event_occurrence_save(p_id uuid, p_occ timestamp with time zone, p jsonb)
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
     series_id, original_start, video, reminders, organizer_id, created_by, color, call_provider, zoom_user_id,
     telemost_user_id)
  values (v_new, s.calendar_id, s.title, s.description, s.location, s.all_day, p_occ,
          p_occ + (s.ends_at - s.starts_at), s.tz, null, '{}', s.id, p_occ, s.video, s.reminders,
          s.organizer_id, auth.uid(), s.color, s.call_provider, s.zoom_user_id,
          s.telemost_user_id);
  insert into public.cal_attendees (event_id, user_id, response, responded_at, reminders)
  select v_new, a.user_id, a.response, a.responded_at, a.reminders
    from public.cal_attendees a where a.event_id = s.id;
  update public.cal_events set exdates = array_append(exdates, p_occ), updated_at = now() where id = s.id;
  return public.cal_event_save(v_new, coalesce(p, '{}'::jsonb) - 'rrule' - 'calendar_id');
end;
$function$;

CREATE OR REPLACE FUNCTION public.cal_event_json(e cal_events, p_uid uuid, p_occ timestamp with time zone DEFAULT NULL::timestamp with time zone)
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
    'video', e.video, 'call_provider', e.call_provider,
    'zoom', case when e.video and e.call_provider = 'zoom' then public.cal_event_zoom(e) end,
    'telemost', case when e.video and e.call_provider = 'telemost' then public.cal_event_telemost(e) end,
    'color', e.color, 'reminders', to_jsonb(e.reminders),
    'my_reminders', case when a.user_id is not null then to_jsonb(coalesce(a.reminders, e.reminders)) end,
    'my_response', a.response,
    'organizer_id', e.organizer_id,
    'attendees', coalesce((
      select jsonb_agg(jsonb_build_object('user_id', x.user_id, 'response', x.response)
                       order by (x.user_id = e.organizer_id) desc, x.added_at)
        from public.cal_attendees x where x.event_id = e.id), '[]'::jsonb),
    'can_edit', public.cal_event_access(e, p_uid) = 'edit',
    'can_delete', public.cal_event_can_delete(e, p_uid),
    'created_at', e.created_at);
end;
$function$;

CREATE OR REPLACE FUNCTION public.cal_event_call_join(p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := public.chat_require_portal();
  e public.cal_events := public.cal_require_event(p_id, 'view');
begin
  if not e.video then
    raise exception 'cal_call_off' using errcode = '22023';
  end if;
  if e.call_provider = 'zoom' then
    return jsonb_build_object('event_id', e.id, 'title', e.title, 'provider', 'zoom',
                              'link', public.cal_event_zoom(e)->>'url', 'needs_room', false);
  end if;
  if e.call_provider = 'telemost' then
    return jsonb_build_object('event_id', e.id, 'title', e.title, 'provider', 'telemost',
                              'link', public.cal_event_telemost(e)->>'url', 'needs_room', false);
  end if;
  return jsonb_build_object('event_id', e.id, 'title', e.title, 'provider', 'meet',
                            'link', e.call_room_link, 'needs_room', e.call_room_link is null);
end;
$function$;

CREATE OR REPLACE FUNCTION public.cal_google_export_rows(p_user uuid)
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
               'video', e.video,
               'call_provider', e.call_provider,
               'call_url', case when not e.video then null when e.call_provider = 'zoom' then (
                 select z.join_url from public.cal_zoom_meetings z
                  where z.event_id in (e.id, e.series_id) and z.join_url is not null
                  order by (z.event_id = e.id) desc limit 1)
                 when e.call_provider = 'telemost' then (
                 select z.join_url from public.cal_telemost_meetings z
                  where z.event_id in (e.id, e.series_id) and z.join_url is not null
                  order by (z.event_id = e.id) desc limit 1) end, 'color', e.color,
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

-- ============================================================================
-- Календарь: интеграция с Google Календарём (решение владельца 2026-12-16;
-- прежнее «синхронизации с Google нет» от 2026-11-08 отменено).
--
-- Человек сам подключает свой Google-аккаунт («Календарь» → «Интеграция»,
-- вход Google OAuth на сервере портала) и выбирает направления:
-- - «Из Google в портал» (`import_enabled`): события выбранных календарей
--   Google (`import_calendar_ids`) копируются в `cal_google_events` и видны
--   на сетке портала только ему, слоем «Google» (только чтение — правятся в
--   Google). Окно — 60 дней назад и год вперёд, повторы развёрнуты Google.
-- - «Из портала в Google» (`export_enabled`): события, которые человек видит
--   в своём календаре портала, — его личного календаря (`export_personal`),
--   встречи из других календарей, где он участник, кроме отклонённых
--   (`export_invites`), и выбранные общие
--   календари (`export_shared`) — создаются в Google: в отдельном календаре
--   «LadyFitPro» (`export_target = 'own'`, создаёт сервер, id —
--   `own_calendar_id`) или в основном (`primary`). Связь событие портала →
--   событие Google — `cal_google_links` (хэш выгруженного: не изменилось —
--   не трогаем). Выгруженное помечено в Google (`extendedProperties`) и
--   обратно не загружается.
--
-- Синхронизирует сервер портала (`lib/calendar/google-sync.server.ts`,
-- фоновый цикл): `cal_google_due` — кому пора; загрузка — раз в 5 минут
-- (`import_due_at`), выгрузка — когда события поменялись
-- (`export_dirty_at` ставят триггеры на `cal_events` / `cal_attendees`) и
-- раз в 30 минут для проверки. Доступ Google (refresh token) — только
-- шифртекстом сервера (`token_cipher`), ключ — ANALYTICS_SECRETS_KEY.
--
-- Все таблицы закрыты браузеру. Браузеру — `cal_google_get`,
-- `cal_google_settings_save`, `cal_google_sync_request`, `cal_google_range`;
-- серверу (service_role) — `cal_google_due`, `cal_google_export_rows`,
-- `cal_google_import_store`. Идемпотентно.
-- ============================================================================

-- 1. Таблицы ------------------------------------------------------------------------

create table if not exists public.cal_google_accounts (
  user_id uuid primary key references auth.users (id) on delete cascade,
  google_email text,
  token_cipher text not null,
  import_enabled boolean not null default true,
  import_calendar_ids text[] not null default '{}',
  export_enabled boolean not null default true,
  export_target text not null default 'own' check (export_target in ('own', 'primary')),
  export_personal boolean not null default true,
  export_invites boolean not null default true,
  export_shared uuid[] not null default '{}',
  -- Календари Google человека: [{id, name, color, primary, own, writable}].
  google_calendars jsonb not null default '[]'::jsonb,
  own_calendar_id text,
  status text not null default 'ok' check (status in ('ok', 'error', 'revoked')),
  last_error text check (last_error is null or char_length(last_error) <= 500),
  last_import_at timestamptz,
  last_export_at timestamptz,
  import_due_at timestamptz not null default now(),
  export_dirty_at timestamptz default now(),
  export_retry_at timestamptz,
  export_checked_at timestamptz,
  connected_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists cal_google_accounts_import_idx on public.cal_google_accounts (import_due_at);
create index if not exists cal_google_accounts_dirty_idx on public.cal_google_accounts (export_dirty_at)
  where export_dirty_at is not null;
alter table public.cal_google_accounts enable row level security;

create table if not exists public.cal_google_events (
  user_id uuid not null references public.cal_google_accounts (user_id) on delete cascade,
  gcal_id text not null,
  gevent_id text not null,
  title text not null default '',
  description text,
  location text,
  all_day boolean not null default false,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  -- Весь день: первый и последний день (включительно), как дал Google.
  day_from date,
  day_to date,
  html_link text,
  meet_link text,
  primary key (user_id, gcal_id, gevent_id)
);
create index if not exists cal_google_events_range_idx on public.cal_google_events (user_id, starts_at);
alter table public.cal_google_events enable row level security;

create table if not exists public.cal_google_links (
  user_id uuid not null references public.cal_google_accounts (user_id) on delete cascade,
  -- Без внешнего ключа: удалённое событие портала нужно убрать и из Google.
  event_id uuid not null,
  gcal_id text not null,
  gevent_id text not null,
  hash text not null,
  synced_at timestamptz not null default now(),
  primary key (user_id, event_id)
);
alter table public.cal_google_links enable row level security;

-- Вход Google: state — на 10 минут, одному человеку (хранится SHA-256).
create table if not exists public.cal_google_oauth_states (
  state_hash text primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  expires_at timestamptz not null
);
alter table public.cal_google_oauth_states enable row level security;

revoke all on public.cal_google_accounts, public.cal_google_events, public.cal_google_links,
              public.cal_google_oauth_states from public, anon, authenticated;
grant select, insert, update, delete on public.cal_google_accounts, public.cal_google_events,
              public.cal_google_links, public.cal_google_oauth_states to service_role;

-- 2. «Есть что выгрузить» — триггеры на события и участников -----------------------

create or replace function public.cal_google_mark_event()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ids uuid[];
  v_cals uuid[];
begin
  if not exists (select 1 from public.cal_google_accounts) then
    return null;
  end if;
  if tg_op = 'DELETE' then
    v_ids := array[old.id];
    v_cals := array[old.calendar_id];
  elsif tg_op = 'UPDATE' then
    v_ids := array[new.id];
    v_cals := array[new.calendar_id, old.calendar_id];
  else
    v_ids := array[new.id];
    v_cals := array[new.calendar_id];
  end if;
  update public.cal_google_accounts g
     set export_dirty_at = now()
   where g.status <> 'revoked'
     and (g.user_id in (select a.user_id from public.cal_attendees a where a.event_id = any (v_ids))
          or g.user_id in (select c.owner_id from public.cal_calendars c
                            where c.id = any (v_cals) and c.kind = 'personal')
          or g.export_shared && v_cals);
  return null;
end;
$$;
drop trigger if exists cal_google_mark_event_aiud on public.cal_events;
create trigger cal_google_mark_event_aiud
  after insert or update or delete on public.cal_events
  for each row execute function public.cal_google_mark_event();

create or replace function public.cal_google_mark_attendee()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.cal_google_accounts g
     set export_dirty_at = now()
   where g.status <> 'revoked'
     and g.user_id in (new.user_id, old.user_id);
  return null;
end;
$$;
drop trigger if exists cal_google_mark_attendee_aiud on public.cal_attendees;
create trigger cal_google_mark_attendee_aiud
  after insert or update or delete on public.cal_attendees
  for each row execute function public.cal_google_mark_attendee();

-- 3. Браузеру ----------------------------------------------------------------------

-- Подключение человека (без доступа Google) или null.
create or replace function public.cal_google_get()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := public.chat_require_portal();
  g public.cal_google_accounts;
begin
  select * into g from public.cal_google_accounts where user_id = v_uid;
  if not found then
    return null;
  end if;
  return jsonb_build_object(
    'google_email', g.google_email,
    'import_enabled', g.import_enabled,
    'import_calendar_ids', to_jsonb(g.import_calendar_ids),
    'export_enabled', g.export_enabled,
    'export_target', g.export_target,
    'export_personal', g.export_personal,
    'export_invites', g.export_invites,
    'export_shared', to_jsonb(g.export_shared),
    'google_calendars', g.google_calendars,
    'status', g.status,
    'last_error', g.last_error,
    'last_import_at', g.last_import_at,
    'last_export_at', g.last_export_at,
    'exported_count', (select count(*) from public.cal_google_links l where l.user_id = v_uid),
    'imported_count', (select count(*) from public.cal_google_events x where x.user_id = v_uid),
    'syncing', g.export_dirty_at is not null or g.import_due_at <= now(),
    'connected_at', g.connected_at);
end;
$$;

-- Настройки: направления, календари Google для загрузки, что выгружать.
create or replace function public.cal_google_settings_save(p jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := public.chat_require_portal();
  g public.cal_google_accounts;
  v_ids text[];
  v_shared uuid[];
begin
  if p is null or jsonb_typeof(p) <> 'object' then
    raise exception 'cal_invalid' using errcode = '22023';
  end if;
  select * into g from public.cal_google_accounts where user_id = v_uid for update;
  if not found then
    raise exception 'cal_google_not_connected' using errcode = 'P0002';
  end if;
  if p ? 'import_enabled' then g.import_enabled := coalesce((p->>'import_enabled')::boolean, false); end if;
  if p ? 'export_enabled' then g.export_enabled := coalesce((p->>'export_enabled')::boolean, false); end if;
  if p ? 'export_personal' then g.export_personal := coalesce((p->>'export_personal')::boolean, false); end if;
  if p ? 'export_invites' then g.export_invites := coalesce((p->>'export_invites')::boolean, false); end if;
  if p ? 'export_target' then
    if coalesce(p->>'export_target', '') not in ('own', 'primary') then
      raise exception 'cal_invalid' using errcode = '22023';
    end if;
    g.export_target := p->>'export_target';
  end if;
  if p ? 'import_calendar_ids' then
    if jsonb_typeof(p->'import_calendar_ids') <> 'array' then
      raise exception 'cal_invalid' using errcode = '22023';
    end if;
    -- Только календари этого аккаунта Google и не «LadyFitPro» портала.
    v_ids := array(
      select distinct x from jsonb_array_elements_text(p->'import_calendar_ids') x
       where exists (select 1 from jsonb_array_elements(g.google_calendars) c
                      where c->>'id' = x and not coalesce((c->>'own')::boolean, false))
         and x is distinct from g.own_calendar_id
       limit 50);
    g.import_calendar_ids := v_ids;
  end if;
  if p ? 'export_shared' then
    if jsonb_typeof(p->'export_shared') <> 'array' then
      raise exception 'cal_invalid' using errcode = '22023';
    end if;
    -- Только общие календари, которые человек видит.
    v_shared := array(
      select distinct c.id from public.cal_calendars c
       where c.id in (select x::uuid from jsonb_array_elements_text(p->'export_shared') x)
         and c.kind = 'shared'
         and public.cal_level(c.id, v_uid) is not null
       limit 50);
    g.export_shared := v_shared;
  end if;

  update public.cal_google_accounts
     set import_enabled = g.import_enabled, export_enabled = g.export_enabled,
         export_personal = g.export_personal, export_invites = g.export_invites,
         export_target = g.export_target, import_calendar_ids = g.import_calendar_ids,
         export_shared = g.export_shared,
         import_due_at = now(), export_dirty_at = now(), export_retry_at = null,
         updated_at = now()
   where user_id = v_uid;
  -- Загрузку выключили или календарь сняли — его события уходят сразу.
  delete from public.cal_google_events x
   where x.user_id = v_uid
     and (not g.import_enabled or not (x.gcal_id = any (g.import_calendar_ids)));
  perform public.cal_broadcast(null, array[v_uid]);
end;
$$;

-- «Синхронизировать сейчас».
create or replace function public.cal_google_sync_request()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := public.chat_require_portal();
begin
  update public.cal_google_accounts
     set import_due_at = now(), export_dirty_at = now(), export_retry_at = null,
         status = case when status = 'error' then 'ok' else status end
   where user_id = v_uid;
  if not found then
    raise exception 'cal_google_not_connected' using errcode = 'P0002';
  end if;
end;
$$;

-- События Google человека за период (только свои, только при включённой загрузке).
create or replace function public.cal_google_range(p_from timestamptz, p_to timestamptz)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := public.chat_require_portal();
  g public.cal_google_accounts;
begin
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > interval '400 days' then
    raise exception 'cal_invalid' using errcode = '22023';
  end if;
  select * into g from public.cal_google_accounts where user_id = v_uid;
  if not found or not g.import_enabled then
    return '[]'::jsonb;
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'gcal_id', x.gcal_id, 'id', x.gevent_id, 'title', x.title,
             'description', x.description, 'location', x.location,
             'all_day', x.all_day, 'start', x.starts_at, 'end', x.ends_at,
             'day_from', x.day_from, 'day_to', x.day_to,
             'html_link', x.html_link, 'meet_link', x.meet_link)
           order by x.starts_at)
      from public.cal_google_events x
     where x.user_id = v_uid
       and x.gcal_id = any (g.import_calendar_ids)
       and x.starts_at < p_to
       and x.ends_at >= p_from), '[]'::jsonb);
end;
$$;

-- 4. Серверу (service_role) ------------------------------------------------------------

-- Кому пора: загрузка по сроку, выгрузка — есть изменения или пора проверить.
create or replace function public.cal_google_due(p_limit integer default 20)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'user_id', d.user_id, 'import', d.do_import, 'export', d.do_export) order by d.due), '[]'::jsonb)
    from (
      select g.user_id,
             g.import_due_at <= now() as do_import,
             coalesce(g.export_retry_at, '-infinity') <= now()
               and (g.export_dirty_at is not null
                    or coalesce(g.export_checked_at, '-infinity') < now() - interval '30 minutes') as do_export,
             least(g.import_due_at, coalesce(g.export_dirty_at, 'infinity')) as due
        from public.cal_google_accounts g
       where g.status <> 'revoked'
         and (g.import_due_at <= now()
              or (coalesce(g.export_retry_at, '-infinity') <= now()
                  and (g.export_dirty_at is not null
                       or coalesce(g.export_checked_at, '-infinity') < now() - interval '30 minutes')))
       order by 4
       limit greatest(1, least(coalesce(p_limit, 20), 100))
    ) d
$$;

-- Что выгрузить человеку: настройки, события по его выбору и прежние связи.
-- Окно: события, которые не закончились 30 дней назад (повторы — с
-- повторениями позже). У «по рабочим дням» — будние выходные дни
-- (`off_weekdays`, производственный календарь на 400 дней): в Google такой
-- повтор — «пн–пт» без этих дней.
create or replace function public.cal_google_export_rows(p_user uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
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
$$;

-- Отпечаток загруженных событий календаря (изменилось ли что-то).
create or replace function public.cal_google_events_sign(p_user uuid, p_gcal text)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select md5(coalesce(string_agg(
           concat_ws('|', x.gevent_id, x.title, x.description, x.location, x.all_day, x.starts_at, x.ends_at,
                     x.html_link, x.meet_link), '#' order by x.gevent_id), ''))
    from public.cal_google_events x
   where x.user_id = p_user and x.gcal_id = p_gcal
$$;

-- Загруженные события одного календаря Google: заменить целиком.
create or replace function public.cal_google_import_store(p_user uuid, p_gcal text, p_items jsonb)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tz text := public.cal_user_tz(p_user);
  v_count integer;
  v_before text;
  v_after text;
begin
  if jsonb_typeof(coalesce(p_items, 'null'::jsonb)) <> 'array' then
    raise exception 'cal_invalid' using errcode = '22023';
  end if;
  v_before := public.cal_google_events_sign(p_user, p_gcal);
  delete from public.cal_google_events where user_id = p_user and gcal_id = p_gcal;
  insert into public.cal_google_events
    (user_id, gcal_id, gevent_id, title, description, location, all_day, starts_at, ends_at,
     day_from, day_to, html_link, meet_link)
  select p_user, p_gcal, x->>'id', left(coalesce(x->>'title', ''), 500),
         left(nullif(x->>'description', ''), 8000), left(nullif(x->>'location', ''), 500),
         coalesce((x->>'all_day')::boolean, false),
         case when coalesce((x->>'all_day')::boolean, false)
              then (x->>'day_from')::date::timestamp at time zone v_tz
              else (x->>'start')::timestamptz end,
         case when coalesce((x->>'all_day')::boolean, false)
              then ((x->>'day_to')::date + 1)::timestamp at time zone v_tz
              else greatest((x->>'end')::timestamptz, (x->>'start')::timestamptz) end,
         nullif(x->>'day_from', '')::date, nullif(x->>'day_to', '')::date,
         left(nullif(x->>'html_link', ''), 1000), left(nullif(x->>'meet_link', ''), 1000)
    from (select distinct on (y->>'id') y as x
            from jsonb_array_elements(p_items) y
           where nullif(y->>'id', '') is not null
           limit 5000) s
  on conflict do nothing;
  get diagnostics v_count = row_count;
  -- Сетка открытого портала обновится, только если что-то поменялось.
  v_after := public.cal_google_events_sign(p_user, p_gcal);
  if v_after is distinct from v_before then
    perform public.cal_broadcast(null, array[p_user]);
  end if;
  return v_count;
end;
$$;

-- 5. Права на функции --------------------------------------------------------------------

do $$
declare
  f text;
begin
  foreach f in array array[
    'public.cal_google_mark_event()',
    'public.cal_google_mark_attendee()',
    'public.cal_google_due(integer)',
    'public.cal_google_events_sign(uuid, text)',
    'public.cal_google_export_rows(uuid)',
    'public.cal_google_import_store(uuid, text, jsonb)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
  foreach f in array array[
    'public.cal_google_get()',
    'public.cal_google_settings_save(jsonb)',
    'public.cal_google_sync_request()',
    'public.cal_google_range(timestamptz, timestamptz)'
  ] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated, service_role', f);
  end loop;
end $$;

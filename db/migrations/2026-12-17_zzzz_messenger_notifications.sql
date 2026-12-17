-- Уведомления портала в Telegram и MAX (решение владельца 2026-12-17).
--
-- Переписка чатов через бота (2026-12-17_zzz_chat_bridge.sql) оказалась
-- неудобной и убрана: нет группы «с ботом», отметки «через Telegram», очереди
-- сообщений и связи сообщений. Боты остаются — как ещё один канал
-- уведомлений, как почта: человек подключает свой Telegram или MAX в
-- «Уведомления» → «Настройки» (ссылкой, почтой и кодом из письма или логином
-- и паролем Platrum — как прежде), и бот присылает ему копию уведомлений
-- портала. В «Что и куда присылать» у каждого вида появляется канал
-- «Мессенджер» (`prefs.<вид>.messenger`, по умолчанию включён — человек сам
-- подключил бота). Как у почты, копия не уходит, пока человек смотрит на
-- портал; в «Не беспокоить» и тихие часы — без звука.
--
-- Таблицы переименованы: `chat_bridge_bots` → `messenger_bots`,
-- `chat_bridge_accounts` → `messenger_accounts` (без выбора чата),
-- `chat_bridge_dialogs` → `messenger_dialogs`, `chat_bridge_link_tokens` →
-- `messenger_link_tokens`, `chat_bridge_inbox` → `messenger_inbox` (токены
-- ботов и подключения людей сохраняются). Очередь отправки —
-- `messenger_deliveries` (ставит `notif_send_ex`, отправляет сервер портала).
-- Таблицы закрыты браузеру. Браузеру — `messenger_status`,
-- `messenger_link_start`, `messenger_unlink`, `messenger_test`,
-- администратору (`portal.admin`) — `messenger_admin_overview`,
-- `messenger_admin_unlink`; остальное — серверу (service_role).

-- ---------------------------------------------------------------- убрать переписку

drop trigger if exists chat_messages_bridge_bi on public.chat_messages;
drop trigger if exists chat_messages_bridge_aiu on public.chat_messages;
drop trigger if exists chat_members_bridge_ai on public.chat_members;

do $$
declare
  r record;
begin
  for r in
    select p.oid::regprocedure as sig
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and (p.proname like 'chat\_bridge\_%'
            or p.proname in ('chat_messages_bridge_bi', 'chat_messages_bridge_aiu',
                             'chat_members_bridge_ai'))
  loop
    execute format('drop function if exists %s', r.sig);
  end loop;
end;
$$;

drop table if exists public.chat_bridge_outbox;
drop table if exists public.chat_bridge_message_map;

update public.chat_chats set settings = settings - 'bridge' where settings ? 'bridge';

-- Сообщение без отметки «через мессенджер» (определение до 2026-12-17_zzz_chat_bridge.sql).
CREATE OR REPLACE FUNCTION public.chat_message_json(m chat_messages, p_viewer uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select jsonb_build_object(
    'id', m.id,
    'chat_id', m.chat_id,
    'seq', m.seq,
    'author_id', m.author_id,
    'kind', m.kind,
    'content', case when m.deleted_at is null then m.content end,
    'text', case when m.deleted_at is null then m.body_text else '' end,
    'attachments', case when m.deleted_at is null then m.attachments else '[]'::jsonb end,
    'mentions', to_jsonb(m.mentions),
    'mention_all', m.mention_all,
    'forward', m.forward,
    'reply', case when m.reply_to_seq is null then null else (
      select jsonb_build_object(
        'seq', r.seq,
        'author_id', r.author_id,
        'text', case when r.deleted_at is null then left(r.body_text, 200) else '' end,
        'files', case when r.deleted_at is null then jsonb_array_length(r.attachments) else 0 end,
        'deleted', r.deleted_at is not null)
        from public.chat_messages r
       where r.chat_id = m.chat_id and r.seq = m.reply_to_seq) end,
    'reactions', coalesce((
      select jsonb_agg(jsonb_build_object('emoji', x.emoji, 'count', x.cnt, 'mine', x.mine,
                                          'users', x.users) order by x.first_at)
        from (select r.emoji, count(*)::int as cnt, bool_or(r.user_id = p_viewer) as mine,
                     to_jsonb(array_agg(r.user_id order by r.created_at)) as users,
                     min(r.created_at) as first_at
                from public.chat_reactions r
               where r.message_id = m.id
               group by r.emoji) x), '[]'::jsonb),
    'pinned', exists (select 1 from public.chat_pins p where p.message_id = m.id),
    -- Свой client_id — браузер убирает по нему черновик отправки.
    'client_id', case when m.author_id = p_viewer then m.client_id end,
    'created_at', m.created_at,
    'edited_at', m.edited_at,
    'deleted', m.deleted_at is not null,
    -- «Прочитал» (пост канала): сколько отметили из тех, кто был в чате.
    'ack', case when m.ack_required and m.deleted_at is null then jsonb_build_object(
      'count', (select count(*) from public.chat_message_acks a where a.message_id = m.id),
      'total', (select count(*) from public.chat_members cm
                 where cm.chat_id = m.chat_id and cm.joined_seq < m.seq
                   and cm.user_id is distinct from m.author_id),
      'mine', exists (select 1 from public.chat_message_acks a
                       where a.message_id = m.id and a.user_id = p_viewer)) end,
    -- Опрос: варианты с голосами; у неанонимного — кто голосовал (до 50 на вариант).
    'poll', (select jsonb_build_object(
               'question', p.question, 'multiple', p.multiple, 'anonymous', p.anonymous,
               'closed', p.closed_at is not null,
               'voters', (select count(distinct v.user_id) from public.chat_poll_votes v
                           where v.message_id = m.id),
               'options', (select jsonb_agg(jsonb_build_object(
                                     'id', o->>'id', 'text', o->>'text',
                                     'count', (select count(*) from public.chat_poll_votes v
                                                where v.message_id = m.id and v.option_id = o->>'id'),
                                     'mine', exists (select 1 from public.chat_poll_votes v
                                                      where v.message_id = m.id and v.option_id = o->>'id'
                                                        and v.user_id = p_viewer),
                                     'users', case when not p.anonymous then coalesce((
                                       select jsonb_agg(x.user_id) from (
                                         select v.user_id from public.chat_poll_votes v
                                          where v.message_id = m.id and v.option_id = o->>'id'
                                          order by v.created_at limit 50) x), '[]'::jsonb) end)
                                   order by e.ord)
                             from jsonb_array_elements(p.options) with ordinality as e(o, ord)))
               from public.chat_polls p where p.message_id = m.id and m.deleted_at is null)
  )
$function$;

alter table public.chat_messages drop constraint if exists chat_messages_via_check;
alter table public.chat_messages drop column if exists via;

-- ---------------------------------------------------------------- таблицы ботов

do $$
begin
  if to_regclass('public.chat_bridge_bots') is not null and to_regclass('public.messenger_bots') is null then
    alter table public.chat_bridge_bots rename to messenger_bots;
  end if;
  if to_regclass('public.chat_bridge_accounts') is not null and to_regclass('public.messenger_accounts') is null then
    alter table public.chat_bridge_accounts rename to messenger_accounts;
  end if;
  if to_regclass('public.chat_bridge_dialogs') is not null and to_regclass('public.messenger_dialogs') is null then
    alter table public.chat_bridge_dialogs rename to messenger_dialogs;
  end if;
  if to_regclass('public.chat_bridge_link_tokens') is not null and to_regclass('public.messenger_link_tokens') is null then
    alter table public.chat_bridge_link_tokens rename to messenger_link_tokens;
  end if;
  if to_regclass('public.chat_bridge_inbox') is not null and to_regclass('public.messenger_inbox') is null then
    alter table public.chat_bridge_inbox rename to messenger_inbox;
  end if;
end;
$$;

alter index if exists public.chat_bridge_accounts_user_idx rename to messenger_accounts_user_idx;
alter index if exists public.chat_bridge_link_tokens_user_idx rename to messenger_link_tokens_user_idx;
alter index if exists public.chat_bridge_inbox_due_idx rename to messenger_inbox_due_idx;

alter table public.messenger_accounts drop column if exists current_chat_id;
alter table public.messenger_accounts drop column if exists pending;

create table if not exists public.messenger_deliveries (
  id bigint generated always as identity primary key,
  notif_id uuid references public.notif_items(id) on delete set null,
  account_id uuid not null references public.messenger_accounts(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null,
  title text not null,
  body text,
  url text,
  silent boolean not null default false,
  status text not null default 'pending' check (status in ('pending', 'sent', 'failed')),
  attempts integer not null default 0,
  next_at timestamptz not null default now(),
  lease_until timestamptz,
  error text,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);
create index if not exists messenger_deliveries_due_idx
  on public.messenger_deliveries (next_at, id) where status = 'pending';
create index if not exists messenger_deliveries_account_idx on public.messenger_deliveries (account_id);
create index if not exists messenger_deliveries_user_idx on public.messenger_deliveries (user_id, created_at);

alter table public.messenger_deliveries enable row level security;
revoke all on public.messenger_bots, public.messenger_accounts, public.messenger_dialogs,
  public.messenger_link_tokens, public.messenger_inbox, public.messenger_deliveries
  from anon, authenticated;
grant all on public.messenger_bots, public.messenger_accounts, public.messenger_dialogs,
  public.messenger_link_tokens, public.messenger_inbox, public.messenger_deliveries
  to service_role;

-- ---------------------------------------------------------------- уведомления

-- Мессенджер для вида: по умолчанию включён (человек сам подключил бота).
create or replace function public.notif_messenger_allowed(p_user uuid, p_kind text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((
    select (s.prefs -> p_kind ->> 'messenger')::boolean
      from public.portal_user_settings s
     where s.user_id = p_user
       and jsonb_typeof(s.prefs -> p_kind -> 'messenger') = 'boolean'
  ), true)
$$;
revoke all on function public.notif_messenger_allowed(uuid, text) from public, anon, authenticated;
grant execute on function public.notif_messenger_allowed(uuid, text) to service_role;

-- Сейчас «Не беспокоить» или тихие часы человека.
create or replace function public.notif_quiet_now(p_user uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  s public.portal_user_settings;
  v_local timestamp;
  v_t time;
begin
  select * into s from public.portal_user_settings where user_id = p_user;
  if not found then
    return false;
  end if;
  if s.dnd_until is not null and s.dnd_until > now() then
    return true;
  end if;
  if not s.quiet_enabled then
    return false;
  end if;
  v_local := now() at time zone (case when public.portal_tz_valid(s.timezone) then s.timezone else 'Europe/Moscow' end);
  if s.quiet_weekends and extract(isodow from v_local) in (6, 7) then
    return true;
  end if;
  v_t := v_local::time;
  if s.quiet_from = s.quiet_to then
    return false;
  elsif s.quiet_from < s.quiet_to then
    return v_t >= s.quiet_from and v_t < s.quiet_to;
  end if;
  return v_t >= s.quiet_from or v_t < s.quiet_to;
end;
$$;
revoke all on function public.notif_quiet_now(uuid) from public, anon, authenticated;
grant execute on function public.notif_quiet_now(uuid) to service_role;

create or replace function public.notif_send_ex(p_user uuid, p_kind text, p_title text, p_body text,
  p_url text, p_actor uuid, p_group_key text, p_force_push boolean, p_feed boolean)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_title text := left(coalesce(nullif(btrim(p_title), ''), 'Уведомление'), 300);
  v_body text := left(nullif(btrim(p_body), ''), 1000);
  v_url text := case when p_url like '/%' then left(p_url, 1000) end;
  v_watching boolean;
  v_allowed boolean;
  v_push boolean;
  v_email text;
  v_messenger boolean := false;
  v_grouped boolean := false;
  v_count integer := 1;
  v_event jsonb;
  v_actor text;
  v_full_body text;
begin
  if p_user is null or (p_actor is not null and p_actor = p_user) then
    return null;
  end if;
  if not public.is_portal_user(p_user) then
    return null;
  end if;
  v_watching := public.portal_is_watching(p_user);
  v_allowed := p_force_push or public.notif_push_allowed(p_user, p_kind);
  -- Пуш — на все устройства, даже когда портал открыт перед глазами
  -- (решение владельца 2026-12-16: не пропустить ничего). Открытое и
  -- активное окно системное уведомление не показывает — его покажет само
  -- (public/sw.js), остальные устройства звонят.
  v_push := p_force_push or v_allowed;
  if not p_force_push and not v_watching and public.notif_email_allowed(p_user, p_kind) then
    v_email := public.notif_email_address(p_user);
  end if;
  -- Мессенджер — как почта: не тому, кто смотрит на портал.
  if not p_force_push and not v_watching and public.notif_messenger_allowed(p_user, p_kind) then
    v_messenger := exists (
      select 1 from public.messenger_accounts a
        join public.messenger_bots b on b.messenger = a.messenger
       where a.user_id = p_user and a.blocked_at is null and b.enabled and b.token_cipher is not null);
  end if;

  -- Открытому порталу: всплывающее уведомление и счётчик.
  select jsonb_build_object(
           'kind', p_kind, 'title', v_title, 'body', v_body, 'url', v_url,
           'actor_id', p_actor,
           'actor_name', nullif(btrim(pr.full_name), ''),
           'actor_avatar', pr.avatar_url,
           'feed', p_feed, 'toast', v_allowed)
    into v_event
    from (select 1) one left join public.profiles pr on pr.id = p_actor;

  if not p_feed and not v_push and v_email is null and not v_messenger then
    perform public.notif_broadcast(p_user, v_event);
    return null;
  end if;

  if p_group_key is not null then
    update public.notif_items n
       set kind = p_kind,
           title = v_title,
           body = v_body,
           url = coalesce(v_url, n.url),
           actor_id = p_actor,
           count = n.count + 1,
           updated_at = now()
     where n.user_id = p_user and n.group_key = p_group_key and n.read_at is null
    returning n.id, n.count into v_id, v_count;
    v_grouped := v_id is not null;
  end if;

  if v_id is null then
    insert into public.notif_items (user_id, kind, title, body, url, actor_id, group_key, feed)
    values (p_user, p_kind, v_title, v_body, v_url, p_actor, left(p_group_key, 200), p_feed)
    returning id into v_id;
  end if;

  perform public.notif_broadcast(p_user,
    v_event || jsonb_build_object('id', v_id, 'count', coalesce(v_count, 1)));

  if v_push then
    insert into public.portal_push_deliveries (notif_id, subscription_id, user_id)
    select v_id, s.id, s.user_id
      from public.portal_push_subscriptions s
     where s.user_id = p_user;
  end if;

  -- В письме и мессенджере — и кто: если имени автора нет ни в заголовке, ни в тексте.
  v_actor := v_event->>'actor_name';
  v_full_body := case when v_actor is not null
                           and position(v_actor in v_title || ' ' || coalesce(v_body, '')) = 0
                      then coalesce(v_body || E'\n', '') || v_actor
                      else v_body end;

  -- Одно письмо на непрочитанную пачку: продолжение пачки — без письма.
  if v_email is not null and not v_grouped then
    insert into public.portal_email_deliveries (notif_id, user_id, email, kind, title, body, url)
    values (v_id, p_user, v_email, p_kind, v_title, v_full_body, v_url);
  end if;

  -- В мессенджер — каждое событие (как пуш); в тишину — без звука.
  if v_messenger then
    insert into public.messenger_deliveries (notif_id, account_id, user_id, kind, title, body, url, silent)
    select v_id, a.id, p_user, p_kind, v_title, v_full_body, v_url, public.notif_quiet_now(p_user)
      from public.messenger_accounts a
      join public.messenger_bots b on b.messenger = a.messenger
     where a.user_id = p_user and a.blocked_at is null and b.enabled and b.token_cipher is not null;
  end if;
  return v_id;
end;
$$;

create or replace function public.portal_settings_save(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_prefs jsonb;
begin
  if v_uid is null or not public.is_portal_user(v_uid) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p ? 'timezone' and not public.portal_tz_valid(p->>'timezone') then
    raise exception 'bad_timezone' using errcode = '22023';
  end if;
  if p ? 'prefs' then
    if jsonb_typeof(p->'prefs') <> 'object' then
      raise exception 'bad_prefs' using errcode = '22023';
    end if;
    select coalesce(jsonb_object_agg(k, o), '{}'::jsonb)
      into v_prefs
      from (
        select k,
               jsonb_strip_nulls(jsonb_build_object(
                 'push', case when jsonb_typeof(v->'push') = 'boolean' then v->'push' end,
                 'email', case when jsonb_typeof(v->'email') = 'boolean' then v->'email' end,
                 'messenger', case when jsonb_typeof(v->'messenger') = 'boolean' then v->'messenger' end
               )) as o
          from jsonb_each(p->'prefs') as e(k, v)
         where char_length(k) <= 60
           and jsonb_typeof(v) = 'object'
      ) x
     where o <> '{}'::jsonb;
  end if;

  insert into public.portal_user_settings (user_id) values (v_uid)
  on conflict (user_id) do nothing;

  update public.portal_user_settings s
     set timezone = case when p ? 'timezone' then p->>'timezone' else s.timezone end,
         workday_end = case when p ? 'workday_end' then (p->>'workday_end')::time else s.workday_end end,
         prefs = case when p ? 'prefs' then v_prefs else s.prefs end,
         dnd_until = case when p ? 'dnd_until' then nullif(p->>'dnd_until', '')::timestamptz else s.dnd_until end,
         quiet_enabled = case when p ? 'quiet_enabled' then (p->>'quiet_enabled')::boolean else s.quiet_enabled end,
         quiet_from = case when p ? 'quiet_from' then (p->>'quiet_from')::time else s.quiet_from end,
         quiet_to = case when p ? 'quiet_to' then (p->>'quiet_to')::time else s.quiet_to end,
         quiet_weekends = case when p ? 'quiet_weekends' then (p->>'quiet_weekends')::boolean else s.quiet_weekends end,
         updated_at = now()
   where s.user_id = v_uid;

  return public.portal_settings_get();
end;
$$;

-- ---------------------------------------------------------------- браузеру

-- Боты, которые можно подключить, и свои подключённые аккаунты.
create or replace function public.messenger_status()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := public.chat_require_portal();
begin
  return jsonb_build_object(
    'bots', coalesce((
      select jsonb_agg(jsonb_build_object('messenger', b.messenger, 'username', b.bot_username,
                                          'name', b.bot_name) order by b.messenger desc)
        from public.messenger_bots b
       where b.enabled and b.token_cipher is not null and b.bot_username is not null), '[]'::jsonb),
    'accounts', coalesce((
      select jsonb_agg(jsonb_build_object('messenger', a.messenger, 'username', a.username,
                                          'display_name', a.display_name, 'linked_at', a.linked_at,
                                          'blocked', a.blocked_at is not null) order by a.messenger desc)
        from public.messenger_accounts a
        join public.messenger_bots b on b.messenger = a.messenger and b.enabled
       where a.user_id = v_uid), '[]'::jsonb));
end;
$$;
revoke all on function public.messenger_status() from public, anon;
grant execute on function public.messenger_status() to authenticated;

-- Одноразовая ссылка входа в бота (30 минут): t.me/<бот>?start=<token>.
create or replace function public.messenger_link_start(p_messenger text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := public.chat_require_portal();
  b public.messenger_bots;
  v_token text := 'l' || replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
begin
  select * into b from public.messenger_bots where messenger = p_messenger;
  if not found or not b.enabled or b.bot_username is null then
    raise exception 'messenger_off' using errcode = '22023';
  end if;
  delete from public.messenger_link_tokens
   where (user_id = v_uid and messenger = p_messenger) or expires_at < now();
  insert into public.messenger_link_tokens (token_hash, user_id, messenger, expires_at)
  values (encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), v_uid, p_messenger,
          now() + interval '30 minutes');
  return jsonb_build_object('token', v_token, 'username', b.bot_username);
end;
$$;
revoke all on function public.messenger_link_start(text) from public, anon;
grant execute on function public.messenger_link_start(text) to authenticated;

-- Отключить свой мессенджер.
create or replace function public.messenger_unlink(p_messenger text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := public.chat_require_portal();
begin
  delete from public.messenger_accounts where user_id = v_uid and messenger = p_messenger;
end;
$$;
revoke all on function public.messenger_unlink(text) from public, anon;
grant execute on function public.messenger_unlink(text) to authenticated;

-- Проверочное сообщение в свои мессенджеры (раз в минуту). Отдаёт, во сколько.
create or replace function public.messenger_test()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := public.chat_require_portal();
  v_count integer;
begin
  if exists (select 1 from public.messenger_deliveries
              where user_id = v_uid and kind = 'test' and created_at > now() - interval '1 minute') then
    raise exception 'notif_test_rate_limit' using errcode = '54000';
  end if;
  insert into public.messenger_deliveries (account_id, user_id, kind, title, body, url)
  select a.id, v_uid, 'test', 'Проверка уведомлений',
         'Если вы это видите — уведомления портала приходят сюда.', '/notifications/settings'
    from public.messenger_accounts a
    join public.messenger_bots b on b.messenger = a.messenger
   where a.user_id = v_uid and b.enabled and b.token_cipher is not null;
  get diagnostics v_count = row_count;
  if v_count = 0 then
    raise exception 'messenger_not_linked' using errcode = '22023';
  end if;
  return v_count;
end;
$$;
revoke all on function public.messenger_test() from public, anon;
grant execute on function public.messenger_test() to authenticated;

-- Администратору портала: боты (без секретов), подключения, очередь.
create or replace function public.messenger_admin_overview()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not coalesce(public.access_has_right(auth.uid(), 'portal.admin'), false) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'bots', (select jsonb_agg(jsonb_build_object(
               'messenger', b.messenger, 'enabled', b.enabled,
               'has_token', b.token_cipher is not null,
               'gateway_url', b.gateway_url, 'has_gateway_secret', b.gateway_secret_cipher is not null,
               'username', b.bot_username, 'name', b.bot_name,
               'last_ok_at', b.last_ok_at, 'last_error', b.last_error, 'last_error_at', b.last_error_at,
               'updated_at', b.updated_at) order by b.messenger desc)
               from public.messenger_bots b),
    'accounts', coalesce((select jsonb_agg(jsonb_build_object(
               'id', a.id, 'messenger', a.messenger, 'user_id', a.user_id,
               'name', public.chat_display_name(a.user_id),
               'username', a.username, 'display_name', a.display_name, 'linked_via', a.linked_via,
               'linked_at', a.linked_at, 'last_seen_at', a.last_seen_at,
               'blocked', a.blocked_at is not null) order by a.linked_at desc)
               from public.messenger_accounts a), '[]'::jsonb),
    'sent_7d', (select count(*) from public.messenger_deliveries
                 where status = 'sent' and created_at > now() - interval '7 days'),
    'pending', (select count(*) from public.messenger_deliveries where status = 'pending'),
    'failed_7d', (select count(*) from public.messenger_deliveries
                   where status = 'failed' and created_at > now() - interval '7 days'));
end;
$$;
revoke all on function public.messenger_admin_overview() from public, anon;
grant execute on function public.messenger_admin_overview() to authenticated;

create or replace function public.messenger_admin_unlink(p_account uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not coalesce(public.access_has_right(auth.uid(), 'portal.admin'), false) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  delete from public.messenger_accounts where id = p_account;
end;
$$;
revoke all on function public.messenger_admin_unlink(uuid) from public, anon;
grant execute on function public.messenger_admin_unlink(uuid) to authenticated;

-- ---------------------------------------------------------------- серверу

-- Привязать аккаунт мессенджера к человеку портала (прежняя привязка того же
-- аккаунта или того же человека в этом мессенджере — заменяется).
create or replace function public.messenger_link_account(
  p_messenger text, p_user uuid, p_ext_user text, p_ext_chat text,
  p_username text, p_name text, p_via text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  if not public.is_portal_user(p_user) then
    raise exception 'messenger_no_access' using errcode = '42501';
  end if;
  delete from public.messenger_accounts
   where messenger = p_messenger and (external_user_id = p_ext_user or user_id = p_user);
  delete from public.messenger_dialogs where messenger = p_messenger and external_user_id = p_ext_user;
  insert into public.messenger_accounts (messenger, external_user_id, external_chat_id, user_id,
                                         username, display_name, linked_via, last_seen_at)
  values (p_messenger, p_ext_user, p_ext_chat, p_user, left(nullif(p_username, ''), 100),
          left(nullif(p_name, ''), 200), p_via, now())
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.messenger_link_account(text, uuid, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.messenger_link_account(text, uuid, text, text, text, text, text) to service_role;

-- Ссылка из настроек портала: погасить токен и привязать.
create or replace function public.messenger_link_consume(
  p_messenger text, p_token text, p_ext_user text, p_ext_chat text, p_username text, p_name text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  t public.messenger_link_tokens;
begin
  delete from public.messenger_link_tokens
   where token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex')
     and messenger = p_messenger
  returning * into t;
  if not found or t.expires_at < now() then
    return null;
  end if;
  perform public.messenger_link_account(p_messenger, t.user_id, p_ext_user, p_ext_chat,
                                        p_username, p_name, 'link');
  return t.user_id;
end;
$$;
revoke all on function public.messenger_link_consume(text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.messenger_link_consume(text, text, text, text, text, text) to service_role;

-- Очередь отправки: забрать (аренда 3 минуты) и итог.
create or replace function public.messenger_claim(p_limit integer default 50)
returns table (id bigint, messenger text, chat text, kind text, title text, body text, url text,
               silent boolean, attempts integer)
language plpgsql
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  r record;
begin
  for r in
    select d.id as did
      from public.messenger_deliveries d
     where d.status = 'pending' and d.next_at <= now()
       and (d.lease_until is null or d.lease_until < now())
     order by d.next_at, d.id
     limit greatest(1, least(coalesce(p_limit, 50), 200))
     for update of d skip locked
  loop
    update public.messenger_deliveries d
       set lease_until = now() + interval '3 minutes', attempts = d.attempts + 1
     where d.id = r.did;
    return query
      select d.id, a.messenger, a.external_chat_id, d.kind, d.title, d.body, d.url, d.silent, d.attempts
        from public.messenger_deliveries d
        join public.messenger_accounts a on a.id = d.account_id
       where d.id = r.did;
  end loop;
end;
$$;
revoke all on function public.messenger_claim(integer) from public, anon, authenticated;
grant execute on function public.messenger_claim(integer) to service_role;

-- p_blocked — человек остановил бота: аккаунт помечается, больше не шлём.
create or replace function public.messenger_finish(
  p_id bigint, p_ok boolean, p_error text default null, p_blocked boolean default false,
  p_retry_after integer default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_account uuid;
begin
  update public.messenger_deliveries d
     set status = case when p_ok then 'sent'
                       when coalesce(p_blocked, false) or d.attempts >= 5 then 'failed'
                       else 'pending' end,
         sent_at = case when p_ok then now() end,
         error = case when p_ok then null else left(p_error, 500) end,
         lease_until = null,
         next_at = now() + make_interval(secs => coalesce(p_retry_after, 30 * d.attempts))
   where d.id = p_id
  returning d.account_id into v_account;
  if coalesce(p_blocked, false) and v_account is not null then
    update public.messenger_accounts set blocked_at = now() where id = v_account;
  end if;
end;
$$;
revoke all on function public.messenger_finish(bigint, boolean, text, boolean, integer) from public, anon, authenticated;
grant execute on function public.messenger_finish(bigint, boolean, text, boolean, integer) to service_role;

-- Входящие события ботов: положить (повтор — нет), забрать, итог.
create or replace function public.messenger_inbox_add(p_messenger text, p_key text, p_payload jsonb)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.messenger_inbox (messenger, update_key, payload)
  values (p_messenger, left(p_key, 200), p_payload)
  on conflict (messenger, update_key) do nothing;
  return found;
end;
$$;
revoke all on function public.messenger_inbox_add(text, text, jsonb) from public, anon, authenticated;
grant execute on function public.messenger_inbox_add(text, text, jsonb) to service_role;

create or replace function public.messenger_inbox_claim(p_limit integer default 20)
returns setof public.messenger_inbox
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.messenger_inbox;
begin
  for r in
    select * from public.messenger_inbox
     where status = 'pending' and next_at <= now() and (lease_until is null or lease_until < now())
     order by id
     limit greatest(1, least(coalesce(p_limit, 20), 100))
     for update skip locked
  loop
    update public.messenger_inbox
       set lease_until = now() + interval '3 minutes', attempts = attempts + 1
     where id = r.id
    returning * into r;
    return next r;
  end loop;
end;
$$;
revoke all on function public.messenger_inbox_claim(integer) from public, anon, authenticated;
grant execute on function public.messenger_inbox_claim(integer) to service_role;

create or replace function public.messenger_inbox_finish(p_id bigint, p_ok boolean, p_error text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.messenger_inbox
     set status = case when p_ok then 'done' when attempts >= 3 then 'failed' else 'pending' end,
         error = case when p_ok then null else left(p_error, 500) end,
         lease_until = null,
         next_at = now() + interval '30 seconds' * attempts
   where id = p_id;
end;
$$;
revoke all on function public.messenger_inbox_finish(bigint, boolean, text) from public, anon, authenticated;
grant execute on function public.messenger_inbox_finish(bigint, boolean, text) to service_role;

-- Аренда опроса бота (Telegram — getUpdates): один сервер за раз.
create or replace function public.messenger_poll_lease(p_messenger text, p_owner text)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  v_offset bigint;
begin
  update public.messenger_bots
     set lease_owner = p_owner, lease_until = now() + interval '90 seconds'
   where messenger = p_messenger and enabled and token_cipher is not null
     and (lease_until is null or lease_until < now() or lease_owner = p_owner)
  returning coalesce(poll_offset, 0) into v_offset;
  return v_offset;
end;
$$;
revoke all on function public.messenger_poll_lease(text, text) from public, anon, authenticated;
grant execute on function public.messenger_poll_lease(text, text) to service_role;

-- Уборка: раз в час (сервер портала).
create or replace function public.messenger_housekeeping()
returns void
language sql
security definer
set search_path = public
as $$
  update public.messenger_deliveries
     set status = 'failed', error = coalesce(error, 'Не отправлено за сутки'), lease_until = null
   where status = 'pending' and created_at < now() - interval '1 day';
  delete from public.messenger_deliveries
   where (status = 'sent' and created_at < now() - interval '7 days')
      or created_at < now() - interval '30 days';
  delete from public.messenger_inbox
   where (status = 'done' and created_at < now() - interval '7 days')
      or created_at < now() - interval '30 days';
  delete from public.messenger_dialogs where expires_at < now();
  delete from public.messenger_link_tokens where expires_at < now();
$$;
revoke all on function public.messenger_housekeeping() from public, anon, authenticated;
grant execute on function public.messenger_housekeeping() to service_role;

comment on function public.messenger_status() is
  'Боты Telegram и MAX для уведомлений, которые можно подключить, и свои подключения (любому человеку портала).';
comment on function public.messenger_test() is
  'Проверочное уведомление в свои подключённые мессенджеры (раз в минуту).';

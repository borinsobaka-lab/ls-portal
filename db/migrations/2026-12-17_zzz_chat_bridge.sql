-- Чаты ↔ Telegram и MAX (решение владельца 2026-12-17).
--
-- Не все собственники клубов будут переписываться на портале: часть
-- останется в мессенджерах. У портала по одному боту на мессенджер
-- (`chat_bridge_bots`, настраивает суперадминистратор в «Управление» →
-- «Портал» → «Мессенджеры»; токен — шифртекстом сервера портала, ключ
-- ANALYTICS_SECRETS_KEY). Человек портала входит в бота
-- (`chat_bridge_accounts`: аккаунт мессенджера ↔ человек портала, по одному
-- на мессенджер) — ссылкой из своих настроек портала, почтой и кодом из
-- письма или логином и паролем Platrum (`chat_bridge_dialogs` — шаги входа,
-- `chat_bridge_link_tokens` — одноразовые ссылки, 30 минут).
--
-- В группе портала владелец или админ включает бота
-- (`chat_chats.settings.bridge`, RPC `chat_bridge_set`; темы группы — вместе
-- с ней). Тогда каждое новое сообщение группы уходит участникам, вошедшим в
-- бота, личным сообщением бота с подписью «кто · где» (очередь
-- `chat_bridge_outbox`, ставит триггер `chat_messages_bridge_aiu`; правка и
-- удаление — туда же), а ответ человека боту становится сообщением группы от
-- его имени с отметкой `chat_messages.via` («через Telegram» / «через MAX»).
-- Связь сообщений портала и мессенджера — `chat_bridge_message_map` (ответ
-- свайпом попадает в нужный чат и цитирует нужное сообщение). Входящие
-- события ботов — очередь `chat_bridge_inbox` (повтор не задваивает).
--
-- Все таблицы закрыты браузеру. Браузеру — `chat_bridge_status`,
-- `chat_bridge_link_start`, `chat_bridge_unlink`, `chat_bridge_set`,
-- `chat_bridge_members`, администратору — `chat_bridge_admin_overview`,
-- `chat_bridge_admin_unlink`; остальное — серверу портала (service_role).
-- Отправляет сообщение от имени человека та же `chat_send` (проверки,
-- упоминания, уведомления — как у кнопки), как отложенные сообщения.

-- ---------------------------------------------------------------- таблицы

create table if not exists public.chat_bridge_bots (
  messenger text primary key check (messenger in ('telegram', 'max')),
  enabled boolean not null default false,
  token_cipher text,
  gateway_url text check (gateway_url is null or gateway_url ~ '^https://[^\s]+$'),
  gateway_secret_cipher text,
  webhook_secret_hash text,
  bot_id text,
  bot_username text,
  bot_name text,
  poll_offset bigint,
  lease_owner text,
  lease_until timestamptz,
  last_ok_at timestamptz,
  last_error text,
  last_error_at timestamptz,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);
insert into public.chat_bridge_bots (messenger) values ('telegram'), ('max')
on conflict (messenger) do nothing;

create table if not exists public.chat_bridge_accounts (
  id uuid primary key default gen_random_uuid(),
  messenger text not null check (messenger in ('telegram', 'max')),
  external_user_id text not null check (char_length(external_user_id) between 1 and 64),
  external_chat_id text not null check (char_length(external_chat_id) between 1 and 64),
  user_id uuid not null references auth.users(id) on delete cascade,
  username text check (username is null or char_length(username) <= 100),
  display_name text check (display_name is null or char_length(display_name) <= 200),
  linked_via text not null check (linked_via in ('link', 'email', 'login')),
  current_chat_id uuid references public.chat_chats(id) on delete set null,
  pending jsonb,
  blocked_at timestamptz,
  linked_at timestamptz not null default now(),
  last_seen_at timestamptz,
  unique (messenger, external_user_id),
  unique (messenger, user_id)
);
create index if not exists chat_bridge_accounts_user_idx on public.chat_bridge_accounts (user_id);

create table if not exists public.chat_bridge_dialogs (
  messenger text not null check (messenger in ('telegram', 'max')),
  external_user_id text not null,
  external_chat_id text not null,
  step text not null check (step in ('email', 'code', 'login', 'password')),
  email text,
  user_id uuid references auth.users(id) on delete cascade,
  code_hash text,
  code_sent_at timestamptz,
  codes_sent integer not null default 0,
  login text,
  attempts integer not null default 0,
  expires_at timestamptz not null default now() + interval '30 minutes',
  updated_at timestamptz not null default now(),
  primary key (messenger, external_user_id)
);

create table if not exists public.chat_bridge_link_tokens (
  token_hash text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  messenger text not null check (messenger in ('telegram', 'max')),
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists chat_bridge_link_tokens_user_idx on public.chat_bridge_link_tokens (user_id);

create table if not exists public.chat_bridge_inbox (
  id bigint generated always as identity primary key,
  messenger text not null check (messenger in ('telegram', 'max')),
  update_key text not null check (char_length(update_key) between 1 and 200),
  payload jsonb not null,
  status text not null default 'pending' check (status in ('pending', 'done', 'failed')),
  attempts integer not null default 0,
  next_at timestamptz not null default now(),
  lease_until timestamptz,
  error text,
  created_at timestamptz not null default now(),
  unique (messenger, update_key)
);
create index if not exists chat_bridge_inbox_due_idx
  on public.chat_bridge_inbox (next_at, id) where status = 'pending';

alter table public.chat_messages add column if not exists via text;
alter table public.chat_messages drop constraint if exists chat_messages_via_check;
alter table public.chat_messages add constraint chat_messages_via_check
  check (via is null or via in ('telegram', 'max'));

create table if not exists public.chat_bridge_outbox (
  id bigint generated always as identity primary key,
  account_id uuid not null references public.chat_bridge_accounts(id) on delete cascade,
  message_id uuid references public.chat_messages(id) on delete cascade,
  action text not null check (action in ('send', 'edit', 'delete', 'notice')),
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'pending' check (status in ('pending', 'done', 'failed')),
  attempts integer not null default 0,
  next_at timestamptz not null default now(),
  lease_until timestamptz,
  error text,
  created_at timestamptz not null default now(),
  done_at timestamptz
);
create index if not exists chat_bridge_outbox_due_idx
  on public.chat_bridge_outbox (next_at, id) where status = 'pending';
create index if not exists chat_bridge_outbox_message_idx on public.chat_bridge_outbox (message_id);
create index if not exists chat_bridge_outbox_account_idx on public.chat_bridge_outbox (account_id);

create table if not exists public.chat_bridge_message_map (
  id bigint generated always as identity primary key,
  account_id uuid not null references public.chat_bridge_accounts(id) on delete cascade,
  external_message_id text not null check (char_length(external_message_id) between 1 and 200),
  message_id uuid not null references public.chat_messages(id) on delete cascade,
  direction text not null check (direction in ('in', 'out')),
  part integer not null default 0,
  ext_kind text not null default 'text' check (ext_kind in ('text', 'caption', 'media')),
  created_at timestamptz not null default now(),
  unique (account_id, external_message_id)
);
create index if not exists chat_bridge_message_map_message_idx
  on public.chat_bridge_message_map (message_id);

alter table public.chat_bridge_bots enable row level security;
alter table public.chat_bridge_accounts enable row level security;
alter table public.chat_bridge_dialogs enable row level security;
alter table public.chat_bridge_link_tokens enable row level security;
alter table public.chat_bridge_inbox enable row level security;
alter table public.chat_bridge_outbox enable row level security;
alter table public.chat_bridge_message_map enable row level security;
revoke all on public.chat_bridge_bots, public.chat_bridge_accounts, public.chat_bridge_dialogs,
  public.chat_bridge_link_tokens, public.chat_bridge_inbox, public.chat_bridge_outbox,
  public.chat_bridge_message_map from anon, authenticated;
grant all on public.chat_bridge_bots, public.chat_bridge_accounts, public.chat_bridge_dialogs,
  public.chat_bridge_link_tokens, public.chat_bridge_inbox, public.chat_bridge_outbox,
  public.chat_bridge_message_map to service_role;

-- ---------------------------------------------------------------- хелперы

-- Включён ли бот в чате: группа с settings.bridge или тема такой группы.
create or replace function public.chat_bridge_chat_on(p_chat uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((
    select case when c.kind = 'topic' then coalesce((p.settings->>'bridge')::boolean, false)
                else c.kind = 'group' and coalesce((c.settings->>'bridge')::boolean, false) end
      from public.chat_chats c
      left join public.chat_chats p on p.id = c.parent_id
     where c.id = p_chat), false)
$$;
revoke all on function public.chat_bridge_chat_on(uuid) from public, anon, authenticated;

-- Название чата для подписи в мессенджере: «Группа › Тема».
create or replace function public.chat_bridge_chat_title(p_chat uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case when c.kind = 'topic' then coalesce(p.title, 'Группа') || ' › ' || coalesce(c.title, 'Тема')
              else coalesce(c.title, 'Чат') end
    from public.chat_chats c
    left join public.chat_chats p on p.id = c.parent_id
   where c.id = p_chat
$$;
revoke all on function public.chat_bridge_chat_title(uuid) from public, anon, authenticated;

-- Документ редактора из обычного текста: строка — абзац.
create or replace function public.chat_bridge_text_doc(p_text text)
returns jsonb
language sql
immutable
as $$
  select jsonb_build_object('type', 'doc', 'content', coalesce((
    select jsonb_agg(case when l = '' then jsonb_build_object('type', 'paragraph')
                          else jsonb_build_object('type', 'paragraph', 'content',
                                 jsonb_build_array(jsonb_build_object('type', 'text', 'text', l))) end
                     order by n)
      from regexp_split_to_table(coalesce(p_text, ''), E'\n') with ordinality as t(l, n)), '[]'::jsonb))
$$;
revoke all on function public.chat_bridge_text_doc(text) from public, anon, authenticated;

-- Сообщение одной строкой бота человеку (вход, подключение к чату).
create or replace function public.chat_bridge_notice(p_user uuid, p_text text)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.chat_bridge_outbox (account_id, action, payload)
  select a.id, 'notice', jsonb_build_object('text', p_text)
    from public.chat_bridge_accounts a
    join public.chat_bridge_bots b on b.messenger = a.messenger and b.enabled
   where a.user_id = p_user and a.blocked_at is null
$$;
revoke all on function public.chat_bridge_notice(uuid, text) from public, anon, authenticated;

-- ---------------------------------------------------------------- триггеры

-- Отметка «через мессенджер»: ставит только chat_bridge_post (настройка
-- транзакции), браузер её не подделает.
create or replace function public.chat_messages_bridge_bi()
returns trigger
language plpgsql
as $$
declare
  v text := nullif(current_setting('chat.bridge_via', true), '');
begin
  new.via := case when v in ('telegram', 'max') then v end;
  return new;
end;
$$;
drop trigger if exists chat_messages_bridge_bi on public.chat_messages;
create trigger chat_messages_bridge_bi before insert on public.chat_messages
  for each row execute function public.chat_messages_bridge_bi();

-- Новое, изменённое, удалённое сообщение чата с ботом — в очередь отправки
-- участникам, вошедшим в бота (кроме автора; «Уведомления: нет» — тоже нет).
create or replace function public.chat_messages_bridge_aiu()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.kind <> 'text' or not public.chat_bridge_chat_on(new.chat_id) then
    return new;
  end if;
  if tg_op = 'INSERT' then
    insert into public.chat_bridge_outbox (account_id, message_id, action)
    select a.id, new.id, 'send'
      from public.chat_members cm
      join public.chat_bridge_accounts a on a.user_id = cm.user_id
      join public.chat_bridge_bots b on b.messenger = a.messenger and b.enabled
     where cm.chat_id = new.chat_id
       and cm.user_id is distinct from new.author_id
       and cm.notify <> 'none'
       and a.blocked_at is null
       and public.is_portal_user(a.user_id);
  elsif new.deleted_at is not null and old.deleted_at is null then
    insert into public.chat_bridge_outbox (account_id, message_id, action)
    select distinct mm.account_id, new.id, 'delete'
      from public.chat_bridge_message_map mm
     where mm.message_id = new.id and mm.direction = 'out';
  elsif new.deleted_at is null and new.body_text is distinct from old.body_text then
    insert into public.chat_bridge_outbox (account_id, message_id, action)
    select distinct mm.account_id, new.id, 'edit'
      from public.chat_bridge_message_map mm
     where mm.message_id = new.id and mm.direction = 'out';
  end if;
  return new;
end;
$$;
drop trigger if exists chat_messages_bridge_aiu on public.chat_messages;
create trigger chat_messages_bridge_aiu after insert or update of body_text, deleted_at
  on public.chat_messages for each row execute function public.chat_messages_bridge_aiu();

-- Добавили в группу с ботом человека, вошедшего в бота, — бот скажет.
create or replace function public.chat_members_bridge_ai()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.chat_chats;
begin
  select * into c from public.chat_chats where id = new.chat_id;
  if c.kind = 'group' and coalesce((c.settings->>'bridge')::boolean, false) then
    perform public.chat_bridge_notice(new.user_id,
      'Вас добавили в чат «' || coalesce(c.title, 'Группа') || '». Сообщения из него будут приходить сюда.');
  end if;
  return new;
end;
$$;
drop trigger if exists chat_members_bridge_ai on public.chat_members;
create trigger chat_members_bridge_ai after insert on public.chat_members
  for each row execute function public.chat_members_bridge_ai();

-- ---------------------------------------------------------------- браузеру

-- Сообщение чата для браузера: + via (откуда пришло).
create or replace function public.chat_message_json(m public.chat_messages, p_viewer uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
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
    'via', m.via,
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
$$;

-- Боты, которые можно подключить, и свои подключённые аккаунты.
create or replace function public.chat_bridge_status()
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
        from public.chat_bridge_bots b
       where b.enabled and b.bot_username is not null), '[]'::jsonb),
    'accounts', coalesce((
      select jsonb_agg(jsonb_build_object('messenger', a.messenger, 'username', a.username,
                                          'display_name', a.display_name, 'linked_at', a.linked_at,
                                          'blocked', a.blocked_at is not null) order by a.messenger desc)
        from public.chat_bridge_accounts a
       where a.user_id = v_uid), '[]'::jsonb));
end;
$$;
revoke all on function public.chat_bridge_status() from public, anon;
grant execute on function public.chat_bridge_status() to authenticated;

-- Одноразовая ссылка входа в бота (30 минут): t.me/<бот>?start=<token>.
create or replace function public.chat_bridge_link_start(p_messenger text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := public.chat_require_portal();
  b public.chat_bridge_bots;
  v_token text := 'l' || replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
begin
  select * into b from public.chat_bridge_bots where messenger = p_messenger;
  if not found or not b.enabled or b.bot_username is null then
    raise exception 'chat_bridge_off' using errcode = '22023';
  end if;
  delete from public.chat_bridge_link_tokens
   where (user_id = v_uid and messenger = p_messenger) or expires_at < now();
  insert into public.chat_bridge_link_tokens (token_hash, user_id, messenger, expires_at)
  values (encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), v_uid, p_messenger,
          now() + interval '30 minutes');
  return jsonb_build_object('token', v_token, 'username', b.bot_username);
end;
$$;
revoke all on function public.chat_bridge_link_start(text) from public, anon;
grant execute on function public.chat_bridge_link_start(text) to authenticated;

-- Отключить свой аккаунт мессенджера.
create or replace function public.chat_bridge_unlink(p_messenger text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := public.chat_require_portal();
begin
  delete from public.chat_bridge_accounts where user_id = v_uid and messenger = p_messenger;
end;
$$;
revoke all on function public.chat_bridge_unlink(text) from public, anon;
grant execute on function public.chat_bridge_unlink(text) to authenticated;

-- Включить или выключить бота в группе (владелец и админы; не в теме).
create or replace function public.chat_bridge_set(p_chat uuid, p_on boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := public.chat_require_portal();
  v_role text := public.chat_role(p_chat, v_uid);
  c public.chat_chats;
  v_was boolean;
begin
  select * into c from public.chat_chats where id = p_chat for update;
  if v_role is null then
    raise exception 'chat_forbidden' using errcode = '42501';
  end if;
  if c.kind <> 'group' or v_role = 'member' then
    raise exception 'chat_admin_only' using errcode = '42501';
  end if;
  v_was := coalesce((c.settings->>'bridge')::boolean, false);
  if v_was = coalesce(p_on, false) then
    return;
  end if;
  update public.chat_chats
     set settings = case when p_on then settings || '{"bridge": true}'::jsonb else settings - 'bridge' end,
         updated_at = now()
   where id = p_chat;
  perform public.chat_system_message(p_chat, v_uid,
    jsonb_build_object('type', case when p_on then 'bridge_on' else 'bridge_off' end));
  if p_on then
    perform public.chat_bridge_notice(cm.user_id,
      'Чат «' || coalesce(c.title, 'Группа') || '» подключён: сообщения из него будут приходить сюда, а ваши ответы — уходить в него.')
      from public.chat_members cm
     where cm.chat_id = p_chat and cm.user_id <> v_uid;
  end if;
  perform public.chat_broadcast(p_chat, jsonb_build_object('type', 'chat'));
end;
$$;
revoke all on function public.chat_bridge_set(uuid, boolean) from public, anon;
grant execute on function public.chat_bridge_set(uuid, boolean) to authenticated;

-- Кто из участников чата вошёл в бота (значки в «Информации»).
create or replace function public.chat_bridge_members(p_chat uuid)
returns table (user_id uuid, messenger text)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := public.chat_require_portal();
begin
  if public.chat_role(p_chat, v_uid) is null then
    raise exception 'chat_forbidden' using errcode = '42501';
  end if;
  return query
    select a.user_id, a.messenger
      from public.chat_members cm
      join public.chat_bridge_accounts a on a.user_id = cm.user_id
      join public.chat_bridge_bots b on b.messenger = a.messenger and b.enabled
     where cm.chat_id = p_chat and a.blocked_at is null
     order by a.messenger desc;
end;
$$;
revoke all on function public.chat_bridge_members(uuid) from public, anon;
grant execute on function public.chat_bridge_members(uuid) to authenticated;

-- Администратору портала: боты (без секретов), аккаунты, очередь.
create or replace function public.chat_bridge_admin_overview()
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
               from public.chat_bridge_bots b),
    'accounts', coalesce((select jsonb_agg(jsonb_build_object(
               'id', a.id, 'messenger', a.messenger, 'user_id', a.user_id,
               'name', public.chat_display_name(a.user_id),
               'username', a.username, 'display_name', a.display_name, 'linked_via', a.linked_via,
               'linked_at', a.linked_at, 'last_seen_at', a.last_seen_at,
               'blocked', a.blocked_at is not null) order by a.linked_at desc)
               from public.chat_bridge_accounts a), '[]'::jsonb),
    'chats', (select count(*) from public.chat_chats c
               where c.kind = 'group' and coalesce((c.settings->>'bridge')::boolean, false)),
    'outbox_pending', (select count(*) from public.chat_bridge_outbox where status = 'pending'),
    'outbox_failed', (select count(*) from public.chat_bridge_outbox
                       where status = 'failed' and created_at > now() - interval '7 days'),
    'inbox_failed', (select count(*) from public.chat_bridge_inbox
                      where status = 'failed' and created_at > now() - interval '7 days'));
end;
$$;
revoke all on function public.chat_bridge_admin_overview() from public, anon;
grant execute on function public.chat_bridge_admin_overview() to authenticated;

create or replace function public.chat_bridge_admin_unlink(p_account uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not coalesce(public.access_has_right(auth.uid(), 'portal.admin'), false) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  delete from public.chat_bridge_accounts where id = p_account;
end;
$$;
revoke all on function public.chat_bridge_admin_unlink(uuid) from public, anon;
grant execute on function public.chat_bridge_admin_unlink(uuid) to authenticated;

-- ---------------------------------------------------------------- серверу

-- Привязать аккаунт мессенджера к человеку портала (прежняя привязка того же
-- аккаунта или того же человека в этом мессенджере — заменяется).
create or replace function public.chat_bridge_link_account(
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
    raise exception 'chat_bridge_no_access' using errcode = '42501';
  end if;
  delete from public.chat_bridge_accounts
   where messenger = p_messenger and (external_user_id = p_ext_user or user_id = p_user);
  delete from public.chat_bridge_dialogs where messenger = p_messenger and external_user_id = p_ext_user;
  insert into public.chat_bridge_accounts (messenger, external_user_id, external_chat_id, user_id,
                                           username, display_name, linked_via, last_seen_at)
  values (p_messenger, p_ext_user, p_ext_chat, p_user, left(nullif(p_username, ''), 100),
          left(nullif(p_name, ''), 200), p_via, now())
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.chat_bridge_link_account(text, uuid, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.chat_bridge_link_account(text, uuid, text, text, text, text, text) to service_role;

-- Ссылка из настроек портала: погасить токен и привязать.
create or replace function public.chat_bridge_link_consume(
  p_messenger text, p_token text, p_ext_user text, p_ext_chat text, p_username text, p_name text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  t public.chat_bridge_link_tokens;
begin
  delete from public.chat_bridge_link_tokens
   where token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex')
     and messenger = p_messenger
  returning * into t;
  if not found or t.expires_at < now() then
    return null;
  end if;
  perform public.chat_bridge_link_account(p_messenger, t.user_id, p_ext_user, p_ext_chat,
                                          p_username, p_name, 'link');
  return t.user_id;
end;
$$;
revoke all on function public.chat_bridge_link_consume(text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.chat_bridge_link_consume(text, text, text, text, text, text) to service_role;

-- Чаты с ботом, где человек участник (выбор чата в боте).
create or replace function public.chat_bridge_chats(p_account uuid)
returns table (chat_id uuid, title text, last_message_at timestamptz, is_current boolean)
language sql
stable
security definer
set search_path = public
as $$
  select c.id, public.chat_bridge_chat_title(c.id), c.last_message_at, c.id = a.current_chat_id
    from public.chat_bridge_accounts a
    join public.chat_members cm on cm.user_id = a.user_id
    join public.chat_chats c on c.id = cm.chat_id
   where a.id = p_account
     and c.kind in ('group', 'topic')
     and public.chat_bridge_chat_on(c.id)
     and not coalesce((c.settings->>'closed')::boolean, false)
   order by c.last_message_at desc nulls last, c.created_at desc
   limit 30
$$;
revoke all on function public.chat_bridge_chats(uuid) from public, anon, authenticated;
grant execute on function public.chat_bridge_chats(uuid) to service_role;

-- Чат сообщения мессенджера (ответ свайпом): по связи сообщений.
create or replace function public.chat_bridge_reply_chat(p_account uuid, p_ext_message text)
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select m.chat_id
    from public.chat_bridge_message_map mm
    join public.chat_messages m on m.id = mm.message_id
   where mm.account_id = p_account and mm.external_message_id = p_ext_message
   limit 1
$$;
revoke all on function public.chat_bridge_reply_chat(uuid, text) from public, anon, authenticated;
grant execute on function public.chat_bridge_reply_chat(uuid, text) to service_role;

-- Сообщение из мессенджера — в чат от имени человека (та же chat_send).
-- Повтор того же сообщения мессенджера не задваивает (client_id).
create or replace function public.chat_bridge_post(
  p_account uuid, p_chat uuid, p_text text, p_attachments jsonb,
  p_reply_ext text, p_ext_message text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  a public.chat_bridge_accounts;
  v_prev text := current_setting('request.jwt.claim.sub', true);
  v_reply bigint;
  v_msg jsonb;
  v_text text := btrim(coalesce(p_text, ''));
begin
  select * into a from public.chat_bridge_accounts where id = p_account;
  if not found or not public.is_portal_user(a.user_id) then
    raise exception 'chat_bridge_no_access' using errcode = '42501';
  end if;
  if not public.chat_bridge_chat_on(p_chat) or public.chat_role(p_chat, a.user_id) is null then
    raise exception 'chat_forbidden' using errcode = '42501';
  end if;
  if p_reply_ext is not null then
    select m.seq into v_reply
      from public.chat_bridge_message_map mm
      join public.chat_messages m on m.id = mm.message_id
     where mm.account_id = a.id and mm.external_message_id = p_reply_ext and m.chat_id = p_chat
     limit 1;
  end if;
  perform set_config('request.jwt.claim.sub', a.user_id::text, true);
  perform set_config('chat.bridge_via', a.messenger, true);
  begin
    v_msg := public.chat_send(p_chat, public.chat_bridge_text_doc(v_text), v_text, v_reply,
                              coalesce(p_attachments, '[]'::jsonb),
                              md5(a.messenger || ':' || a.external_chat_id || ':' || p_ext_message)::uuid);
  exception when others then
    perform set_config('request.jwt.claim.sub', coalesce(v_prev, ''), true);
    perform set_config('chat.bridge_via', '', true);
    raise;
  end;
  perform set_config('request.jwt.claim.sub', coalesce(v_prev, ''), true);
  perform set_config('chat.bridge_via', '', true);
  insert into public.chat_bridge_message_map (account_id, external_message_id, message_id, direction)
  values (a.id, p_ext_message, (v_msg->>'id')::uuid, 'in')
  on conflict (account_id, external_message_id) do nothing;
  update public.chat_bridge_accounts
     set current_chat_id = p_chat, last_seen_at = now(), pending = null, blocked_at = null
   where id = a.id;
  return v_msg;
end;
$$;
revoke all on function public.chat_bridge_post(uuid, uuid, text, jsonb, text, text) from public, anon, authenticated;
grant execute on function public.chat_bridge_post(uuid, uuid, text, jsonb, text, text) to service_role;

-- Человек изменил сообщение в мессенджере — меняется и в чате.
create or replace function public.chat_bridge_edit_in(p_account uuid, p_ext_message text, p_text text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  a public.chat_bridge_accounts;
  v_id uuid;
  v_prev text := current_setting('request.jwt.claim.sub', true);
  v_text text := btrim(coalesce(p_text, ''));
begin
  select * into a from public.chat_bridge_accounts where id = p_account;
  select mm.message_id into v_id
    from public.chat_bridge_message_map mm
   where mm.account_id = p_account and mm.external_message_id = p_ext_message and mm.direction = 'in';
  if a.id is null or v_id is null then
    return false;
  end if;
  perform set_config('request.jwt.claim.sub', a.user_id::text, true);
  begin
    perform public.chat_edit(v_id, public.chat_bridge_text_doc(v_text), v_text);
  exception when others then
    perform set_config('request.jwt.claim.sub', coalesce(v_prev, ''), true);
    return false;
  end;
  perform set_config('request.jwt.claim.sub', coalesce(v_prev, ''), true);
  return true;
end;
$$;
revoke all on function public.chat_bridge_edit_in(uuid, text, text) from public, anon, authenticated;
grant execute on function public.chat_bridge_edit_in(uuid, text, text) to service_role;

-- Человек удалил своё сообщение в мессенджере (MAX сообщает) — удаляется и в чате.
create or replace function public.chat_bridge_delete_in(p_account uuid, p_ext_message text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  a public.chat_bridge_accounts;
  v_id uuid;
  v_prev text := current_setting('request.jwt.claim.sub', true);
begin
  select * into a from public.chat_bridge_accounts where id = p_account;
  select mm.message_id into v_id
    from public.chat_bridge_message_map mm
   where mm.account_id = p_account and mm.external_message_id = p_ext_message and mm.direction = 'in';
  if a.id is null or v_id is null then
    return false;
  end if;
  perform set_config('request.jwt.claim.sub', a.user_id::text, true);
  begin
    perform public.chat_delete_message(v_id);
  exception when others then
    perform set_config('request.jwt.claim.sub', coalesce(v_prev, ''), true);
    return false;
  end;
  perform set_config('request.jwt.claim.sub', coalesce(v_prev, ''), true);
  return true;
end;
$$;
revoke all on function public.chat_bridge_delete_in(uuid, text) from public, anon, authenticated;
grant execute on function public.chat_bridge_delete_in(uuid, text) to service_role;

-- Голос в опросе кнопкой бота: вариант p_index (с 1) опроса из отправки
-- p_outbox этому аккаунту. Один ответ — выбор заменяет, повтор снимает;
-- несколько — вариант включается и выключается.
create or replace function public.chat_bridge_vote(p_account uuid, p_outbox bigint, p_index integer)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  a public.chat_bridge_accounts;
  o public.chat_bridge_outbox;
  p public.chat_polls;
  v_opt text;
  v_text text;
  v_mine text[];
  v_prev text := current_setting('request.jwt.claim.sub', true);
  v_on boolean;
begin
  select * into a from public.chat_bridge_accounts where id = p_account;
  select * into o from public.chat_bridge_outbox where id = p_outbox and account_id = p_account;
  if a.id is null or o.id is null or o.message_id is null then
    raise exception 'chat_forbidden' using errcode = '42501';
  end if;
  select * into p from public.chat_polls where message_id = o.message_id;
  if not found then
    raise exception 'chat_poll_invalid' using errcode = '22023';
  end if;
  select e->>'id', e->>'text' into v_opt, v_text
    from jsonb_array_elements(p.options) with ordinality as x(e, n)
   where n = p_index;
  if v_opt is null then
    raise exception 'chat_poll_invalid' using errcode = '22023';
  end if;
  select coalesce(array_agg(option_id), '{}') into v_mine
    from public.chat_poll_votes where message_id = o.message_id and user_id = a.user_id;
  v_on := not (v_opt = any (v_mine));
  if p.multiple then
    v_mine := case when v_on then v_mine || v_opt else array_remove(v_mine, v_opt) end;
  else
    v_mine := case when v_on then array[v_opt] else '{}'::text[] end;
  end if;
  perform set_config('request.jwt.claim.sub', a.user_id::text, true);
  begin
    perform public.chat_poll_vote(o.message_id, v_mine);
  exception when others then
    perform set_config('request.jwt.claim.sub', coalesce(v_prev, ''), true);
    raise;
  end;
  perform set_config('request.jwt.claim.sub', coalesce(v_prev, ''), true);
  return jsonb_build_object('option', v_text, 'on', v_on);
end;
$$;
revoke all on function public.chat_bridge_vote(uuid, bigint, integer) from public, anon, authenticated;
grant execute on function public.chat_bridge_vote(uuid, bigint, integer) to service_role;

-- Что отправить: сообщение с подписью, ответом, опросом и прежними
-- сообщениями мессенджера (для правки и удаления).
create or replace function public.chat_bridge_outbox_json(o public.chat_bridge_outbox)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'id', o.id,
    'action', o.action,
    'payload', o.payload,
    'attempts', o.attempts,
    'account', jsonb_build_object('id', a.id, 'messenger', a.messenger,
                                  'chat', a.external_chat_id, 'user_id', a.user_id),
    'message', (select jsonb_build_object(
        'id', m.id, 'chat_id', m.chat_id, 'seq', m.seq,
        'chat_title', public.chat_bridge_chat_title(m.chat_id),
        'author', public.chat_display_name(m.author_id),
        'text', m.body_text,
        'attachments', m.attachments,
        'deleted', m.deleted_at is not null,
        'forward', m.forward is not null,
        'reply', case when m.reply_to_seq is null then null else (
          select jsonb_build_object(
            'author', public.chat_display_name(r.author_id),
            'text', case when r.deleted_at is null
                         then public.chat_preview_text(r.body_text, r.attachments) else '' end,
            'ext_id', (select mm.external_message_id from public.chat_bridge_message_map mm
                        where mm.message_id = r.id and mm.account_id = a.id
                        order by mm.part limit 1))
            from public.chat_messages r
           where r.chat_id = m.chat_id and r.seq = m.reply_to_seq) end,
        'poll', (select jsonb_build_object(
            'question', p.question, 'multiple', p.multiple, 'closed', p.closed_at is not null,
            'options', (select jsonb_agg(jsonb_build_object(
                          'text', e->>'text',
                          'count', (select count(*) from public.chat_poll_votes v
                                     where v.message_id = m.id and v.option_id = e->>'id')) order by n)
                          from jsonb_array_elements(p.options) with ordinality as x(e, n)))
            from public.chat_polls p where p.message_id = m.id))
        from public.chat_messages m where m.id = o.message_id),
    'refs', coalesce((select jsonb_agg(jsonb_build_object('ext_id', mm.external_message_id,
                                                          'part', mm.part, 'kind', mm.ext_kind)
                                       order by mm.part)
                        from public.chat_bridge_message_map mm
                       where mm.message_id = o.message_id and mm.account_id = a.id
                         and mm.direction = 'out'), '[]'::jsonb))
    from public.chat_bridge_accounts a
   where a.id = o.account_id
$$;
revoke all on function public.chat_bridge_outbox_json(public.chat_bridge_outbox) from public, anon, authenticated;

-- Забрать отправки, которым пора (аренда 2 минуты, два сервера не возьмут одно).
create or replace function public.chat_bridge_claim(p_limit integer default 20)
returns setof jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  o public.chat_bridge_outbox;
begin
  for o in
    select * from public.chat_bridge_outbox
     where status = 'pending' and next_at <= now() and (lease_until is null or lease_until < now())
     order by id
     limit greatest(1, least(coalesce(p_limit, 20), 100))
     for update skip locked
  loop
    update public.chat_bridge_outbox
       set lease_until = now() + interval '2 minutes', attempts = attempts + 1
     where id = o.id
    returning * into o;
    return next public.chat_bridge_outbox_json(o);
  end loop;
end;
$$;
revoke all on function public.chat_bridge_claim(integer) from public, anon, authenticated;
grant execute on function public.chat_bridge_claim(integer) to service_role;

-- Итог отправки: связь сообщений; ошибка — повтор с паузой (до 6 попыток),
-- `blocked` — человек остановил бота: отправки ему прекращаются до его
-- следующего сообщения боту.
create or replace function public.chat_bridge_finish(
  p_id bigint, p_ok boolean, p_error text default null, p_refs jsonb default '[]'::jsonb,
  p_permanent boolean default false)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  o public.chat_bridge_outbox;
begin
  select * into o from public.chat_bridge_outbox where id = p_id for update;
  if not found then
    return;
  end if;
  if p_ok then
    update public.chat_bridge_outbox
       set status = 'done', done_at = now(), lease_until = null, error = null
     where id = p_id;
    if o.message_id is not null and jsonb_typeof(p_refs) = 'array' then
      insert into public.chat_bridge_message_map (account_id, external_message_id, message_id,
                                                  direction, part, ext_kind)
      select o.account_id, r->>'ext_id', o.message_id, 'out',
             coalesce((r->>'part')::int, 0),
             case when r->>'kind' in ('text', 'caption', 'media') then r->>'kind' else 'text' end
        from jsonb_array_elements(p_refs) r
       where coalesce(r->>'ext_id', '') <> ''
      on conflict (account_id, external_message_id) do nothing;
    end if;
    return;
  end if;
  if p_error = 'blocked' then
    update public.chat_bridge_accounts set blocked_at = now() where id = o.account_id;
  end if;
  update public.chat_bridge_outbox
     set status = case when p_permanent or o.attempts >= 6 then 'failed' else 'pending' end,
         error = left(p_error, 500),
         lease_until = null,
         next_at = now() + least(interval '30 minutes', interval '20 seconds' * power(2, o.attempts))
   where id = p_id;
end;
$$;
revoke all on function public.chat_bridge_finish(bigint, boolean, text, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.chat_bridge_finish(bigint, boolean, text, jsonb, boolean) to service_role;

-- Входящие события ботов: положить (повтор — нет), забрать, итог.
create or replace function public.chat_bridge_inbox_add(p_messenger text, p_key text, p_payload jsonb)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.chat_bridge_inbox (messenger, update_key, payload)
  values (p_messenger, left(p_key, 200), p_payload)
  on conflict (messenger, update_key) do nothing;
  return found;
end;
$$;
revoke all on function public.chat_bridge_inbox_add(text, text, jsonb) from public, anon, authenticated;
grant execute on function public.chat_bridge_inbox_add(text, text, jsonb) to service_role;

create or replace function public.chat_bridge_inbox_claim(p_limit integer default 20)
returns setof public.chat_bridge_inbox
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.chat_bridge_inbox;
begin
  for r in
    select * from public.chat_bridge_inbox
     where status = 'pending' and next_at <= now() and (lease_until is null or lease_until < now())
     order by id
     limit greatest(1, least(coalesce(p_limit, 20), 100))
     for update skip locked
  loop
    update public.chat_bridge_inbox
       set lease_until = now() + interval '3 minutes', attempts = attempts + 1
     where id = r.id
    returning * into r;
    return next r;
  end loop;
end;
$$;
revoke all on function public.chat_bridge_inbox_claim(integer) from public, anon, authenticated;
grant execute on function public.chat_bridge_inbox_claim(integer) to service_role;

create or replace function public.chat_bridge_inbox_finish(p_id bigint, p_ok boolean, p_error text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.chat_bridge_inbox
     set status = case when p_ok then 'done' when attempts >= 3 then 'failed' else 'pending' end,
         error = case when p_ok then null else left(p_error, 500) end,
         lease_until = null,
         next_at = now() + interval '30 seconds' * attempts
   where id = p_id;
end;
$$;
revoke all on function public.chat_bridge_inbox_finish(bigint, boolean, text) from public, anon, authenticated;
grant execute on function public.chat_bridge_inbox_finish(bigint, boolean, text) to service_role;

-- Аренда опроса бота (Telegram — getUpdates): один сервер за раз.
create or replace function public.chat_bridge_poll_lease(p_messenger text, p_owner text)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  v_offset bigint;
begin
  update public.chat_bridge_bots
     set lease_owner = p_owner, lease_until = now() + interval '90 seconds'
   where messenger = p_messenger and enabled and token_cipher is not null
     and (lease_until is null or lease_until < now() or lease_owner = p_owner)
  returning coalesce(poll_offset, 0) into v_offset;
  return v_offset;
end;
$$;
revoke all on function public.chat_bridge_poll_lease(text, text) from public, anon, authenticated;
grant execute on function public.chat_bridge_poll_lease(text, text) to service_role;

-- Уборка: раз в час (сервер портала).
create or replace function public.chat_bridge_housekeeping()
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.chat_bridge_inbox
   where (status = 'done' and created_at < now() - interval '7 days')
      or created_at < now() - interval '30 days';
  delete from public.chat_bridge_outbox
   where (status = 'done' and created_at < now() - interval '90 days')
      or (status = 'failed' and created_at < now() - interval '30 days');
  delete from public.chat_bridge_message_map where created_at < now() - interval '365 days';
  delete from public.chat_bridge_dialogs where expires_at < now();
  delete from public.chat_bridge_link_tokens where expires_at < now();
$$;
revoke all on function public.chat_bridge_housekeeping() from public, anon, authenticated;
grant execute on function public.chat_bridge_housekeeping() to service_role;

comment on function public.chat_bridge_status() is
  'Боты мессенджеров, которые можно подключить, и свои аккаунты (любому человеку портала).';
comment on function public.chat_bridge_set(uuid, boolean) is
  'Включить или выключить бота Telegram и MAX в группе (владелец и админы группы).';

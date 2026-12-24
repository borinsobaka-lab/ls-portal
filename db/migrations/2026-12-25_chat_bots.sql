-- Чат-боты Telegram и MAX в группах и каналах (решение владельца 2026-12-24).
--
-- Было: по одному боту на мессенджер, он шлёт только личные уведомления.
-- Стало: ботов сколько угодно («Управление» → «Чат-боты», право `chats.bots`
-- «Управляет чат-ботами»). Бота Telegram и / или MAX владелец или админ
-- выбирает в настройках группы или канала (`chat_bots`):
--  * сообщения чата приходят в бота тем участникам, кто в него вошёл
--    (`messenger_accounts` — теперь свои у каждого бота);
--  * написанное боту уходит в группу от имени человека (`chat_bot_post` → та
--    же `chat_send`), с отметкой `chat_messages.via`; в канал из бота писать
--    нельзя никому (`chat_bot_channel_read_only`);
--  * не участник чата или без доступа к порталу — ни писать, ни получать.
-- Личные уведомления — бот с `for_notifications` (не больше одного на
-- мессенджер); сообщения чата, которые человек получает через чат-бота, туда
-- не дублируются. Прежние боты остаются ботами уведомлений, вошедшие в них —
-- вошедшими.
--
-- Очереди: `chat_bot_outbox` (сообщения чатов — в мессенджер), `messenger_inbox`
-- (события ботов), `chat_bot_messages` (сообщение мессенджера ↔ сообщение
-- чата: ответы свайпом, правка, удаление), `chat_bot_pending` (бот спросил, в
-- какой чат отправить). Все таблицы закрыты браузеру — только RPC.

-- ---------------------------------------------------------------- право

insert into public.access_permissions (key, block, label, hint, scope, levels, target, sort_order)
values ('chats.bots', 'admin', 'Управляет чат-ботами',
        'Добавляет ботов Telegram и MAX, включает и выключает их, видит, кто вошёл в бота',
        'network', '{on}', null, 346)
on conflict (key) do update set block = excluded.block, label = excluded.label, hint = excluded.hint,
  scope = excluded.scope, levels = excluded.levels, target = excluded.target, sort_order = excluded.sort_order;

create or replace function public.chat_can_manage_bots(p_uid uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(public.access_has_right(p_uid, 'chats.bots')
                  or public.access_has_right(p_uid, 'portal.admin'), false)
$$;
revoke all on function public.chat_can_manage_bots(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------- боты

alter table public.messenger_bots add column if not exists id uuid not null default gen_random_uuid();
alter table public.messenger_bots add column if not exists title text;
alter table public.messenger_bots add column if not exists for_notifications boolean not null default false;
alter table public.messenger_bots add column if not exists created_at timestamptz not null default now();
alter table public.messenger_bots add column if not exists created_by uuid references auth.users (id) on delete set null;
do $$
begin
  if exists (select 1 from information_schema.columns
              where table_schema = 'public' and table_name = 'messenger_bots' and column_name = 'bot_id') then
    alter table public.messenger_bots rename column bot_id to external_id;
    -- Прежний единственный бот мессенджера — бот личных уведомлений.
    update public.messenger_bots set for_notifications = true;
  end if;
end;
$$;
alter table public.messenger_bots drop constraint if exists chat_bridge_bots_pkey;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'messenger_bots_pkey') then
    alter table public.messenger_bots add constraint messenger_bots_pkey primary key (id);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'messenger_bots_id_messenger_key') then
    alter table public.messenger_bots add constraint messenger_bots_id_messenger_key unique (id, messenger);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'messenger_bots_title_check') then
    alter table public.messenger_bots add constraint messenger_bots_title_check
      check (title is null or char_length(title) between 1 and 100);
  end if;
end;
$$;
create unique index if not exists messenger_bots_notifications_uidx
  on public.messenger_bots (messenger) where for_notifications;
-- Один и тот же бот — одна строка: иначе два опроса Telegram мешают друг другу.
create unique index if not exists messenger_bots_external_uidx
  on public.messenger_bots (messenger, external_id) where external_id is not null;

-- ------------------------------------------- вошедшие, входы, события — у бота

alter table public.messenger_accounts add column if not exists bot_id uuid;
alter table public.messenger_dialogs add column if not exists bot_id uuid;
alter table public.messenger_link_tokens add column if not exists bot_id uuid;
alter table public.messenger_inbox add column if not exists bot_id uuid;
update public.messenger_accounts x set bot_id = b.id
  from public.messenger_bots b where x.bot_id is null and b.messenger = x.messenger and b.for_notifications;
update public.messenger_dialogs x set bot_id = b.id
  from public.messenger_bots b where x.bot_id is null and b.messenger = x.messenger and b.for_notifications;
update public.messenger_link_tokens x set bot_id = b.id
  from public.messenger_bots b where x.bot_id is null and b.messenger = x.messenger and b.for_notifications;
update public.messenger_inbox x set bot_id = b.id
  from public.messenger_bots b where x.bot_id is null and b.messenger = x.messenger and b.for_notifications;
delete from public.messenger_accounts where bot_id is null;
delete from public.messenger_dialogs where bot_id is null;
delete from public.messenger_link_tokens where bot_id is null;
delete from public.messenger_inbox where bot_id is null;
alter table public.messenger_accounts alter column bot_id set not null;
alter table public.messenger_dialogs alter column bot_id set not null;
alter table public.messenger_link_tokens alter column bot_id set not null;
alter table public.messenger_inbox alter column bot_id set not null;

alter table public.messenger_accounts drop constraint if exists chat_bridge_accounts_messenger_external_user_id_key;
alter table public.messenger_accounts drop constraint if exists chat_bridge_accounts_messenger_user_id_key;
alter table public.messenger_dialogs drop constraint if exists chat_bridge_dialogs_pkey;
alter table public.messenger_inbox drop constraint if exists chat_bridge_inbox_messenger_update_key_key;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'messenger_accounts_bot_fkey') then
    alter table public.messenger_accounts
      add constraint messenger_accounts_bot_fkey foreign key (bot_id, messenger)
        references public.messenger_bots (id, messenger) on delete cascade,
      add constraint messenger_accounts_bot_external_key unique (bot_id, external_user_id),
      add constraint messenger_accounts_bot_user_key unique (bot_id, user_id);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'messenger_dialogs_pkey') then
    alter table public.messenger_dialogs
      add constraint messenger_dialogs_pkey primary key (bot_id, external_user_id),
      add constraint messenger_dialogs_bot_fkey foreign key (bot_id, messenger)
        references public.messenger_bots (id, messenger) on delete cascade;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'messenger_link_tokens_bot_fkey') then
    alter table public.messenger_link_tokens
      add constraint messenger_link_tokens_bot_fkey foreign key (bot_id, messenger)
        references public.messenger_bots (id, messenger) on delete cascade;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'messenger_inbox_bot_key') then
    alter table public.messenger_inbox
      add constraint messenger_inbox_bot_key unique (bot_id, update_key),
      add constraint messenger_inbox_bot_fkey foreign key (bot_id, messenger)
        references public.messenger_bots (id, messenger) on delete cascade;
  end if;
end;
$$;
create index if not exists messenger_link_tokens_bot_idx on public.messenger_link_tokens (bot_id);
-- Пустые строки «Telegram» и «MAX» без токена больше не нужны.
delete from public.messenger_bots where token_cipher is null;

-- ---------------------------------------------------------------- чаты

create table if not exists public.chat_bots (
  chat_id uuid not null references public.chat_chats (id) on delete cascade,
  messenger text not null,
  bot_id uuid not null,
  added_by uuid references auth.users (id) on delete set null,
  added_at timestamptz not null default now(),
  primary key (chat_id, messenger),
  constraint chat_bots_bot_fkey foreign key (bot_id, messenger)
    references public.messenger_bots (id, messenger) on delete cascade
);
create index if not exists chat_bots_bot_idx on public.chat_bots (bot_id);

create table if not exists public.chat_bot_outbox (
  id bigint generated always as identity primary key,
  account_id uuid not null references public.messenger_accounts (id) on delete cascade,
  message_id uuid references public.chat_messages (id) on delete cascade,
  action text not null check (action in ('send', 'edit', 'delete', 'notice')),
  payload jsonb not null default '{}'::jsonb,
  silent boolean not null default false,
  status text not null default 'pending' check (status in ('pending', 'done', 'failed')),
  attempts integer not null default 0,
  next_at timestamptz not null default now(),
  claimed_at timestamptz,
  lease_until timestamptz,
  error text,
  created_at timestamptz not null default now(),
  done_at timestamptz
);
create index if not exists chat_bot_outbox_due_idx on public.chat_bot_outbox (next_at, id) where status = 'pending';
create index if not exists chat_bot_outbox_account_idx on public.chat_bot_outbox (account_id);
create index if not exists chat_bot_outbox_message_idx on public.chat_bot_outbox (message_id);

create table if not exists public.chat_bot_messages (
  account_id uuid not null references public.messenger_accounts (id) on delete cascade,
  external_message_id text not null check (char_length(external_message_id) between 1 and 200),
  message_id uuid not null references public.chat_messages (id) on delete cascade,
  direction text not null check (direction in ('in', 'out')),
  part integer not null default 0,
  ext_kind text not null default 'text' check (ext_kind in ('text', 'caption', 'media')),
  created_at timestamptz not null default now(),
  primary key (account_id, external_message_id)
);
create index if not exists chat_bot_messages_message_idx on public.chat_bot_messages (message_id);

create table if not exists public.chat_bot_pending (
  id bigint generated always as identity primary key,
  account_id uuid not null references public.messenger_accounts (id) on delete cascade,
  external_message_id text not null,
  payload jsonb not null,
  created_at timestamptz not null default now(),
  unique (account_id, external_message_id)
);

alter table public.chat_bots enable row level security;
alter table public.chat_bot_outbox enable row level security;
alter table public.chat_bot_messages enable row level security;
alter table public.chat_bot_pending enable row level security;
revoke all on public.chat_bots, public.chat_bot_outbox, public.chat_bot_messages, public.chat_bot_pending
  from anon, authenticated;
grant all on public.chat_bots, public.chat_bot_outbox, public.chat_bot_messages, public.chat_bot_pending
  to service_role;

alter table public.chat_messages add column if not exists via text;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'chat_messages_via_check') then
    alter table public.chat_messages add constraint chat_messages_via_check
      check (via is null or via in ('telegram', 'max')) not valid;
    alter table public.chat_messages validate constraint chat_messages_via_check;
  end if;
end;
$$;

-- ---------------------------------------------------------------- хелперы

-- Название чата в мессенджере: «Группа › Тема».
create or replace function public.chat_bot_title(p_chat uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case when c.kind = 'topic' then coalesce(p.title, 'Группа') || ' › ' || coalesce(c.title, 'Тема')
              when public.chat_has_topics(c.id) then coalesce(c.title, 'Группа') || ' › Общая'
              else coalesce(c.title, 'Чат') end
    from public.chat_chats c
    left join public.chat_chats p on p.id = c.parent_id
   where c.id = p_chat
$$;
revoke all on function public.chat_bot_title(uuid) from public, anon, authenticated;

-- Документ редактора из обычного текста: строка — абзац.
create or replace function public.chat_bot_text_doc(p_text text)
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
revoke all on function public.chat_bot_text_doc(text) from public, anon, authenticated;

-- Кому сообщение чата уходит в бота: участник чата (у темы — темы), вошёл в
-- бота группы, бота не остановил, бот включён, есть доступ к порталу,
-- «Уведомления: нет» у чата (или у группы темы) не стоит. `quiet` — без
-- звука: чат без звука, «только упоминания», тишина человека.
create or replace function public.chat_bot_targets(p_chat uuid)
returns table (account_id uuid, user_id uuid, only_mentions boolean, quiet boolean)
language sql
stable
security definer
set search_path = public
as $$
  select a.id, a.user_id,
         'mentions' in (cm.notify, coalesce(pm.notify, 'all')),
         coalesce(cm.muted_until >= now(), false) or coalesce(pm.muted_until >= now(), false)
           or public.notif_quiet_now(a.user_id)
    from public.chat_chats c
    join public.chat_bots cb on cb.chat_id = coalesce(case when c.kind = 'topic' then c.parent_id end, c.id)
    join public.messenger_bots b on b.id = cb.bot_id and b.enabled and b.token_cipher is not null
    join public.messenger_accounts a on a.bot_id = b.id and a.blocked_at is null
    join public.chat_members cm on cm.chat_id = c.id and cm.user_id = a.user_id
    left join public.chat_members pm on c.kind = 'topic' and pm.chat_id = c.parent_id and pm.user_id = a.user_id
   where c.id = p_chat
     and c.kind in ('group', 'topic')
     and 'none' not in (cm.notify, coalesce(pm.notify, 'all'))
     and public.is_portal_user(a.user_id)
$$;
revoke all on function public.chat_bot_targets(uuid) from public, anon, authenticated;

-- Сообщение самого бота участнику чата (подключили бота, добавили в чат).
create or replace function public.chat_bot_notice(p_chat uuid, p_user uuid, p_text text, p_messenger text default null)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.chat_bot_outbox (account_id, action, payload, silent)
  select t.account_id, 'notice', jsonb_build_object('text', p_text), t.quiet
    from public.chat_bot_targets(p_chat) t
    join public.messenger_accounts a on a.id = t.account_id
   where (p_user is null or t.user_id = p_user) and (p_messenger is null or a.messenger = p_messenger)
$$;
revoke all on function public.chat_bot_notice(uuid, uuid, text, text) from public, anon, authenticated;

-- Чаты бота, где человек участник: `writable` — можно писать из бота (не
-- канал, не «пишут только админы», тема не закрыта).
create or replace function public.chat_bot_chats(p_account uuid)
returns table (chat_id uuid, title text, channel boolean, writable boolean)
language sql
stable
security definer
set search_path = public
as $$
  select c.id, public.chat_bot_title(c.id), x.channel,
         not x.channel and (cm.role in ('owner', 'admin')
                            or (coalesce(g.settings->>'post', 'all') <> 'admins'
                                and not coalesce((c.settings->>'closed')::boolean, false)))
    from public.messenger_accounts a
    join public.chat_bots cb on cb.bot_id = a.bot_id
    join public.chat_chats g on g.id = cb.chat_id and g.kind = 'group'
    join public.chat_chats c on c.id = g.id or (c.kind = 'topic' and c.parent_id = g.id)
    join public.chat_members cm on cm.chat_id = c.id and cm.user_id = a.user_id
    cross join lateral (select coalesce((g.settings->>'channel')::boolean, false) as channel) x
   where a.id = p_account and public.is_portal_user(a.user_id)
   order by c.last_message_at desc nulls last, c.created_at desc
   limit 50
$$;
revoke all on function public.chat_bot_chats(uuid) from public, anon, authenticated;
grant execute on function public.chat_bot_chats(uuid) to service_role;

-- ---------------------------------------------------------------- триггеры

-- Отметка «через мессенджер»: ставит только chat_bot_post (настройка
-- транзакции), больше никто её не подделает.
create or replace function public.chat_messages_via_bi()
returns trigger
language plpgsql
as $$
declare
  v text := nullif(current_setting('chat.bot_via', true), '');
begin
  new.via := case when v in ('telegram', 'max') then v end;
  return new;
end;
$$;
drop trigger if exists chat_messages_via_bi on public.chat_messages;
create trigger chat_messages_via_bi before insert on public.chat_messages
  for each row execute function public.chat_messages_via_bi();

-- Новое, изменённое, удалённое сообщение — в очередь ботов чата.
create or replace function public.chat_messages_bot_aiu()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.kind <> 'text' then
    return null;
  end if;
  if tg_op = 'INSERT' then
    insert into public.chat_bot_outbox (account_id, message_id, action, silent)
    select t.account_id, new.id, 'send',
           t.quiet or (t.only_mentions and not new.mention_all and not (t.user_id = any (new.mentions)))
      from public.chat_bot_targets(new.chat_id) t
     where t.user_id is distinct from new.author_id;
  elsif new.deleted_at is not null and old.deleted_at is null then
    insert into public.chat_bot_outbox (account_id, message_id, action)
    select distinct x.account_id, new.id, 'delete'
      from public.chat_bot_messages x where x.message_id = new.id and x.direction = 'out';
  elsif new.deleted_at is null and new.body_text is distinct from old.body_text then
    insert into public.chat_bot_outbox (account_id, message_id, action)
    select distinct x.account_id, new.id, 'edit'
      from public.chat_bot_messages x where x.message_id = new.id and x.direction = 'out';
  end if;
  return null;
end;
$$;
drop trigger if exists chat_messages_bot_aiu on public.chat_messages;
create trigger chat_messages_bot_aiu after insert or update of body_text, deleted_at
  on public.chat_messages for each row execute function public.chat_messages_bot_aiu();

-- Добавили в чат с ботом человека, который уже вошёл в этого бота.
create or replace function public.chat_members_bot_ai()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if exists (select 1 from public.chat_bots where chat_id = new.chat_id) then
    perform public.chat_bot_notice(new.chat_id, new.user_id,
      'Вас добавили в чат «' || coalesce((select title from public.chat_chats where id = new.chat_id), 'Группа')
      || '». Сообщения из него будут приходить сюда.');
  end if;
  return null;
end;
$$;
drop trigger if exists chat_members_bot_ai on public.chat_members;
create trigger chat_members_bot_ai after insert on public.chat_members
  for each row execute function public.chat_members_bot_ai();

-- ---------------------------------------------------------------- браузеру: чат

-- Боты чата: что подключено и вошёл ли я; админам — из чего выбрать.
create or replace function public.chat_bots_get(p_chat uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := public.chat_require_portal();
  v_role text;
  v_chat uuid;
begin
  select coalesce(case when c.kind = 'topic' then c.parent_id end, c.id) into v_chat
    from public.chat_chats c where c.id = p_chat;
  v_role := public.chat_role(v_chat, v_uid);
  if v_role is null then
    raise exception 'chat_forbidden' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'bots', coalesce((
      select jsonb_agg(jsonb_build_object(
               'bot_id', b.id, 'messenger', b.messenger, 'title', coalesce(b.title, b.bot_name),
               'username', b.bot_username, 'enabled', b.enabled and b.token_cipher is not null,
               'my_state', case when a.id is null then 'none'
                                when a.blocked_at is not null then 'blocked' else 'on' end)
               order by b.messenger desc)
        from public.chat_bots cb
        join public.messenger_bots b on b.id = cb.bot_id
        left join public.messenger_accounts a on a.bot_id = b.id and a.user_id = v_uid
       where cb.chat_id = v_chat), '[]'::jsonb),
    'options', case when v_role in ('owner', 'admin') then coalesce((
      select jsonb_agg(jsonb_build_object(
               'bot_id', b.id, 'messenger', b.messenger, 'title', coalesce(b.title, b.bot_name),
               'username', b.bot_username,
               'other_chats', (select count(*) from public.chat_bots o
                                where o.bot_id = b.id and o.chat_id <> v_chat))
               order by b.messenger desc, coalesce(b.title, b.bot_name))
        from public.messenger_bots b
       where b.enabled and b.token_cipher is not null and b.bot_username is not null), '[]'::jsonb) end);
end;
$$;
revoke all on function public.chat_bots_get(uuid) from public, anon;
grant execute on function public.chat_bots_get(uuid) to authenticated;

-- Выбрать бота мессенджера для группы или канала (null — отключить).
create or replace function public.chat_bot_set(p_chat uuid, p_messenger text, p_bot uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := public.chat_require_portal();
  v_role text := public.chat_role(p_chat, v_uid);
  c public.chat_chats;
  b public.messenger_bots;
  v_was uuid;
  v_channel boolean;
begin
  if v_role is null then
    raise exception 'chat_forbidden' using errcode = '42501';
  end if;
  select * into c from public.chat_chats where id = p_chat for update;
  if c.kind <> 'group' or v_role = 'member' then
    raise exception 'chat_admin_only' using errcode = '42501';
  end if;
  select bot_id into v_was from public.chat_bots where chat_id = p_chat and messenger = p_messenger;
  if v_was is not distinct from p_bot then
    return;
  end if;
  if p_bot is null then
    select * into b from public.messenger_bots where id = v_was;
    delete from public.chat_bots where chat_id = p_chat and messenger = p_messenger;
  else
    select * into b from public.messenger_bots where id = p_bot;
    if not found or b.messenger is distinct from p_messenger or not b.enabled
       or b.token_cipher is null or b.bot_username is null then
      raise exception 'messenger_off' using errcode = '22023';
    end if;
    insert into public.chat_bots (chat_id, messenger, bot_id, added_by)
    values (p_chat, p_messenger, p_bot, v_uid)
    on conflict (chat_id, messenger)
      do update set bot_id = excluded.bot_id, added_by = excluded.added_by, added_at = now();
  end if;
  perform public.chat_system_message(p_chat, v_uid, jsonb_build_object(
    'type', case when p_bot is null then 'bot_off' else 'bot_on' end,
    'messenger', p_messenger, 'title', coalesce(b.title, b.bot_name)));
  if p_bot is not null then
    v_channel := coalesce((c.settings->>'channel')::boolean, false);
    perform public.chat_bot_notice(p_chat, null,
      case when v_channel
           then 'Канал «' || c.title || '» подключён: его сообщения будут приходить сюда. Канал — только для чтения.'
           else 'Чат «' || c.title || '» подключён: его сообщения будут приходить сюда, а ваши ответы — уходить в него.'
      end, p_messenger);
  end if;
  perform public.chat_broadcast(p_chat, jsonb_build_object('type', 'chat'));
end;
$$;
revoke all on function public.chat_bot_set(uuid, text, uuid) from public, anon;
grant execute on function public.chat_bot_set(uuid, text, uuid) to authenticated;

-- Кто из участников вошёл в ботов чата. Админам чата — и кто остановил бота
-- (`blocked`) или выключил уведомления чата (`off`), и id входа — отключить.
create or replace function public.chat_bot_members(p_chat uuid)
returns table (user_id uuid, messenger text, state text, account_id uuid)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := public.chat_require_portal();
  v_chat uuid;
  v_admin boolean;
begin
  select coalesce(case when c.kind = 'topic' then c.parent_id end, c.id) into v_chat
    from public.chat_chats c where c.id = p_chat;
  if public.chat_role(v_chat, v_uid) is null then
    raise exception 'chat_forbidden' using errcode = '42501';
  end if;
  v_admin := coalesce(public.chat_role(v_chat, v_uid) in ('owner', 'admin'), false);
  return query
    select a.user_id, a.messenger,
           case when a.blocked_at is not null then 'blocked'
                when cm.notify = 'none' then 'off' else 'on' end,
           case when v_admin then a.id end
      from public.chat_bots cb
      join public.messenger_accounts a on a.bot_id = cb.bot_id
      join public.chat_members cm on cm.chat_id = cb.chat_id and cm.user_id = a.user_id
     where cb.chat_id = v_chat
       and (v_admin or a.user_id = v_uid or (a.blocked_at is null and cm.notify <> 'none'))
     order by a.messenger desc;
end;
$$;
revoke all on function public.chat_bot_members(uuid) from public, anon;
grant execute on function public.chat_bot_members(uuid) to authenticated;

-- Отключить человека от бота чата: владелец и админы чата.
create or replace function public.chat_bot_unlink(p_chat uuid, p_account uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := public.chat_require_portal();
begin
  if not coalesce(public.chat_role(p_chat, v_uid) in ('owner', 'admin'), false) then
    raise exception 'chat_admin_only' using errcode = '42501';
  end if;
  delete from public.messenger_accounts a
   using public.chat_bots cb, public.chat_members cm
   where a.id = p_account and cb.chat_id = p_chat and cb.bot_id = a.bot_id
     and cm.chat_id = p_chat and cm.user_id = a.user_id;
end;
$$;
revoke all on function public.chat_bot_unlink(uuid, uuid) from public, anon;
grant execute on function public.chat_bot_unlink(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------- браузеру: свои боты

-- Боты личных уведомлений, свои входы в них и чат-боты моих чатов.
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
      select jsonb_agg(jsonb_build_object('bot_id', b.id, 'messenger', b.messenger, 'username', b.bot_username,
                                          'name', coalesce(b.title, b.bot_name)) order by b.messenger desc)
        from public.messenger_bots b
       where b.for_notifications and b.enabled and b.token_cipher is not null
         and b.bot_username is not null), '[]'::jsonb),
    'accounts', coalesce((
      select jsonb_agg(jsonb_build_object('bot_id', a.bot_id, 'messenger', a.messenger, 'username', a.username,
                                          'display_name', a.display_name, 'linked_at', a.linked_at,
                                          'blocked', a.blocked_at is not null) order by a.messenger desc)
        from public.messenger_accounts a
        join public.messenger_bots b on b.id = a.bot_id and b.enabled and b.for_notifications
       where a.user_id = v_uid), '[]'::jsonb),
    'chat_bots', coalesce((
      select jsonb_agg(jsonb_build_object('bot_id', x.id, 'messenger', x.messenger, 'username', x.bot_username,
                                          'name', x.name, 'chats', x.chats,
                                          'state', x.state) order by x.messenger desc, x.name)
        from (select b.id, b.messenger, b.bot_username, coalesce(b.title, b.bot_name) as name,
                     jsonb_agg(c.title order by c.title) as chats,
                     case when max(a.id::text) is null then 'none'
                          when max(a.blocked_at) is not null then 'blocked' else 'on' end as state
                from public.chat_members cm
                join public.chat_bots cb on cb.chat_id = cm.chat_id
                join public.chat_chats c on c.id = cm.chat_id
                join public.messenger_bots b on b.id = cb.bot_id and b.enabled
                     and b.token_cipher is not null and b.bot_username is not null
                left join public.messenger_accounts a on a.bot_id = b.id and a.user_id = v_uid
               where cm.user_id = v_uid
               group by b.id) x), '[]'::jsonb));
end;
$$;
revoke all on function public.messenger_status() from public, anon;
grant execute on function public.messenger_status() to authenticated;

-- Одноразовая ссылка входа в бота (30 минут): бот уведомлений или моего чата.
drop function if exists public.messenger_link_start(text);
create or replace function public.messenger_link_start(p_bot uuid)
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
  select * into b from public.messenger_bots where id = p_bot;
  if not found or not b.enabled or b.token_cipher is null or b.bot_username is null
     or not (b.for_notifications
             or exists (select 1 from public.chat_bots cb
                          join public.chat_members cm on cm.chat_id = cb.chat_id and cm.user_id = v_uid
                         where cb.bot_id = b.id)) then
    raise exception 'messenger_off' using errcode = '22023';
  end if;
  delete from public.messenger_link_tokens
   where (user_id = v_uid and bot_id = p_bot) or expires_at < now();
  insert into public.messenger_link_tokens (token_hash, user_id, messenger, bot_id, expires_at)
  values (encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), v_uid, b.messenger, b.id,
          now() + interval '30 minutes');
  return jsonb_build_object('token', v_token, 'username', b.bot_username, 'messenger', b.messenger);
end;
$$;
revoke all on function public.messenger_link_start(uuid) from public, anon;
grant execute on function public.messenger_link_start(uuid) to authenticated;

-- Выйти из бота самому.
drop function if exists public.messenger_unlink(text);
create or replace function public.messenger_unlink(p_bot uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := public.chat_require_portal();
begin
  delete from public.messenger_accounts where user_id = v_uid and bot_id = p_bot;
end;
$$;
revoke all on function public.messenger_unlink(uuid) from public, anon;
grant execute on function public.messenger_unlink(uuid) to authenticated;

-- ---------------------------------------------------------------- браузеру: «Чат-боты»

-- Боты без секретов, со счётчиками (право «Управляет чат-ботами»).
drop function if exists public.messenger_admin_overview();
drop function if exists public.messenger_admin_unlink(uuid);
create or replace function public.messenger_bots_overview()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.chat_can_manage_bots(auth.uid()) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'bots', coalesce((select jsonb_agg(jsonb_build_object(
               'id', b.id, 'messenger', b.messenger, 'title', coalesce(b.title, b.bot_name, 'Бот'),
               'enabled', b.enabled, 'for_notifications', b.for_notifications,
               'has_token', b.token_cipher is not null,
               'gateway_url', b.gateway_url, 'has_gateway_secret', b.gateway_secret_cipher is not null,
               'username', b.bot_username, 'name', b.bot_name,
               'last_ok_at', b.last_ok_at, 'last_error', b.last_error, 'last_error_at', b.last_error_at,
               'created_at', b.created_at,
               'chats', (select count(*) from public.chat_bots cb where cb.bot_id = b.id),
               'accounts', (select count(*) from public.messenger_accounts a
                             where a.bot_id = b.id and a.blocked_at is null))
               order by b.created_at, b.messenger desc)
               from public.messenger_bots b), '[]'::jsonb),
    'pending', (select count(*) from public.messenger_deliveries where status = 'pending')
             + (select count(*) from public.chat_bot_outbox where status = 'pending'),
    'failed_7d', (select count(*) from public.messenger_deliveries
                   where status = 'failed' and created_at > now() - interval '7 days')
               + (select count(*) from public.chat_bot_outbox
                   where status = 'failed' and created_at > now() - interval '7 days'));
end;
$$;
revoke all on function public.messenger_bots_overview() from public, anon;
grant execute on function public.messenger_bots_overview() to authenticated;

-- Один бот: в каких чатах и кто вошёл / не вошёл (участники его чатов).
create or replace function public.messenger_bot_details(p_bot uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.chat_can_manage_bots(auth.uid()) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'chats', coalesce((select jsonb_agg(jsonb_build_object(
               'chat_id', c.id, 'title', c.title,
               'channel', coalesce((c.settings->>'channel')::boolean, false),
               'members', (select count(*) from public.chat_members cm where cm.chat_id = c.id),
               'linked', (select count(*) from public.chat_members cm
                            join public.messenger_accounts a on a.user_id = cm.user_id and a.bot_id = p_bot
                                 and a.blocked_at is null
                           where cm.chat_id = c.id)) order by c.title)
               from public.chat_bots cb join public.chat_chats c on c.id = cb.chat_id
              where cb.bot_id = p_bot), '[]'::jsonb),
    'people', coalesce((select jsonb_agg(jsonb_build_object(
               'account_id', a.id, 'user_id', p.user_id,
               'name', public.chat_display_name(p.user_id),
               'username', a.username, 'display_name', a.display_name, 'linked_via', a.linked_via,
               'linked_at', a.linked_at, 'last_seen_at', a.last_seen_at,
               'state', case when a.id is null then 'none'
                             when not public.is_portal_user(p.user_id) then 'no_access'
                             when a.blocked_at is not null then 'blocked' else 'on' end)
               order by a.id is null, public.chat_display_name(p.user_id))
               from (select a.user_id from public.messenger_accounts a where a.bot_id = p_bot
                     union
                     select cm.user_id from public.chat_bots cb
                       join public.chat_members cm on cm.chat_id = cb.chat_id
                      where cb.bot_id = p_bot) p
               left join public.messenger_accounts a on a.bot_id = p_bot and a.user_id = p.user_id), '[]'::jsonb));
end;
$$;
revoke all on function public.messenger_bot_details(uuid) from public, anon;
grant execute on function public.messenger_bot_details(uuid) to authenticated;

create or replace function public.messenger_bot_unlink(p_account uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.chat_can_manage_bots(auth.uid()) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  delete from public.messenger_accounts where id = p_account;
end;
$$;
revoke all on function public.messenger_bot_unlink(uuid) from public, anon;
grant execute on function public.messenger_bot_unlink(uuid) to authenticated;

-- ---------------------------------------------------------------- серверу: вход

drop function if exists public.messenger_link_account(text, uuid, text, text, text, text, text);
create or replace function public.messenger_link_account(
  p_bot uuid, p_user uuid, p_ext_user text, p_ext_chat text, p_username text, p_name text, p_via text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_messenger text;
begin
  if not public.is_portal_user(p_user) then
    raise exception 'messenger_no_access' using errcode = '42501';
  end if;
  select messenger into v_messenger from public.messenger_bots where id = p_bot;
  if v_messenger is null then
    raise exception 'messenger_off' using errcode = '22023';
  end if;
  delete from public.messenger_accounts
   where bot_id = p_bot and (external_user_id = p_ext_user or user_id = p_user);
  delete from public.messenger_dialogs where bot_id = p_bot and external_user_id = p_ext_user;
  insert into public.messenger_accounts (bot_id, messenger, external_user_id, external_chat_id, user_id,
                                         username, display_name, linked_via, last_seen_at)
  values (p_bot, v_messenger, p_ext_user, p_ext_chat, p_user, left(nullif(p_username, ''), 100),
          left(nullif(p_name, ''), 200), p_via, now())
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.messenger_link_account(uuid, uuid, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.messenger_link_account(uuid, uuid, text, text, text, text, text) to service_role;

drop function if exists public.messenger_link_consume(text, text, text, text, text, text);
create or replace function public.messenger_link_consume(
  p_bot uuid, p_token text, p_ext_user text, p_ext_chat text, p_username text, p_name text)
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
     and bot_id = p_bot
  returning * into t;
  if not found or t.expires_at < now() then
    return null;
  end if;
  perform public.messenger_link_account(p_bot, t.user_id, p_ext_user, p_ext_chat, p_username, p_name, 'link');
  return t.user_id;
end;
$$;
revoke all on function public.messenger_link_consume(uuid, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.messenger_link_consume(uuid, text, text, text, text, text) to service_role;

-- ---------------------------------------------------------------- серверу: из бота в чат

-- Чат сообщения мессенджера, на которое ответили.
create or replace function public.chat_bot_reply_chat(p_account uuid, p_ext_message text)
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select m.chat_id
    from public.chat_bot_messages x
    join public.chat_messages m on m.id = x.message_id
   where x.account_id = p_account and x.external_message_id = p_ext_message
$$;
revoke all on function public.chat_bot_reply_chat(uuid, text) from public, anon, authenticated;
grant execute on function public.chat_bot_reply_chat(uuid, text) to service_role;

-- Сообщение из бота — в группу от имени человека (та же chat_send, те же
-- проверки). Повтор того же сообщения мессенджера не задваивает (client_id).
-- p_extra — прочие сообщения того же альбома: ответ на них — в этот же чат.
create or replace function public.chat_bot_post(
  p_account uuid, p_chat uuid, p_text text, p_attachments jsonb,
  p_reply_ext text, p_ext_message text, p_extra text[] default '{}')
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  a public.messenger_accounts;
  c public.chat_chats;
  v_prev text := current_setting('request.jwt.claim.sub', true);
  v_reply bigint;
  v_msg jsonb;
  v_text text := btrim(coalesce(p_text, ''));
  v_root uuid;
begin
  select * into a from public.messenger_accounts where id = p_account;
  if not found or not public.is_portal_user(a.user_id) then
    raise exception 'messenger_no_access' using errcode = '42501';
  end if;
  select * into c from public.chat_chats where id = p_chat;
  v_root := coalesce(case when c.kind = 'topic' then c.parent_id end, c.id);
  if v_root is null
     or not exists (select 1 from public.chat_bots cb
                      join public.messenger_bots b on b.id = cb.bot_id and b.enabled
                     where cb.chat_id = v_root and cb.bot_id = a.bot_id)
     or public.chat_role(p_chat, a.user_id) is null then
    raise exception 'chat_forbidden' using errcode = '42501';
  end if;
  -- В канал из бота не пишет никто, даже его владелец.
  if coalesce((c.settings->>'channel')::boolean, false) then
    raise exception 'chat_bot_channel_read_only' using errcode = '42501';
  end if;
  if p_reply_ext is not null then
    select m.seq into v_reply
      from public.chat_bot_messages x
      join public.chat_messages m on m.id = x.message_id
     where x.account_id = a.id and x.external_message_id = p_reply_ext and m.chat_id = p_chat;
  end if;
  perform set_config('request.jwt.claim.sub', a.user_id::text, true);
  perform set_config('chat.bot_via', a.messenger, true);
  begin
    v_msg := public.chat_send(p_chat, public.chat_bot_text_doc(v_text), v_text, v_reply,
                              coalesce(p_attachments, '[]'::jsonb),
                              md5(a.bot_id || ':' || a.external_chat_id || ':' || p_ext_message)::uuid);
  exception when others then
    perform set_config('request.jwt.claim.sub', coalesce(v_prev, ''), true);
    perform set_config('chat.bot_via', '', true);
    raise;
  end;
  perform set_config('request.jwt.claim.sub', coalesce(v_prev, ''), true);
  perform set_config('chat.bot_via', '', true);
  insert into public.chat_bot_messages (account_id, external_message_id, message_id, direction, part, ext_kind)
  select a.id, e.x, (v_msg->>'id')::uuid, 'in', e.n - 1, case when e.n = 1 then 'text' else 'media' end
    from unnest(array[p_ext_message] || coalesce(p_extra, '{}'::text[])) with ordinality as e(x, n)
  on conflict (account_id, external_message_id) do nothing;
  update public.messenger_accounts set last_seen_at = now(), blocked_at = null where id = a.id;
  return v_msg;
end;
$$;
revoke all on function public.chat_bot_post(uuid, uuid, text, jsonb, text, text, text[]) from public, anon, authenticated;
grant execute on function public.chat_bot_post(uuid, uuid, text, jsonb, text, text, text[]) to service_role;

-- Человек изменил (p_text) или удалил (p_text is null) своё сообщение в
-- мессенджере — то же в чате. false — менять нечего или уже нельзя.
create or replace function public.chat_bot_change(p_account uuid, p_ext_message text, p_text text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  a public.messenger_accounts;
  m public.chat_messages;
  v_prev text := current_setting('request.jwt.claim.sub', true);
  v_text text := btrim(coalesce(p_text, ''));
begin
  select * into a from public.messenger_accounts where id = p_account;
  select cm.* into m
    from public.chat_bot_messages x
    join public.chat_messages cm on cm.id = x.message_id
   where x.account_id = p_account and x.external_message_id = p_ext_message
     and x.direction = 'in' and x.ext_kind = 'text';
  if a.id is null or m.id is null or m.deleted_at is not null
     or (p_text is not null and m.body_text = v_text) then
    return false;
  end if;
  perform set_config('request.jwt.claim.sub', a.user_id::text, true);
  begin
    if p_text is null then
      perform public.chat_delete_message(m.id);
    else
      perform public.chat_edit(m.id, public.chat_bot_text_doc(v_text), v_text);
    end if;
  exception when others then
    perform set_config('request.jwt.claim.sub', coalesce(v_prev, ''), true);
    return false;
  end;
  perform set_config('request.jwt.claim.sub', coalesce(v_prev, ''), true);
  return true;
end;
$$;
revoke all on function public.chat_bot_change(uuid, text, text) from public, anon, authenticated;
grant execute on function public.chat_bot_change(uuid, text, text) to service_role;

-- Голос в опросе кнопкой бота: вариант p_index (с 1) опроса из отправки
-- p_outbox. Один ответ — выбор заменяет, повтор снимает; несколько —
-- вариант включается и выключается. Ответ — варианты с числами для кнопок.
create or replace function public.chat_bot_vote(p_account uuid, p_outbox bigint, p_index integer)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  a public.messenger_accounts;
  v_message uuid;
  p public.chat_polls;
  v_opt text;
  v_text text;
  v_mine text[];
  v_prev text := current_setting('request.jwt.claim.sub', true);
  v_on boolean;
begin
  select * into a from public.messenger_accounts where id = p_account;
  select message_id into v_message from public.chat_bot_outbox where id = p_outbox and account_id = p_account;
  if a.id is null or v_message is null then
    raise exception 'chat_forbidden' using errcode = '42501';
  end if;
  select * into p from public.chat_polls where message_id = v_message;
  if not found then
    raise exception 'chat_poll_invalid' using errcode = '22023';
  end if;
  select e->>'id', e->>'text' into v_opt, v_text
    from jsonb_array_elements(p.options) with ordinality as x(e, n) where n = p_index;
  if v_opt is null then
    raise exception 'chat_poll_invalid' using errcode = '22023';
  end if;
  select coalesce(array_agg(option_id), '{}') into v_mine
    from public.chat_poll_votes where message_id = v_message and user_id = a.user_id;
  v_on := not (v_opt = any (v_mine));
  if p.multiple then
    v_mine := case when v_on then v_mine || v_opt else array_remove(v_mine, v_opt) end;
  else
    v_mine := case when v_on then array[v_opt] else '{}'::text[] end;
  end if;
  perform set_config('request.jwt.claim.sub', a.user_id::text, true);
  begin
    perform public.chat_poll_vote(v_message, v_mine);
  exception when others then
    perform set_config('request.jwt.claim.sub', coalesce(v_prev, ''), true);
    raise;
  end;
  perform set_config('request.jwt.claim.sub', coalesce(v_prev, ''), true);
  return jsonb_build_object('option', v_text, 'on', v_on, 'options', (
    select jsonb_agg(jsonb_build_object('text', e->>'text',
             'count', (select count(*) from public.chat_poll_votes v
                        where v.message_id = v_message and v.option_id = e->>'id'),
             'mine', e->>'id' = any (v_mine)) order by n)
      from jsonb_array_elements(p.options) with ordinality as x(e, n)));
end;
$$;
revoke all on function public.chat_bot_vote(uuid, bigint, integer) from public, anon, authenticated;
grant execute on function public.chat_bot_vote(uuid, bigint, integer) to service_role;

-- ---------------------------------------------------------------- серверу: из чата в бота

create or replace function public.chat_bot_outbox_json(o public.chat_bot_outbox)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'id', o.id, 'action', o.action, 'payload', o.payload, 'silent', o.silent,
    'account', jsonb_build_object('id', a.id, 'bot_id', a.bot_id, 'chat', a.external_chat_id),
    'message', (select jsonb_build_object(
        'chat_id', m.chat_id, 'seq', m.seq,
        'chat_title', public.chat_bot_title(m.chat_id),
        'channel', coalesce((c.settings->>'channel')::boolean, false),
        -- Чат подписывается, когда у человека в этом боте он не один.
        'show_chat', (select count(*) > 1 from public.chat_bot_chats(a.id)),
        'author', public.chat_display_name(m.author_id),
        'text', m.body_text, 'attachments', m.attachments,
        'deleted', m.deleted_at is not null, 'edited', m.edited_at is not null,
        'forward', m.forward is not null,
        'reply', case when m.reply_to_seq is null then null else (
          select jsonb_build_object(
            'author', public.chat_display_name(r.author_id),
            'text', case when r.deleted_at is null
                         then public.chat_preview_text(r.body_text, r.attachments) else '' end,
            'ext_id', (select x.external_message_id from public.chat_bot_messages x
                        where x.message_id = r.id and x.account_id = a.id
                        order by x.part limit 1))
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
        from public.chat_messages m join public.chat_chats c on c.id = m.chat_id
       where m.id = o.message_id),
    'refs', coalesce((select jsonb_agg(jsonb_build_object('ext_id', x.external_message_id,
                                                          'part', x.part, 'kind', x.ext_kind) order by x.part)
                        from public.chat_bot_messages x
                       where x.message_id = o.message_id and x.account_id = a.id
                         and x.direction = 'out'), '[]'::jsonb))
    from public.messenger_accounts a
   where a.id = o.account_id
$$;
revoke all on function public.chat_bot_outbox_json(public.chat_bot_outbox) from public, anon, authenticated;

-- Забрать отправки, которым пора (аренда 5 минут, два сервера не возьмут
-- одно). Человека за это время убрали из чата, закрыли доступ, сняли бота —
-- новое и правки ему уже не уходят (удаление — уходит).
create or replace function public.chat_bot_claim(p_limit integer default 60)
returns setof jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  o public.chat_bot_outbox;
begin
  for o in
    select * from public.chat_bot_outbox
     where status = 'pending' and next_at <= now() and (lease_until is null or lease_until < now())
     order by id
     limit greatest(1, least(coalesce(p_limit, 60), 200))
     for update skip locked
  loop
    if o.action in ('send', 'edit')
       and not exists (select 1 from public.chat_messages m, public.chat_bot_targets(m.chat_id) t
                        where m.id = o.message_id and t.account_id = o.account_id) then
      update public.chat_bot_outbox
         set status = 'done', done_at = now(), error = 'Уже не получает сообщения чата' where id = o.id;
      continue;
    end if;
    update public.chat_bot_outbox
       set lease_until = now() + interval '5 minutes', claimed_at = clock_timestamp(), attempts = attempts + 1
     where id = o.id
    returning * into o;
    return next public.chat_bot_outbox_json(o);
  end loop;
end;
$$;
revoke all on function public.chat_bot_claim(integer) from public, anon, authenticated;
grant execute on function public.chat_bot_claim(integer) to service_role;

-- Итог отправки: связь сообщений; ошибка — повтор с паузой (до 6 попыток),
-- `p_blocked` — человек остановил бота: отправки прекращаются до его
-- следующего сообщения боту.
create or replace function public.chat_bot_finish(
  p_id bigint, p_ok boolean, p_error text default null, p_refs jsonb default '[]'::jsonb,
  p_blocked boolean default false, p_permanent boolean default false, p_retry_after integer default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  o public.chat_bot_outbox;
  m public.chat_messages;
begin
  select * into o from public.chat_bot_outbox where id = p_id for update;
  if not found then
    return;
  end if;
  if p_ok then
    update public.chat_bot_outbox
       set status = 'done', done_at = now(), lease_until = null, error = null where id = p_id;
    if o.action <> 'send' or jsonb_typeof(p_refs) is distinct from 'array' then
      return;
    end if;
    insert into public.chat_bot_messages (account_id, external_message_id, message_id, direction, part, ext_kind)
    select o.account_id, r->>'ext_id', o.message_id, 'out', coalesce((r->>'part')::int, 0),
           case when r->>'kind' in ('text', 'caption', 'media') then r->>'kind' else 'text' end
      from jsonb_array_elements(p_refs) r
     where coalesce(r->>'ext_id', '') <> '' and o.message_id is not null
    on conflict (account_id, external_message_id) do nothing;
    -- Пока отправляли, сообщение изменили или удалили — донести и это.
    select * into m from public.chat_messages where id = o.message_id;
    if m.deleted_at > o.claimed_at then
      insert into public.chat_bot_outbox (account_id, message_id, action) values (o.account_id, m.id, 'delete');
    elsif m.edited_at > o.claimed_at then
      insert into public.chat_bot_outbox (account_id, message_id, action) values (o.account_id, m.id, 'edit');
    end if;
    return;
  end if;
  if coalesce(p_blocked, false) then
    update public.messenger_accounts set blocked_at = now() where id = o.account_id;
  end if;
  update public.chat_bot_outbox
     set status = case when p_blocked or p_permanent or o.attempts >= 6 then 'failed' else 'pending' end,
         error = left(p_error, 500),
         lease_until = null,
         next_at = now() + coalesce(make_interval(secs => p_retry_after),
                                    least(interval '30 minutes', interval '10 seconds' * power(2, o.attempts)))
   where id = p_id;
end;
$$;
revoke all on function public.chat_bot_finish(bigint, boolean, text, jsonb, boolean, boolean, integer) from public, anon, authenticated;
grant execute on function public.chat_bot_finish(bigint, boolean, text, jsonb, boolean, boolean, integer) to service_role;

-- ---------------------------------------------------------------- серверу: очереди ботов

drop function if exists public.messenger_inbox_add(text, text, jsonb);
create or replace function public.messenger_inbox_add(p_bot uuid, p_key text, p_payload jsonb)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.messenger_inbox (bot_id, messenger, update_key, payload)
  select b.id, b.messenger, left(p_key, 200), p_payload from public.messenger_bots b where b.id = p_bot
  on conflict (bot_id, update_key) do nothing;
  return found;
end;
$$;
revoke all on function public.messenger_inbox_add(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.messenger_inbox_add(uuid, text, jsonb) to service_role;

-- Аренда опроса бота (Telegram — getUpdates): один сервер за раз.
drop function if exists public.messenger_poll_lease(text, text);
create or replace function public.messenger_poll_lease(p_bot uuid, p_owner text)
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
   where id = p_bot and enabled and token_cipher is not null
     and (lease_until is null or lease_until < now() or lease_owner = p_owner)
  returning coalesce(poll_offset, 0) into v_offset;
  return v_offset;
end;
$$;
revoke all on function public.messenger_poll_lease(uuid, text) from public, anon, authenticated;
grant execute on function public.messenger_poll_lease(uuid, text) to service_role;

drop function if exists public.messenger_claim(integer);
CREATE OR REPLACE FUNCTION public.messenger_claim(p_limit integer DEFAULT 50)
 RETURNS TABLE(id bigint, bot_id uuid, messenger text, chat text, kind text, title text, body text, url text, silent boolean, attempts integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
      select d.id, a.bot_id, a.messenger, a.external_chat_id, d.kind, d.title, d.body, d.url, d.silent, d.attempts
        from public.messenger_deliveries d
        join public.messenger_accounts a on a.id = d.account_id
       where d.id = r.did;
  end loop;
end;
$function$;
revoke all on function public.messenger_claim(integer) from public, anon, authenticated;
grant execute on function public.messenger_claim(integer) to service_role;

-- Проверочное — только в боты личных уведомлений.
CREATE OR REPLACE FUNCTION public.messenger_test()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
    join public.messenger_bots b on b.id = a.bot_id and b.for_notifications
   where a.user_id = v_uid and b.enabled and b.token_cipher is not null;
  get diagnostics v_count = row_count;
  if v_count = 0 then
    raise exception 'messenger_not_linked' using errcode = '22023';
  end if;
  return v_count;
end;
$function$;

CREATE OR REPLACE FUNCTION public.messenger_housekeeping()
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  update public.messenger_deliveries
     set status = 'failed', error = coalesce(error, 'Не отправлено за сутки'), lease_until = null
   where status = 'pending' and created_at < now() - interval '1 day';
  delete from public.messenger_deliveries
   where (status = 'sent' and created_at < now() - interval '7 days')
      or created_at < now() - interval '30 days';
  delete from public.messenger_inbox
   where (status = 'done' and created_at < now() - interval '7 days')
      or created_at < now() - interval '30 days';
  update public.chat_bot_outbox
     set status = 'failed', error = coalesce(error, 'Не отправлено за сутки'), lease_until = null
   where status = 'pending' and created_at < now() - interval '1 day';
  delete from public.chat_bot_outbox
   where created_at < now() - case when status = 'done' then interval '90 days' else interval '30 days' end;
  delete from public.chat_bot_messages where created_at < now() - interval '365 days';
  delete from public.chat_bot_pending where created_at < now() - interval '2 days';
  delete from public.messenger_dialogs where expires_at < now();
  delete from public.messenger_link_tokens where expires_at < now();
$function$;

-- ---------------------------------------------------------------- чаты и уведомления

-- + via: сообщение пришло через бота Telegram или MAX.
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
$function$;

CREATE OR REPLACE FUNCTION public.notif_send_ex(p_user uuid, p_kind text, p_title text, p_body text, p_url text, p_actor uuid, p_group_key text, p_force_push boolean, p_feed boolean)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
  -- Сообщение чата, которое человек уже получает через чат-бота, — без копии.
  if not p_force_push and not v_watching
     and coalesce(current_setting('notif.skip_messenger', true), '') <> 'on'
     and public.notif_messenger_allowed(p_user, p_kind) then
    v_messenger := exists (
      select 1 from public.messenger_accounts a
        join public.messenger_bots b on b.id = a.bot_id and b.for_notifications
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
      join public.messenger_bots b on b.id = a.bot_id and b.for_notifications
     where a.user_id = p_user and a.blocked_at is null and b.enabled and b.token_cipher is not null;
  end if;
  return v_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.chat_notify_message(m chat_messages)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  c public.chat_chats;
  r record;
  v_author text := public.chat_display_name(m.author_id);
  v_preview text := public.chat_preview_text(m.body_text, m.attachments);
  v_url text := '/chats/' || m.chat_id || '?m=' || m.seq;
  v_reply_author uuid;
  v_name text;
  v_notify text;
  v_muted boolean;
  v_shared boolean;
  v_mentioned boolean;
  v_in_bot uuid[];
begin
  select * into c from public.chat_chats where id = m.chat_id;
  v_shared := c.kind in ('group', 'project', 'topic');
  v_name := case when c.kind = 'topic'
                 then coalesce((select g.title from public.chat_chats g where g.id = c.parent_id), 'Группа')
                      || ' › ' || c.title
                 else c.title end;
  if m.reply_to_seq is not null then
    select author_id into v_reply_author from public.chat_messages
     where chat_id = m.chat_id and seq = m.reply_to_seq;
  end if;
  -- Кому это сообщение придёт через чат-бота: в личный бот — без копии.
  if v_shared then
    v_in_bot := array(select t.user_id from public.chat_bot_targets(m.chat_id) t);
  end if;
  for r in
    select cm.user_id, cm.notify, cm.muted_until, pm.notify as parent_notify, pm.muted_until as parent_muted
      from public.chat_members cm
      left join public.chat_members pm on c.kind = 'topic' and pm.chat_id = c.parent_id and pm.user_id = cm.user_id
     where cm.chat_id = m.chat_id and cm.user_id is distinct from m.author_id
  loop
    -- Тема: строже из двух — уведомления темы и группы.
    v_notify := case when 'none' in (r.notify, coalesce(r.parent_notify, 'all')) then 'none'
                     when 'mentions' in (r.notify, coalesce(r.parent_notify, 'all')) then 'mentions'
                     else 'all' end;
    v_muted := (r.muted_until is not null and r.muted_until >= now())
               or (r.parent_muted is not null and r.parent_muted >= now());
    continue when v_notify = 'none';
    perform set_config('notif.skip_messenger',
      case when r.user_id = any (coalesce(v_in_bot, '{}'::uuid[])) then 'on' else '' end, true);
    v_mentioned := r.user_id = any (m.mentions) or m.mention_all;
    if v_mentioned or r.user_id = v_reply_author then
      -- Заголовок — кто и где, текст — что: «Вас упомянули» или «Ответ вам».
      perform public.notif_send_ex(r.user_id, 'chat.mention',
        v_author || case when v_shared and nullif(btrim(v_name), '') is not null
                         then ' · ' || v_name else '' end,
        case when v_mentioned then 'Вас упомянули' else 'Ответ вам' end
          || case when v_preview <> '' then ': ' || v_preview else '' end,
        v_url, m.author_id, 'chatmention:' || m.chat_id, false, true);
    elsif v_notify = 'all' and not v_muted then
      if c.kind = 'group' and coalesce((c.settings->>'channel')::boolean, false) then
        perform public.notif_send_ex(r.user_id, 'chat.channel', c.title, v_preview, v_url,
          m.author_id, 'chatchannel:' || m.chat_id, false, true);
      elsif c.kind = 'direct' then
        perform public.notif_send_ex(r.user_id, 'chat.direct', v_author, v_preview, v_url,
          m.author_id, 'chat:' || m.chat_id, false, false);
      elsif v_shared then
        perform public.notif_send_ex(r.user_id, 'chat.group', v_name, v_author || ': ' || v_preview,
          v_url, m.author_id, 'chat:' || m.chat_id, false, false);
      end if;
    end if;
  end loop;
  perform set_config('notif.skip_messenger', '', true);
end;
$function$;

comment on function public.messenger_status() is
  'Боты личных уведомлений, свои входы и чат-боты своих чатов (любому человеку портала).';
comment on function public.chat_bots_get(uuid) is
  'Боты Telegram и MAX группы или канала, вошёл ли в них вызывающий; админам чата — из чего выбрать.';
comment on function public.chat_bot_set(uuid, text, uuid) is
  'Выбрать бота Telegram или MAX для группы или канала; null — отключить (владелец и админы чата).';
comment on function public.chat_bot_members(uuid) is
  'Кто из участников чата вошёл в его ботов.';

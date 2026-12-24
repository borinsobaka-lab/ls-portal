-- ============================================================================
-- MCP портала — подключение ИИ-агентов сотрудника (решение владельца
-- 2026-12-24, MCP.md).
--
-- Сотрудник подключает к порталу своего ИИ-агента (Claude, ChatGPT, Claude
-- Code, Cursor, свой скрипт) по протоколу MCP. Агент работает от имени
-- сотрудника: сервер портала (`/api/mcp`) по токену подключения узнаёт
-- человека и ходит в базу его же правами (JWT на него, роль authenticated) —
-- RLS и проверки RPC те же, что у кнопок портала. Здесь — только учёт
-- подключений:
--
--  * право `mcp.use` «Подключает ИИ-агентов (MCP)» и `mcp_can_use`: человек
--    портала с типом «Управляющая компания», либо с этим правом, либо
--    суперадминистратор;
--  * `mcp_clients` — клиенты OAuth (выданный id при Dynamic Client
--    Registration или адрес Client ID Metadata Document и его копия);
--  * `mcp_auth_codes` — коды авторизации (5 минут, одноразовые, PKCE);
--  * `mcp_connections` — подключения сотрудника: клиент OAuth или ключ
--    доступа, открытые разделы, «только чтение» или «чтение и действия»;
--  * `mcp_tokens` — access / refresh / ключ: только SHA-256 (считает сервер
--    портала), срок, ротация refresh;
--  * `mcp_calls` — журнал вызовов инструментов (90 дней).
--
-- Все таблицы закрыты браузеру. Браузеру — свои подключения и журнал
-- (`mcp_status`, `mcp_connections_list`, `mcp_connection_update`,
-- `mcp_connection_revoke`, `mcp_calls_list`), суперадминистратору — все
-- (`mcp_admin_overview`, `mcp_admin_revoke`). Остальное — только service_role
-- (сервер портала после проверки вошедшего). Идемпотентно.
-- ============================================================================

-- ---------------------------------------------------------------- право

insert into public.access_permissions (key, block, label, hint, scope, levels, target, sort_order)
values ('mcp.use', 'admin', 'Подключает ИИ-агентов (MCP)',
        'Может подключить к порталу своего ИИ-агента: агент видит и делает то же, что сам человек. Сотрудникам управляющей компании доступно и без этого права',
        'network', '{on}', null, 348)
on conflict (key) do update set block = excluded.block, label = excluded.label, hint = excluded.hint,
  scope = excluded.scope, levels = excluded.levels, target = excluded.target, sort_order = excluded.sort_order;

-- Кому можно подключать агентов. Проверяется на каждом запросе агента:
-- заблокировали человека, сняли право — агент перестаёт работать сразу.
create or replace function public.mcp_can_use(p_uid uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    public.is_portal_user(p_uid)
    and (public.access_has_right(p_uid, 'mcp.use')
         or public.access_has_right(p_uid, 'portal.admin')
         or exists (select 1 from public.portal_users pu
                     where pu.user_id = p_uid and pu.user_type = 'hq' and pu.status = 'active')),
    false)
$$;
revoke all on function public.mcp_can_use(uuid) from public, anon, authenticated;
grant execute on function public.mcp_can_use(uuid) to service_role;

-- Разделы портала, которые открываются агенту (lib/mcp/sections.ts).
create or replace function public.mcp_sections()
returns text[]
language sql
immutable
as $$
  select array['tasks', 'chats', 'calendar', 'kb', 'academy', 'company', 'notifications', 'manage']
$$;

-- ---------------------------------------------------------------- таблицы

create table if not exists public.mcp_clients (
  id text primary key,
  kind text not null,
  name text not null,
  redirect_uris text[] not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  -- CIMD: когда документ скачан в последний раз.
  fetched_at timestamptz not null default now(),
  last_used_at timestamptz,
  constraint mcp_clients_kind_check check (kind in ('dcr', 'cimd')),
  constraint mcp_clients_id_check check (char_length(id) between 8 and 500),
  constraint mcp_clients_name_check check (char_length(name) between 1 and 200),
  constraint mcp_clients_redirects_check check (cardinality(redirect_uris) between 1 and 20)
);

create table if not exists public.mcp_connections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null,
  client_id text references public.mcp_clients (id) on delete set null,
  name text not null,
  -- Куда клиент возвращает человека после согласия (хост показываем в списке).
  redirect_host text,
  sections text[] not null,
  can_write boolean not null default true,
  -- «Инструменты по запросу»: агент получает не весь список, а поиск по нему
  -- (portal_tools_find / portal_tool_run) — для клиентов с малым окном.
  compact boolean not null default false,
  resource text,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  calls_count bigint not null default 0,
  -- Ключ доступа со сроком; у OAuth срок — у токенов.
  expires_at timestamptz,
  revoked_at timestamptz,
  revoked_by uuid references auth.users (id) on delete set null,
  constraint mcp_connections_kind_check check (kind in ('oauth', 'key')),
  constraint mcp_connections_name_check check (char_length(name) between 1 and 200),
  constraint mcp_connections_sections_check check (sections <@ public.mcp_sections())
);
create index if not exists mcp_connections_user_idx on public.mcp_connections (user_id, created_at desc);

create table if not exists public.mcp_auth_codes (
  code_hash text primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  client_id text not null references public.mcp_clients (id) on delete cascade,
  client_name text not null,
  redirect_uri text not null,
  code_challenge text not null,
  resource text,
  sections text[] not null,
  can_write boolean not null,
  compact boolean not null default false,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz,
  connection_id uuid references public.mcp_connections (id) on delete set null,
  constraint mcp_auth_codes_sections_check check (sections <@ public.mcp_sections())
);
create index if not exists mcp_auth_codes_expires_idx on public.mcp_auth_codes (expires_at);

create table if not exists public.mcp_tokens (
  hash text primary key,
  connection_id uuid not null references public.mcp_connections (id) on delete cascade,
  kind text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz,
  -- refresh: когда его обменяли на новую пару.
  replaced_at timestamptz,
  constraint mcp_tokens_kind_check check (kind in ('access', 'refresh', 'key'))
);
create index if not exists mcp_tokens_connection_idx on public.mcp_tokens (connection_id);
create index if not exists mcp_tokens_expires_idx on public.mcp_tokens (expires_at);

create table if not exists public.mcp_calls (
  id bigint generated always as identity primary key,
  connection_id uuid not null references public.mcp_connections (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  tool text not null,
  ok boolean not null,
  error text,
  ms integer not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists mcp_calls_user_idx on public.mcp_calls (user_id, id desc);
create index if not exists mcp_calls_connection_idx on public.mcp_calls (connection_id, id desc);
create index if not exists mcp_calls_created_idx on public.mcp_calls (created_at);

alter table public.mcp_clients enable row level security;
alter table public.mcp_connections enable row level security;
alter table public.mcp_auth_codes enable row level security;
alter table public.mcp_tokens enable row level security;
alter table public.mcp_calls enable row level security;
revoke all on public.mcp_clients, public.mcp_connections, public.mcp_auth_codes,
              public.mcp_tokens, public.mcp_calls from anon, authenticated;
grant select, insert, update, delete on public.mcp_clients, public.mcp_connections,
  public.mcp_auth_codes, public.mcp_tokens, public.mcp_calls to service_role;

-- ---------------------------------------------------------------- общее

create or replace function public.mcp_connection_json(c public.mcp_connections)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'id', c.id,
    'kind', c.kind,
    'name', c.name,
    'redirect_host', c.redirect_host,
    'sections', to_jsonb(c.sections),
    'can_write', c.can_write,
    'compact', c.compact,
    'created_at', c.created_at,
    'last_used_at', c.last_used_at,
    'calls_count', c.calls_count,
    'expires_at', coalesce(c.expires_at,
      (select max(t.expires_at) from public.mcp_tokens t
        where t.connection_id = c.id and t.kind = 'refresh' and t.replaced_at is null)),
    'active', c.revoked_at is null
              and (c.expires_at is null or c.expires_at > now())
              and exists (select 1 from public.mcp_tokens t
                           where t.connection_id = c.id and t.replaced_at is null
                             and (t.expires_at is null or t.expires_at > now()))
  )
$$;
revoke all on function public.mcp_connection_json(public.mcp_connections) from public, anon, authenticated;

-- Отключить подключение: токены стираются, строка остаётся в журнале.
create or replace function public.mcp_connection_close(p_id uuid, p_by uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.mcp_connections
     set revoked_at = coalesce(revoked_at, now()), revoked_by = coalesce(revoked_by, p_by)
   where id = p_id;
  delete from public.mcp_tokens where connection_id = p_id;
end;
$$;
revoke all on function public.mcp_connection_close(uuid, uuid) from public, anon, authenticated;

create or replace function public.mcp_check_sections(p_sections text[])
returns text[]
language plpgsql
immutable
as $$
declare
  v text[];
begin
  select coalesce(array_agg(distinct s order by s), '{}') into v
    from unnest(coalesce(p_sections, '{}')) s
   where s = any (public.mcp_sections());
  if cardinality(v) = 0 then
    raise exception 'mcp_no_sections' using errcode = '22023';
  end if;
  return v;
end;
$$;

-- ---------------------------------------------------------------- браузеру

-- Можно ли человеку подключать агентов и сколько у него живых подключений.
create or replace function public.mcp_status()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'allowed', public.mcp_can_use(auth.uid()),
    'connections', (select count(*) from public.mcp_connections c
                     where c.user_id = auth.uid() and c.revoked_at is null)
  )
$$;

-- Мои подключения: живые — первыми, отключённые — за последние 30 дней.
create or replace function public.mcp_connections_list()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(public.mcp_connection_json(c)
                            order by (c.revoked_at is null) desc, c.created_at desc), '[]'::jsonb)
    from public.mcp_connections c
   where c.user_id = auth.uid()
     and (c.revoked_at is null or c.revoked_at > now() - interval '30 days')
$$;

-- Разделы, режим и название своего подключения.
create or replace function public.mcp_connection_update(p_id uuid, p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.mcp_connections;
begin
  select * into c from public.mcp_connections
   where id = p_id and user_id = auth.uid() and revoked_at is null
     for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if p ? 'sections' then
    c.sections := public.mcp_check_sections(
      array(select jsonb_array_elements_text(p->'sections')));
  end if;
  if p ? 'can_write' then
    c.can_write := coalesce((p->>'can_write')::boolean, c.can_write);
  end if;
  if p ? 'compact' then
    c.compact := coalesce((p->>'compact')::boolean, c.compact);
  end if;
  if p ? 'name' and c.kind = 'key' then
    c.name := left(btrim(p->>'name'), 200);
    if c.name = '' then
      raise exception 'name_required' using errcode = '22023';
    end if;
  end if;
  update public.mcp_connections
     set sections = c.sections, can_write = c.can_write, compact = c.compact, name = c.name
   where id = p_id
  returning * into c;
  return public.mcp_connection_json(c);
end;
$$;

create or replace function public.mcp_connection_revoke(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (select 1 from public.mcp_connections
                  where id = p_id and user_id = auth.uid()) then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  perform public.mcp_connection_close(p_id, auth.uid());
end;
$$;

-- Журнал вызовов моих агентов: последние, раньше — по p_before (id строки).
create or replace function public.mcp_calls_list(
  p_connection uuid default null,
  p_before bigint default null,
  p_limit integer default 50
)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(to_jsonb(x) order by x.id desc), '[]'::jsonb)
    from (
      select l.id, l.connection_id, c.name as connection_name, l.tool, l.ok, l.error, l.ms,
             l.created_at
        from public.mcp_calls l
        join public.mcp_connections c on c.id = l.connection_id
       where l.user_id = auth.uid()
         and (p_connection is null or l.connection_id = p_connection)
         and (p_before is null or l.id < p_before)
       order by l.id desc
       limit least(greatest(coalesce(p_limit, 50), 1), 200)
    ) x
$$;

-- Все подключения сети — суперадминистратору.
create or replace function public.mcp_admin_overview()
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
    'connections', coalesce((
      select jsonb_agg(public.mcp_connection_json(c)
                       || jsonb_build_object(
                            'user_id', c.user_id,
                            'user_name', coalesce(nullif(btrim(p.full_name), ''), p.email, 'Без имени'),
                            'avatar_url', p.avatar_url,
                            'revoked_at', c.revoked_at,
                            'calls_7d', (select count(*) from public.mcp_calls l
                                          where l.connection_id = c.id
                                            and l.created_at > now() - interval '7 days'))
                       order by (c.revoked_at is null) desc, c.last_used_at desc nulls last,
                                c.created_at desc)
        from public.mcp_connections c
        left join public.profiles p on p.id = c.user_id
       where c.revoked_at is null or c.revoked_at > now() - interval '30 days'), '[]'::jsonb),
    'calls_7d', (select count(*) from public.mcp_calls
                  where created_at > now() - interval '7 days'),
    'errors_7d', (select count(*) from public.mcp_calls
                   where created_at > now() - interval '7 days' and not ok)
  );
end;
$$;

create or replace function public.mcp_admin_revoke(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not coalesce(public.access_has_right(auth.uid(), 'portal.admin'), false) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if not exists (select 1 from public.mcp_connections where id = p_id) then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  perform public.mcp_connection_close(p_id, auth.uid());
end;
$$;

-- ---------------------------------------------------------------- серверу

-- Клиент OAuth: регистрация (DCR) или копия документа клиента (CIMD).
create or replace function public.mcp_client_save(
  p_id text, p_kind text, p_name text, p_redirect_uris text[], p_metadata jsonb
)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.mcp_clients (id, kind, name, redirect_uris, metadata)
  values (p_id, p_kind, left(btrim(p_name), 200), p_redirect_uris, coalesce(p_metadata, '{}'::jsonb))
  on conflict (id) do update
    set name = excluded.name, redirect_uris = excluded.redirect_uris,
        metadata = excluded.metadata, fetched_at = now()
$$;

create or replace function public.mcp_client_get(p_id text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select to_jsonb(c) from public.mcp_clients c where c.id = p_id
$$;

-- Код авторизации: человек нажал «Разрешить» на странице согласия.
create or replace function public.mcp_code_create(
  p_user uuid, p_client text, p_redirect_uri text, p_challenge text, p_resource text,
  p_sections text[], p_can_write boolean, p_code_hash text, p_compact boolean default false
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_client public.mcp_clients;
begin
  if not public.mcp_can_use(p_user) then
    raise exception 'mcp_forbidden' using errcode = '42501';
  end if;
  select * into v_client from public.mcp_clients where id = p_client;
  if not found then
    raise exception 'mcp_unknown_client' using errcode = 'P0002';
  end if;
  insert into public.mcp_auth_codes
    (code_hash, user_id, client_id, client_name, redirect_uri, code_challenge, resource,
     sections, can_write, compact, expires_at)
  values
    (p_code_hash, p_user, p_client, v_client.name, p_redirect_uri, p_challenge, p_resource,
     public.mcp_check_sections(p_sections), coalesce(p_can_write, false),
     coalesce(p_compact, false), now() + interval '5 minutes');
  update public.mcp_clients set last_used_at = now() where id = p_client;
end;
$$;

-- Забрать код: одноразовый. Повторное предъявление уже обменянного кода
-- отключает выданное по нему подключение (код утёк).
create or replace function public.mcp_code_take(p_code_hash text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.mcp_auth_codes;
begin
  select * into v from public.mcp_auth_codes where code_hash = p_code_hash for update;
  if not found then
    return null;
  end if;
  if v.used_at is not null then
    if v.connection_id is not null then
      perform public.mcp_connection_close(v.connection_id, null);
    end if;
    return null;
  end if;
  update public.mcp_auth_codes set used_at = now() where code_hash = p_code_hash;
  if v.expires_at <= now() then
    return null;
  end if;
  return to_jsonb(v);
end;
$$;

-- Подключение по коду и первая пара токенов.
create or replace function public.mcp_connection_create(
  p_code_hash text, p_access_hash text, p_refresh_hash text,
  p_access_seconds integer, p_refresh_seconds integer
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.mcp_auth_codes;
  c public.mcp_connections;
begin
  select * into v from public.mcp_auth_codes
   where code_hash = p_code_hash and used_at is not null and connection_id is null
     for update;
  if not found then
    raise exception 'mcp_bad_code' using errcode = '22023';
  end if;
  if not public.mcp_can_use(v.user_id) then
    raise exception 'mcp_forbidden' using errcode = '42501';
  end if;
  insert into public.mcp_connections
    (user_id, kind, client_id, name, redirect_host, sections, can_write, compact, resource)
  values
    (v.user_id, 'oauth', v.client_id, v.client_name,
     substring(v.redirect_uri from '^[a-z][a-z0-9+.-]*://([^/?#]+)'),
     v.sections, v.can_write, v.compact, v.resource)
  returning * into c;
  update public.mcp_auth_codes set connection_id = c.id where code_hash = p_code_hash;
  insert into public.mcp_tokens (hash, connection_id, kind, expires_at) values
    (p_access_hash, c.id, 'access', now() + make_interval(secs => p_access_seconds)),
    (p_refresh_hash, c.id, 'refresh', now() + make_interval(secs => p_refresh_seconds));
  perform public.notif_send(
    v.user_id, 'portal.agent', 'К вашему аккаунту подключён ИИ-агент',
    c.name || case when c.can_write then ' — чтение и действия' else ' — только чтение' end
      || '. Не вы? Отключите его в «ИИ-агентах».',
    '/agents', null, 'mcp:' || c.id::text);
  return jsonb_build_object('connection_id', c.id, 'user_id', c.user_id,
                            'sections', to_jsonb(c.sections), 'can_write', c.can_write);
end;
$$;

-- Обновление токенов: refresh одноразовый (ротация). Предъявили уже
-- обменянный позже чем через минуту — подключение отключается (токен утёк);
-- в первую минуту — просто отказ (клиент повторил запрос после сбоя сети).
create or replace function public.mcp_refresh_take(
  p_refresh_hash text, p_client text, p_access_hash text, p_new_refresh_hash text,
  p_access_seconds integer, p_refresh_seconds integer
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  t public.mcp_tokens;
  c public.mcp_connections;
begin
  select * into t from public.mcp_tokens
   where hash = p_refresh_hash and kind = 'refresh' for update;
  if not found then
    return null;
  end if;
  select * into c from public.mcp_connections where id = t.connection_id for update;
  if c.revoked_at is not null or c.client_id is distinct from p_client then
    return null;
  end if;
  if t.replaced_at is not null then
    if t.replaced_at < now() - interval '1 minute' then
      perform public.mcp_connection_close(c.id, null);
    end if;
    return null;
  end if;
  if t.expires_at <= now() or not public.mcp_can_use(c.user_id) then
    return null;
  end if;
  update public.mcp_tokens set replaced_at = now() where hash = p_refresh_hash;
  delete from public.mcp_tokens
   where connection_id = c.id and kind = 'access';
  insert into public.mcp_tokens (hash, connection_id, kind, expires_at) values
    (p_access_hash, c.id, 'access', now() + make_interval(secs => p_access_seconds)),
    (p_new_refresh_hash, c.id, 'refresh', now() + make_interval(secs => p_refresh_seconds));
  return jsonb_build_object('connection_id', c.id, 'user_id', c.user_id,
                            'sections', to_jsonb(c.sections), 'can_write', c.can_write);
end;
$$;

-- Ключ доступа: подключение без OAuth (заголовок Authorization).
create or replace function public.mcp_key_create(
  p_user uuid, p_name text, p_sections text[], p_can_write boolean, p_hash text,
  p_expires_at timestamptz, p_compact boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.mcp_connections;
  v_name text := left(btrim(coalesce(p_name, '')), 200);
begin
  if not public.mcp_can_use(p_user) then
    raise exception 'mcp_forbidden' using errcode = '42501';
  end if;
  if v_name = '' then
    raise exception 'name_required' using errcode = '22023';
  end if;
  if p_expires_at is not null and p_expires_at <= now() then
    raise exception 'bad_expiry' using errcode = '22023';
  end if;
  if (select count(*) from public.mcp_connections
       where user_id = p_user and revoked_at is null) >= 30 then
    raise exception 'mcp_too_many' using errcode = '54000';
  end if;
  insert into public.mcp_connections
    (user_id, kind, name, sections, can_write, compact, expires_at)
  values (p_user, 'key', v_name, public.mcp_check_sections(p_sections),
          coalesce(p_can_write, false), coalesce(p_compact, false), p_expires_at)
  returning * into c;
  insert into public.mcp_tokens (hash, connection_id, kind, expires_at)
  values (p_hash, c.id, 'key', p_expires_at);
  return public.mcp_connection_json(c);
end;
$$;

-- Проверка токена запроса агента: чей, что открыто. null — токен не годится.
create or replace function public.mcp_token_check(p_hash text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  t public.mcp_tokens;
  c public.mcp_connections;
begin
  select * into t from public.mcp_tokens
   where hash = p_hash and kind in ('access', 'key');
  if not found or (t.expires_at is not null and t.expires_at <= now()) then
    return null;
  end if;
  select * into c from public.mcp_connections where id = t.connection_id;
  if c.revoked_at is not null or (c.expires_at is not null and c.expires_at <= now()) then
    return null;
  end if;
  if not public.mcp_can_use(c.user_id) then
    return null;
  end if;
  if c.last_used_at is null or c.last_used_at < now() - interval '1 minute' then
    update public.mcp_connections set last_used_at = now() where id = c.id;
  end if;
  return jsonb_build_object('connection_id', c.id, 'user_id', c.user_id, 'kind', c.kind,
                            'name', c.name, 'sections', to_jsonb(c.sections),
                            'can_write', c.can_write, 'compact', c.compact,
                            'resource', c.resource);
end;
$$;

-- Отзыв токена клиентом (RFC 7009): отключает всё подключение.
create or replace function public.mcp_token_revoke(p_hash text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_connection uuid;
begin
  select connection_id into v_connection from public.mcp_tokens where hash = p_hash;
  if v_connection is not null then
    perform public.mcp_connection_close(v_connection, null);
  end if;
end;
$$;

create or replace function public.mcp_call_log(
  p_connection uuid, p_user uuid, p_tool text, p_ok boolean, p_error text, p_ms integer
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.mcp_calls (connection_id, user_id, tool, ok, error, ms)
  values (p_connection, p_user, left(p_tool, 100), p_ok, left(p_error, 500), greatest(coalesce(p_ms, 0), 0));
  update public.mcp_connections set calls_count = calls_count + 1 where id = p_connection;
end;
$$;

-- Уборка (сервер портала раз в сутки): просроченные коды и токены, журнал
-- старше 90 дней, отключённые подключения старше 90 дней, подключения OAuth
-- без живых токенов дольше 30 дней, клиенты DCR без подключений и кодов.
create or replace function public.mcp_housekeeping()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  delete from public.mcp_auth_codes where expires_at < now() - interval '1 day';
  delete from public.mcp_tokens
   where (expires_at is not null and expires_at < now() - interval '1 day')
      or (replaced_at is not null and replaced_at < now() - interval '7 days');
  delete from public.mcp_calls where created_at < now() - interval '90 days';
  get diagnostics v_count = row_count;
  delete from public.mcp_connections where revoked_at < now() - interval '90 days';
  update public.mcp_connections c
     set revoked_at = now()
   where c.revoked_at is null
     and c.created_at < now() - interval '30 days'
     and ((c.kind = 'key' and c.expires_at is not null and c.expires_at < now() - interval '30 days')
          or (c.kind = 'oauth' and not exists (
                select 1 from public.mcp_tokens t
                 where t.connection_id = c.id and t.replaced_at is null
                   and (t.expires_at is null or t.expires_at > now() - interval '30 days'))));
  delete from public.mcp_clients cl
   where cl.kind = 'dcr'
     and cl.created_at < now() - interval '1 day'
     and not exists (select 1 from public.mcp_connections c where c.client_id = cl.id)
     and not exists (select 1 from public.mcp_auth_codes a where a.client_id = cl.id);
  return v_count;
end;
$$;

-- ---------------------------------------------------------------- права на функции

revoke all on function public.mcp_sections() from public, anon;
grant execute on function public.mcp_sections() to authenticated, service_role;
revoke all on function public.mcp_check_sections(text[]) from public, anon, authenticated;
grant execute on function public.mcp_check_sections(text[]) to service_role;

revoke all on function public.mcp_status() from public, anon;
revoke all on function public.mcp_connections_list() from public, anon;
revoke all on function public.mcp_connection_update(uuid, jsonb) from public, anon;
revoke all on function public.mcp_connection_revoke(uuid) from public, anon;
revoke all on function public.mcp_calls_list(uuid, bigint, integer) from public, anon;
revoke all on function public.mcp_admin_overview() from public, anon;
revoke all on function public.mcp_admin_revoke(uuid) from public, anon;
grant execute on function public.mcp_status() to authenticated;
grant execute on function public.mcp_connections_list() to authenticated;
grant execute on function public.mcp_connection_update(uuid, jsonb) to authenticated;
grant execute on function public.mcp_connection_revoke(uuid) to authenticated;
grant execute on function public.mcp_calls_list(uuid, bigint, integer) to authenticated;
grant execute on function public.mcp_admin_overview() to authenticated;
grant execute on function public.mcp_admin_revoke(uuid) to authenticated;

revoke all on function public.mcp_client_save(text, text, text, text[], jsonb) from public, anon, authenticated;
revoke all on function public.mcp_client_get(text) from public, anon, authenticated;
revoke all on function public.mcp_code_create(uuid, text, text, text, text, text[], boolean, text, boolean) from public, anon, authenticated;
revoke all on function public.mcp_code_take(text) from public, anon, authenticated;
revoke all on function public.mcp_connection_create(text, text, text, integer, integer) from public, anon, authenticated;
revoke all on function public.mcp_refresh_take(text, text, text, text, integer, integer) from public, anon, authenticated;
revoke all on function public.mcp_key_create(uuid, text, text[], boolean, text, timestamptz, boolean) from public, anon, authenticated;
revoke all on function public.mcp_token_check(text) from public, anon, authenticated;
revoke all on function public.mcp_token_revoke(text) from public, anon, authenticated;
revoke all on function public.mcp_call_log(uuid, uuid, text, boolean, text, integer) from public, anon, authenticated;
revoke all on function public.mcp_housekeeping() from public, anon, authenticated;
grant execute on function public.mcp_client_save(text, text, text, text[], jsonb) to service_role;
grant execute on function public.mcp_client_get(text) to service_role;
grant execute on function public.mcp_code_create(uuid, text, text, text, text, text[], boolean, text, boolean) to service_role;
grant execute on function public.mcp_code_take(text) to service_role;
grant execute on function public.mcp_connection_create(text, text, text, integer, integer) to service_role;
grant execute on function public.mcp_refresh_take(text, text, text, text, integer, integer) to service_role;
grant execute on function public.mcp_key_create(uuid, text, text[], boolean, text, timestamptz, boolean) to service_role;
grant execute on function public.mcp_token_check(text) to service_role;
grant execute on function public.mcp_token_revoke(text) to service_role;
grant execute on function public.mcp_call_log(uuid, uuid, text, boolean, text, integer) to service_role;
grant execute on function public.mcp_housekeeping() to service_role;

comment on function public.mcp_status() is
  'MCP: можно ли вызывающему подключать ИИ-агентов и сколько у него подключений';
comment on function public.mcp_connections_list() is
  'MCP: подключения ИИ-агентов вызывающего (разделы, режим, когда пользовались)';
comment on function public.mcp_calls_list(uuid, bigint, integer) is
  'MCP: журнал вызовов инструментов агентами вызывающего, постранично';

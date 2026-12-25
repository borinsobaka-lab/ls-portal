-- ============================================================================
-- MCP портала: правки по аудиту 2026-12-24 (MCP.md, «Аудит») — общее.
--
--  * `mcp_request_connection()` / `mcp_request()` — запрос сделал ИИ-агент
--    (сервер MCP кладёт id подключения в токен сотрудника, claim
--    `mcp_connection`). По нему функции разделов не считают действие агента
--    «человек посмотрел» (не гасят счётчики) и журналы помечают агента;
--  * журнал вызовов `mcp_calls.subject` — над чем было действие (id и
--    короткие значения параметров, без текстов): `mcp_call_log` с
--    `p_subject`, `mcp_calls_list` его отдаёт;
--  * журнал «Пользователей и ролей»: действие агента — с `details.agent`
--    (id подключения);
--  * повторное подключение того же клиента заменяет прежнее (раньше
--    копились), живых подключений у человека — не больше 30 (как у ключей).
--
-- Идемпотентно.
-- ============================================================================

create or replace function public.mcp_request_connection()
returns uuid
language plpgsql
stable
as $$
declare
  v text := nullif(coalesce(auth.jwt(), '{}'::jsonb)->>'mcp_connection', '');
begin
  if v is null then
    return null;
  end if;
  return v::uuid;
exception when others then
  return null;
end;
$$;

create or replace function public.mcp_request()
returns boolean
language sql
stable
as $$
  select public.mcp_request_connection() is not null
$$;

revoke all on function public.mcp_request_connection() from public, anon;
revoke all on function public.mcp_request() from public, anon;
grant execute on function public.mcp_request_connection() to authenticated, service_role;
grant execute on function public.mcp_request() to authenticated, service_role;

comment on function public.mcp_request() is
  'MCP: текущий запрос сделал ИИ-агент сотрудника (claim mcp_connection в токене)';

-- ---------------------------------------------------------------- журнал вызовов

alter table public.mcp_calls add column if not exists subject text;

drop function if exists public.mcp_call_log(uuid, uuid, text, boolean, text, integer);
create or replace function public.mcp_call_log(
  p_connection uuid, p_user uuid, p_tool text, p_ok boolean, p_error text, p_ms integer,
  p_subject text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.mcp_calls (connection_id, user_id, tool, ok, error, ms, subject)
  values (p_connection, p_user, left(p_tool, 100), p_ok, left(p_error, 500),
          greatest(coalesce(p_ms, 0), 0), nullif(left(p_subject, 500), ''));
  update public.mcp_connections set calls_count = calls_count + 1 where id = p_connection;
end;
$$;
revoke all on function public.mcp_call_log(uuid, uuid, text, boolean, text, integer, text)
  from public, anon, authenticated;
grant execute on function public.mcp_call_log(uuid, uuid, text, boolean, text, integer, text)
  to service_role;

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
             l.subject, l.created_at
        from public.mcp_calls l
        join public.mcp_connections c on c.id = l.connection_id
       where l.user_id = auth.uid()
         and (p_connection is null or l.connection_id = p_connection)
         and (p_before is null or l.id < p_before)
       order by l.id desc
       limit least(greatest(coalesce(p_limit, 50), 1), 200)
    ) x
$$;

-- ---------------------------------------------------------------- журнал ролей

create or replace function public.access_log_add(
  _action text, _summary text, _target_user uuid default null, _target_role uuid default null,
  _details jsonb default '{}'::jsonb
)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.access_log (actor_id, action, target_user, target_role, summary, details)
  values (auth.uid(), _action, _target_user, _target_role, _summary,
          coalesce(_details, '{}')
          || case when public.mcp_request()
                  then jsonb_build_object('agent', public.mcp_request_connection())
                  else '{}'::jsonb end)
$$;

-- ---------------------------------------------------------------- подключения OAuth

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
  v_host text;
  r record;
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
  v_host := substring(v.redirect_uri from '^[a-z][a-z0-9+.-]*://([^/?#]+)');
  -- Тот же клиент подключён заново — прежнее подключение заменяется.
  for r in
    select id from public.mcp_connections
     where user_id = v.user_id and kind = 'oauth' and revoked_at is null
       and client_id = v.client_id and redirect_host is not distinct from v_host
  loop
    perform public.mcp_connection_close(r.id, v.user_id);
  end loop;
  if (select count(*) from public.mcp_connections
       where user_id = v.user_id and revoked_at is null) >= 30 then
    raise exception 'mcp_too_many' using errcode = '54000';
  end if;
  insert into public.mcp_connections
    (user_id, kind, client_id, name, redirect_host, sections, can_write, compact, resource)
  values
    (v.user_id, 'oauth', v.client_id, v.client_name, v_host,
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

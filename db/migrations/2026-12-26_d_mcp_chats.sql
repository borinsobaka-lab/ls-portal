-- ============================================================================
-- MCP портала: правки по аудиту 2026-12-24 — «Чаты» и «Компания».
--
--  * Отправка агентом не гасит непрочитанное. `chat_send`, `chat_forward_one`
--    и служебная строка (`chat_system_message`: «добавил(а)», «переименовал(а)»)
--    ставили отправителю «прочитано до своего сообщения» — у портала это верно
--    (человек смотрит в чат), у ИИ-агента нет: сотрудник терял счётчик
--    сообщений, которых сам не видел. Теперь отметку ставит
--    `chat_sender_read`: запрос агента (`mcp_request()`) двигает её, только
--    когда между прежней отметкой и новым сообщением нет чужих непрочитанных
--    (своё сообщение непрочитанным себе не становится). То же — отложенное,
--    которое поставил агент: `chat_scheduled.via_agent`, доставка помечает
--    отправку (`chat.via_agent`).
--  * `chat_brief(p_chat)` — один чат вызывающего без счётчиков: инструментам
--    агента незачем грузить весь `chat_list` ради названия и роли.
--  * `company_people_find` — поиск по справочнику людей страницей: те же
--    строки и та же видимость, что у `company_people` (обёртка над ней).
--
-- Идемпотентно.
-- ============================================================================

alter table public.chat_scheduled add column if not exists via_agent boolean not null default false;
comment on column public.chat_scheduled.via_agent is
  'Отложил ИИ-агент сотрудника (MCP): отправка не отмечает чат прочитанным';

-- ---------------------------------------------------------------- «прочитано» отправителя

create or replace function public.chat_sender_read(p_chat uuid, p_user uuid, p_seq bigint)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if public.mcp_request() or coalesce(current_setting('chat.via_agent', true), '') = 'on' then
    -- Агент: чужое непрочитанное остаётся непрочитанным.
    update public.chat_members cm set last_read_seq = p_seq
     where cm.chat_id = p_chat and cm.user_id = p_user and cm.last_read_seq < p_seq
       and not exists (
         select 1 from public.chat_messages x
          where x.chat_id = p_chat and x.seq > cm.last_read_seq and x.seq < p_seq
            and x.author_id is distinct from p_user and x.deleted_at is null);
  else
    update public.chat_members set last_read_seq = p_seq
     where chat_id = p_chat and user_id = p_user;
  end if;
end;
$$;
revoke all on function public.chat_sender_read(uuid, uuid, bigint) from public, anon, authenticated;
grant execute on function public.chat_sender_read(uuid, uuid, bigint) to service_role;
comment on function public.chat_sender_read(uuid, uuid, bigint) is
  'Чаты: «прочитано до своего сообщения» отправителю; запрос ИИ-агента чужое непрочитанное не гасит (внутренняя)';

create or replace function public.chat_send(p_chat uuid, p_content jsonb, p_text text, p_reply_to bigint default null::bigint, p_attachments jsonb default '[]'::jsonb, p_client_id uuid default null::uuid)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_uid uuid := public.chat_require_portal();
  v_role text := public.chat_role(p_chat, v_uid);
  c public.chat_chats;
  m public.chat_messages;
  v_text text := btrim(coalesce(p_text, ''));
  v_files jsonb;
  v_ids text[];
  v_mentions uuid[];
  v_all boolean;
begin
  if v_role is null then
    raise exception 'chat_forbidden' using errcode = '42501';
  end if;
  if p_client_id is not null then
    select * into m from public.chat_messages where chat_id = p_chat and client_id = p_client_id;
    if found then
      return public.chat_message_json(m, v_uid);
    end if;
  end if;
  select * into c from public.chat_chats where id = p_chat for update;
  if c.kind = 'group' and coalesce(c.settings->>'post', 'all') = 'admins' and v_role = 'member' then
    raise exception 'chat_post_admins_only' using errcode = '42501';
  end if;
  v_files := public.chat_check_attachments(p_chat, p_attachments);
  if v_text = '' and jsonb_array_length(v_files) = 0 then
    raise exception 'chat_message_empty' using errcode = '22023';
  end if;
  if char_length(v_text) > 10000 or pg_column_size(p_content) > 200000 then
    raise exception 'chat_message_too_long' using errcode = '22023';
  end if;
  v_ids := public.chat_content_mentions(p_content);
  v_all := 'all' = any (v_ids) and c.kind = 'group' and v_role in ('owner', 'admin');
  select coalesce(array_agg(cm.user_id), '{}') into v_mentions
    from public.chat_members cm
   where cm.chat_id = p_chat and cm.user_id::text = any (v_ids);

  insert into public.chat_messages (chat_id, seq, author_id, content, body_text, reply_to_seq,
                                    mentions, mention_all, attachments, client_id)
  values (p_chat, c.last_seq + 1, v_uid, p_content, v_text,
          case when p_reply_to is not null and exists (
                 select 1 from public.chat_messages r where r.chat_id = p_chat and r.seq = p_reply_to)
               then p_reply_to end,
          v_mentions, v_all, v_files, p_client_id)
  returning * into m;

  update public.chat_chats
     set last_seq = m.seq,
         last_message = jsonb_build_object('seq', m.seq, 'author_id', v_uid, 'kind', 'text',
                                           'text', public.chat_preview_text(v_text, v_files)),
         last_message_at = m.created_at,
         updated_at = now()
   where id = p_chat;
  perform public.chat_sender_read(p_chat, v_uid, m.seq);

  perform public.chat_notify_message(m);
  perform public.chat_broadcast(p_chat, jsonb_build_object('type', 'message', 'seq', m.seq));
  return public.chat_message_json(m, v_uid);
end;
$function$;

create or replace function public.chat_forward_one(p_to uuid, p_uid uuid, p_message uuid)
 returns void
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  src public.chat_messages;
  c public.chat_chats;
  m public.chat_messages;
begin
  select * into src from public.chat_messages where id = p_message;
  select * into c from public.chat_chats where id = p_to for update;
  if c.kind = 'group' and coalesce(c.settings->>'post', 'all') = 'admins'
     and public.chat_role(p_to, p_uid) = 'member' then
    raise exception 'chat_post_admins_only' using errcode = '42501';
  end if;
  insert into public.chat_messages (chat_id, seq, author_id, content, body_text, forward, attachments)
  values (p_to, c.last_seq + 1, p_uid, src.content, src.body_text,
          coalesce(src.forward, jsonb_build_object('chat_id', src.chat_id, 'seq', src.seq,
                                                   'author_id', src.author_id,
                                                   'created_at', src.created_at)),
          src.attachments)
  returning * into m;
  update public.chat_chats
     set last_seq = m.seq,
         last_message = jsonb_build_object('seq', m.seq, 'author_id', p_uid, 'kind', 'text',
                                           'text', public.chat_preview_text(m.body_text, m.attachments),
                                           'forward', true),
         last_message_at = m.created_at, updated_at = now()
   where id = p_to;
  perform public.chat_sender_read(p_to, p_uid, m.seq);
  perform public.chat_notify_message(m);
  perform public.chat_broadcast(p_to, jsonb_build_object('type', 'message', 'seq', m.seq));
end;
$function$;

create or replace function public.chat_system_message(p_chat uuid, p_actor uuid, p_system jsonb)
 returns void
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_seq bigint;
begin
  update public.chat_chats set last_seq = last_seq + 1 where id = p_chat
  returning last_seq into v_seq;
  insert into public.chat_messages (chat_id, seq, author_id, kind, content, body_text)
  values (p_chat, v_seq, p_actor, 'system', jsonb_build_object('system', p_system), '');
  update public.chat_chats
     set last_message = jsonb_build_object('seq', v_seq, 'author_id', p_actor, 'kind', 'system',
                                           'system', p_system, 'text', ''),
         last_message_at = now(), updated_at = now()
   where id = p_chat;
  perform public.chat_sender_read(p_chat, p_actor, v_seq);
end;
$function$;

-- ---------------------------------------------------------------- отложенные

create or replace function public.chat_schedule(p_chat uuid, p_content jsonb, p_text text, p_send_at timestamp with time zone, p_reply_to bigint default null::bigint, p_attachments jsonb default '[]'::jsonb)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_uid uuid := public.chat_require_portal();
  v_text text := btrim(coalesce(p_text, ''));
  v_files jsonb;
  s public.chat_scheduled;
begin
  perform public.chat_can_post(p_chat, v_uid);
  perform public.chat_schedule_check_time(p_send_at);
  v_files := public.chat_check_attachments(p_chat, p_attachments);
  if v_text = '' and jsonb_array_length(v_files) = 0 then
    raise exception 'chat_message_empty' using errcode = '22023';
  end if;
  if char_length(v_text) > 10000 or pg_column_size(p_content) > 200000 then
    raise exception 'chat_message_too_long' using errcode = '22023';
  end if;
  if (select count(*) from public.chat_scheduled where author_id = v_uid) >= 100 then
    raise exception 'chat_schedule_too_many' using errcode = '22023';
  end if;
  insert into public.chat_scheduled (chat_id, author_id, content, body_text, reply_to_seq,
                                     attachments, send_at, via_agent)
  values (p_chat, v_uid, p_content, v_text, p_reply_to, v_files, p_send_at, public.mcp_request())
  returning * into s;
  return public.chat_scheduled_json(s);
end;
$function$;

create or replace function public.chat_scheduled_deliver(p_id uuid, p_notify boolean default true)
 returns boolean
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  s public.chat_scheduled;
  v_prev text := current_setting('request.jwt.claim.sub', true);
  v_err text;
begin
  select * into s from public.chat_scheduled where id = p_id for update skip locked;
  if not found then
    return false;
  end if;
  perform set_config('request.jwt.claim.sub', s.author_id::text, true);
  -- Отложил агент — отправка, как и его обычная, чужое непрочитанное не гасит.
  perform set_config('chat.via_agent', case when s.via_agent then 'on' else 'off' end, true);
  begin
    perform public.chat_send(s.chat_id, s.content, s.body_text, s.reply_to_seq, s.attachments, s.id);
    perform set_config('request.jwt.claim.sub', coalesce(v_prev, ''), true);
    perform set_config('chat.via_agent', 'off', true);
    delete from public.chat_scheduled where id = s.id;
    return true;
  exception when others then
    v_err := sqlerrm;
  end;
  perform set_config('request.jwt.claim.sub', coalesce(v_prev, ''), true);
  perform set_config('chat.via_agent', 'off', true);
  update public.chat_scheduled
     set status = 'failed', error = left(v_err, 200), updated_at = now()
   where id = s.id;
  if p_notify then
    perform public.notif_send_ex(s.author_id, 'chat.scheduled', 'Отложенное сообщение не отправлено',
      public.chat_preview_text(s.body_text, s.attachments),
      '/chats/' || s.chat_id || '?scheduled=1', null, 'chatscheduled:' || s.chat_id, false, true);
  end if;
  return false;
end;
$function$;

-- ---------------------------------------------------------------- один чат

create or replace function public.chat_brief(p_chat uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  res jsonb;
begin
  if v_uid is null or public.chat_role(p_chat, v_uid) is null then
    raise exception 'chat_forbidden' using errcode = '42501';
  end if;
  select jsonb_build_object(
           'id', c.id, 'kind', c.kind, 'title', c.title, 'description', c.description,
           'settings', c.settings,
           'peer_id', case when c.kind = 'direct' then (
             select o.user_id from public.chat_members o
              where o.chat_id = c.id and o.user_id <> v_uid limit 1) end,
           'parent_id', c.parent_id,
           'parent_title', (select g.title from public.chat_chats g where g.id = c.parent_id),
           'member_count', (select count(*)::int from public.chat_members x where x.chat_id = c.id),
           'my_role', cm.role, 'notify', cm.notify, 'muted_until', cm.muted_until,
           'pinned_at', cm.pinned_at,
           'last_seq', c.last_seq, 'last_read_seq', cm.last_read_seq,
           'created_at', c.created_at, 'created_by', c.created_by)
    into res
    from public.chat_members cm
    join public.chat_chats c on c.id = cm.chat_id
   where cm.chat_id = p_chat and cm.user_id = v_uid;
  return res;
end;
$$;
revoke all on function public.chat_brief(uuid) from public, anon;
grant execute on function public.chat_brief(uuid) to authenticated, service_role;
comment on function public.chat_brief(uuid) is
  'Чаты: один чат вызывающего без счётчиков — вид, название (у темы — и группы), собеседник, настройки, своя роль и уведомления, last_seq и last_read_seq. Только участнику чата';

-- ---------------------------------------------------------------- поиск людей

create or replace function public.company_people_find(
  p_query text default null, p_limit integer default 20, p_offset integer default 0
)
returns jsonb
language sql
stable
set search_path = public
as $$
  with words as (
    select array(select w from regexp_split_to_table(
                   replace(lower(btrim(coalesce(p_query, ''))), 'ё', 'е'), '\s+') w
                  where w <> '') as list
  ),
  found as (
    select cp.*
      from public.company_people() cp, words
     where not exists (
       select 1 from unnest(words.list) w
        where position(w in replace(lower(concat_ws(' ',
                cp.full_name, cp.position_name, cp.email,
                (select string_agg(u->>'name', ' ') from jsonb_array_elements(cp.units) u),
                array_to_string(cp.cities, ' '),
                (select string_agg(c->>'name', ' ') from jsonb_array_elements(cp.clubs) c))), 'ё', 'е')) = 0)
  )
  select jsonb_build_object(
    'total', (select count(*) from found),
    'people', coalesce((
      select jsonb_agg(jsonb_build_object(
               'user_id', p.user_id, 'full_name', p.full_name, 'email', p.email, 'phone', p.phone,
               'user_type', p.user_type, 'position_name', p.position_name, 'units', p.units,
               'clubs', p.clubs, 'cities', p.cities, 'last_seen_at', p.last_seen_at,
               'visible', p.visible, 'can_message', p.can_message, 'can_task', p.can_task,
               'can_meet', p.can_meet) order by p.ord)
        from (select f.*, row_number() over (order by lower(f.full_name), f.user_id) as ord
                from found f
               order by lower(f.full_name), f.user_id
               limit greatest(1, least(coalesce(p_limit, 20), 100))
              offset greatest(coalesce(p_offset, 0), 0)) p), '[]'::jsonb))
$$;
revoke all on function public.company_people_find(text, integer, integer) from public, anon;
grant execute on function public.company_people_find(text, integer, integer) to authenticated;
comment on function public.company_people_find(text, integer, integer) is
  'Компания: поиск людей портала страницей — все слова запроса в имени, должности, почте, подразделениях, городах или клубах; строки и видимость — как у company_people (обёртка над ней, права проверяет она). Ответ: total и people';

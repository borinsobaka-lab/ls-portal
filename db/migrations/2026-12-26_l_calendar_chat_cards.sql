-- ============================================================================
-- «Календарь» → «Чаты»: приглашение на встречу — ещё и личным сообщением
-- (решение владельца 2026-12-25). Каждому новому участнику от того, кто его
-- позвал, приходит сообщение с карточкой встречи: название, когда, повтор,
-- звонок, участники, описание и кнопка «Открыть встречу» (тот же адрес, что у
-- уведомления, — `cal_url`).
--
-- Карточка — `chat_messages.cal_event_id` (без внешнего ключа: удалённая
-- встреча остаётся в переписке отменённой) и снимок `cal_event_card`. Пока
-- встреча есть и читающий её видит, карточка — с действующими данными
-- (перенесли — время новое); отменена или больше не видна — по снимку.
--
-- Отдельного пуша о таком сообщении нет: в ту же секунду уходит «Приглашение»
-- (`cal.invite`: пуш, почта, Telegram и MAX) — второй был бы копией.
-- Кому человек не может писать («Кому можно», закрытая переписка), сообщение
-- не уходит — остаётся приглашение уведомлением.
--
-- Актуальные определения cal_event_save, chat_message_json,
-- chat_messages_deleted_au — здесь. Идемпотентно.
-- ============================================================================

alter table public.chat_messages add column if not exists cal_event_id uuid;
alter table public.chat_messages add column if not exists cal_event_card jsonb;
create index if not exists chat_messages_cal_event_idx
  on public.chat_messages (cal_event_id) where cal_event_id is not null;

-- ---- Карточка -----------------------------------------------------------------------

create or replace function public.cal_event_card_snapshot(e public.cal_events)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'title', e.title,
    'start', e.starts_at,
    'end', e.ends_at,
    'all_day', e.all_day,
    'day_from', (e.starts_at at time zone e.tz)::date,
    'day_to', case when e.all_day then ((e.ends_at at time zone e.tz) - interval '1 minute')::date
                   else (e.ends_at at time zone e.tz)::date end,
    'rrule', e.rrule)
$$;

create or replace function public.cal_event_card(p_event uuid, p_snapshot jsonb, p_viewer uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  e public.cal_events;
begin
  select * into e from public.cal_events where id = p_event;
  if e.id is null then
    return coalesce(p_snapshot, '{}'::jsonb) || jsonb_build_object('id', p_event, 'state', 'cancelled');
  end if;
  if public.cal_event_access(e, p_viewer) is null then
    return coalesce(p_snapshot, '{}'::jsonb) || jsonb_build_object('id', p_event, 'state', 'closed');
  end if;
  return public.cal_event_card_snapshot(e) || jsonb_build_object(
    'id', e.id,
    'state', 'active',
    -- Изменённое повторение серии — адрес с `at`, как в уведомлении.
    'at', case when e.series_id is not null then e.starts_at end,
    'video', e.video,
    'description', left(e.description, 500),
    'attendees', (select count(*) from public.cal_attendees a where a.event_id = e.id));
end;
$$;

-- ---- Отправка -----------------------------------------------------------------------

create or replace function public.cal_event_send_cards(p_event uuid, p_author uuid, p_users uuid[])
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  e public.cal_events;
  m public.chat_messages;
  v_user uuid;
  v_chat uuid;
  v_seq bigint;
  v_text text;
begin
  select * into e from public.cal_events where id = p_event;
  if e.id is null then
    return;
  end if;
  -- По порядку id: две встречи с теми же людьми не ждут друг друга по кругу.
  for v_user in
    select distinct u from unnest(coalesce(p_users, '{}'::uuid[])) u where u is distinct from p_author order by u
  loop
    select c.id into v_chat from public.chat_chats c
     where c.direct_key = least(p_author::text, v_user::text) || ':' || greatest(p_author::text, v_user::text);
    if v_chat is null then
      continue when not public.access_reach_ok(p_author, 'message', v_user);
      v_chat := public.chat_open_direct(v_user);
    end if;
    continue when public.chat_direct_closed(v_chat, p_author);

    -- Текст — для списка чатов, поиска, ответа, пересылки и ИИ-агентов.
    v_text := 'Приглашаю на встречу «' || e.title || '»' || E'\n'
      || public.cal_when_text(e.starts_at, e.ends_at, e.all_day, e.tz, v_user)
      || case when e.rrule is not null then ' · повторяется' else '' end;
    update public.chat_chats set last_seq = last_seq + 1 where id = v_chat returning last_seq into v_seq;
    insert into public.chat_messages (chat_id, seq, author_id, body_text, cal_event_id, cal_event_card)
    values (v_chat, v_seq, p_author, v_text, e.id, public.cal_event_card_snapshot(e))
    returning * into m;
    update public.chat_chats
       set last_message = jsonb_build_object('seq', m.seq, 'author_id', p_author, 'kind', 'text',
                                             'text', public.chat_preview_text(v_text, '[]'::jsonb)),
           last_message_at = m.created_at, updated_at = now()
     where id = v_chat;
    perform public.chat_sender_read(v_chat, p_author, m.seq);
    perform public.chat_broadcast(v_chat, jsonb_build_object('type', 'message', 'seq', m.seq));
  end loop;
end;
$$;

-- ---- Встречу изменили или отменили — карточка в открытой переписке обновляется ------

create or replace function public.cal_events_chat_cards()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  r record;
begin
  if tg_op = 'DELETE' then
    -- Снимок — последним состоянием; кого убрали из встречи раньше, у того прежний.
    update public.chat_messages m
       set cal_event_card = public.cal_event_card_snapshot(old)
     where m.cal_event_id = old.id
       and exists (select 1 from public.chat_members cm
                     join public.cal_attendees a on a.event_id = old.id and a.user_id = cm.user_id
                    where cm.chat_id = m.chat_id and cm.user_id is distinct from m.author_id);
  end if;
  for r in select m.chat_id, m.seq from public.chat_messages m where m.cal_event_id = old.id loop
    perform public.chat_broadcast(r.chat_id, jsonb_build_object('type', 'edit', 'seq', r.seq));
  end loop;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

-- Удаление — до него: участники ещё на месте. Правка — любое сохранение события
-- (`cal_event_save` пишет title всегда): мог измениться и состав.
drop trigger if exists cal_events_chat_cards_bd on public.cal_events;
create trigger cal_events_chat_cards_bd before delete on public.cal_events
  for each row execute function public.cal_events_chat_cards();
drop trigger if exists cal_events_chat_cards_au on public.cal_events;
create trigger cal_events_chat_cards_au after update of title on public.cal_events
  for each row execute function public.cal_events_chat_cards();

revoke all on function public.cal_event_card_snapshot(public.cal_events) from public, anon, authenticated;
revoke all on function public.cal_event_card(uuid, jsonb, uuid) from public, anon, authenticated;
revoke all on function public.cal_event_send_cards(uuid, uuid, uuid[]) from public, anon, authenticated;
revoke all on function public.cal_events_chat_cards() from public, anon, authenticated;

-- ---- Прежние функции с добавкой -----------------------------------------------------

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
    -- Карточка встречи (личное сообщение участнику от того, кто позвал).
    'event', case when m.cal_event_id is not null and m.deleted_at is null
                  then public.cal_event_card(m.cal_event_id, m.cal_event_card, p_viewer) end,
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

-- Удалённое сообщение стирает и карточку.
CREATE OR REPLACE FUNCTION public.chat_messages_deleted_au()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  delete from public.chat_polls where message_id = new.id;
  delete from public.chat_message_acks where message_id = new.id;
  if new.cal_event_id is not null then
    update public.chat_messages set cal_event_id = null, cal_event_card = null where id = new.id;
  end if;
  perform public.notif_scrub_deleted(
    array(select m.user_id from public.chat_members m where m.chat_id = new.chat_id),
    '/chats/' || new.chat_id || '?m=' || new.seq,
    'Сообщение удалено');
  return null;
end;
$function$;

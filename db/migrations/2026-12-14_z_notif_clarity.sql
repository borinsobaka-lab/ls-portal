-- Понятные уведомления на компьютере и в установленном приложении (решение
-- владельца 2026-12-14): видно, кто написал и где, что случилось и какой
-- срок; уведомление приходит и тогда, когда портал открыт перед глазами.
--
-- 1. «Смотрит на портал» — честно. Раньше после ухода с вкладки человек ещё
--    70 секунд считался смотрящим (portal_ping(false) не сбрасывал отметку):
--    сообщение в эту минуту не приходило ни пушем, ни в портале. Теперь
--    вкладка, потерявшая фокус, сразу говорит об этом — portal_leave.
-- 2. Событие Realtime `notif` в личную тему `user:<id>` на каждое
--    уведомление (notif_broadcast из notif_send_ex): открытый портал
--    показывает всплывающее уведомление (кто, что, куда ведёт) и сразу
--    обновляет счётчик. `toast` — вид не выключен у человека, нет «Не
--    беспокоить» и тихих часов (те же правила, что у пуша).
-- 3. Пуш знает вид уведомления и автора (portal_push_claim + kind,
--    actor_name, actor_avatar): значок пуша — аватарка написавшего, у задач —
--    строка «кто».
-- 4. Задачи: в тексте уведомления — срок в поясе получателя («Срок: сегодня,
--    18:00»; у переноса срока — новый срок или «Срок снят») — task_notify.
-- 5. Чаты: упоминание и ответ — заголовок «Кто · Где», текст «Вас
--    упомянули: …» / «Ответ вам: …» (было «Упоминание от Иван Петров») —
--    chat_notify_message.
-- 6. Письмо: строка «кто», если автора не видно из заголовка и текста.
--
-- Актуальные определения notif_send_ex, portal_push_claim, task_notify,
-- chat_notify_message — здесь.

-- 1. «Смотрит на портал» ---------------------------------------------------------

-- Вкладка потеряла фокус или скрыта: человек больше не смотрит — пуши идут
-- сразу. Вторая открытая вкладка в фокусе тут же отметится сама (portal_ping).
create or replace function public.portal_leave()
returns void
language sql
security definer
set search_path = public
as $$
  update public.portal_presence
     set last_active_at = null, last_seen_at = now()
   where user_id = auth.uid()
$$;

revoke all on function public.portal_leave() from public, anon;
grant execute on function public.portal_leave() to authenticated, service_role;

-- 2. Событие в открытый портал ---------------------------------------------------

create or replace function public.notif_broadcast(p_user uuid, p_event jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if to_regprocedure('realtime.send(jsonb,text,text,boolean)') is null then
    return;
  end if;
  begin
    perform realtime.send(p_event, 'notif', 'user:' || p_user::text, true);
  exception when others then
    null;
  end;
end;
$$;

revoke all on function public.notif_broadcast(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.notif_broadcast(uuid, jsonb) to service_role;

-- Прежнее определение — 2026-11-08_zzzzzzzzzzzz_notif_email.sql.
create or replace function public.notif_send_ex(
  p_user uuid,
  p_kind text,
  p_title text,
  p_body text,
  p_url text,
  p_actor uuid,
  p_group_key text,
  p_force_push boolean,
  p_feed boolean
)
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
  v_grouped boolean := false;
  v_count integer := 1;
  v_event jsonb;
  v_actor text;
begin
  if p_user is null or (p_actor is not null and p_actor = p_user) then
    return null;
  end if;
  if not public.is_portal_user(p_user) then
    return null;
  end if;
  v_watching := public.portal_is_watching(p_user);
  v_allowed := p_force_push or public.notif_push_allowed(p_user, p_kind);
  v_push := p_force_push or (v_allowed and not v_watching);
  if not p_force_push and not v_watching and public.notif_email_allowed(p_user, p_kind) then
    v_email := public.notif_email_address(p_user);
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

  if not p_feed and not v_push and v_email is null then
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

  -- Одно письмо на непрочитанную пачку: продолжение пачки — без письма.
  if v_email is not null and not v_grouped then
    -- В письме — и кто: если имени автора нет ни в заголовке, ни в тексте.
    v_actor := v_event->>'actor_name';
    insert into public.portal_email_deliveries (notif_id, user_id, email, kind, title, body, url)
    values (v_id, p_user, v_email, p_kind, v_title,
            case when v_actor is not null
                      and position(v_actor in v_title || ' ' || coalesce(v_body, '')) = 0
                 then coalesce(v_body || E'\n', '') || v_actor
                 else v_body end,
            v_url);
  end if;
  return v_id;
end;
$$;

-- 3. Пуш: вид и автор --------------------------------------------------------------
-- Прежнее определение — 2026-11-08_chats.sql. Новые колонки в ответе —
-- функцию пересоздаём.
drop function if exists public.portal_push_claim(integer);
create function public.portal_push_claim(p_limit integer default 200)
returns table (
  delivery_id uuid,
  notif_id uuid,
  endpoint text,
  p256dh text,
  auth text,
  title text,
  body text,
  url text,
  tag text,
  unread integer,
  kind text,
  actor_name text,
  actor_avatar text
)
language sql
security definer
set search_path = public
as $$
  with picked as (
    select d.id
      from public.portal_push_deliveries d
     where d.status = 'pending'
        or (d.status = 'sending' and d.claimed_at < now() - interval '10 minutes' and d.attempts < 5)
     order by d.created_at
     limit greatest(1, least(coalesce(p_limit, 200), 1000))
     for update skip locked
  ),
  upd as (
    update public.portal_push_deliveries d
       set status = 'sending', claimed_at = now(), attempts = d.attempts + 1
      from picked
     where d.id = picked.id
    returning d.id, d.notif_id, d.subscription_id, d.user_id
  )
  select upd.id, upd.notif_id, s.endpoint, s.p256dh, s.auth,
         case when n.count > 1 then n.title || ' (' || n.count || ')' else n.title end,
         n.body, n.url, coalesce(n.group_key, n.id::text),
         public.portal_badge_count(upd.user_id),
         n.kind, nullif(btrim(pr.full_name), ''), pr.avatar_url
    from upd
    join public.portal_push_subscriptions s on s.id = upd.subscription_id
    join public.notif_items n on n.id = upd.notif_id
    left join public.profiles pr on pr.id = n.actor_id
$$;

revoke all on function public.portal_push_claim(integer) from public, anon, authenticated;
grant execute on function public.portal_push_claim(integer) to service_role;

-- 4. Задачи: срок в тексте -----------------------------------------------------------

-- «сегодня, 18:00» / «завтра, 10:00» / «15.12, 18:00» в поясе человека.
create or replace function public.notif_when_text(p_at timestamptz, p_user uuid)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_tz text;
  v_local timestamp;
  v_today date;
begin
  if p_at is null then
    return null;
  end if;
  select case when public.portal_tz_valid(s.timezone) then s.timezone end into v_tz
    from public.portal_user_settings s where s.user_id = p_user;
  v_tz := coalesce(v_tz, 'Europe/Moscow');
  v_local := p_at at time zone v_tz;
  v_today := (now() at time zone v_tz)::date;
  return case v_local::date - v_today
           when 0 then 'сегодня'
           when 1 then 'завтра'
           when -1 then 'вчера'
           else to_char(v_local, case when extract(year from v_local) = extract(year from v_today)
                                      then 'DD.MM' else 'DD.MM.YYYY' end)
         end || ', ' || to_char(v_local, 'HH24:MI');
end;
$$;

revoke all on function public.notif_when_text(timestamptz, uuid) from public, anon, authenticated;
grant execute on function public.notif_when_text(timestamptz, uuid) to service_role;

-- Прежнее определение — 2026-11-08_zz_tasks.sql.
create or replace function public.task_notify(p_task uuid, p_user uuid, p_kind text, p_title text,
                                              p_actor uuid, p_level text default 'mine')
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  t public.tasks;
  v_notify text;
  v_body text;
begin
  if p_user is null or p_user = p_actor then
    return;
  end if;
  select * into t from public.tasks where id = p_task;
  select notify into v_notify from public.task_user_state where task_id = p_task and user_id = p_user;
  v_notify := coalesce(v_notify, 'all');
  if p_kind <> 'task.reminder' and (v_notify = 'none' or (v_notify = 'mine' and p_level = 'all')) then
    return;
  end if;
  v_body := '#' || t.number || ' ' || t.title;
  if p_kind = 'task.deadline' then
    v_body := v_body || E'\n' || coalesce('Новый срок: ' || public.notif_when_text(t.deadline, p_user),
                                          'Срок снят');
  elsif p_kind not in ('task.done', 'task.accepted') and t.deadline is not null then
    v_body := v_body || E'\nСрок: ' || public.notif_when_text(t.deadline, p_user);
  end if;
  perform public.notif_send(p_user, p_kind, p_title, v_body,
                            '/tasks/' || t.number, p_actor, 'task:' || p_task);
end;
$$;

-- 5. Чаты: упоминание и ответ — «Кто · Где» ------------------------------------------
-- Прежнее определение — 2026-11-08_zzzzzzzzzzzzz_chat_topics.sql.
create or replace function public.chat_notify_message(m public.chat_messages)
returns void
language plpgsql
security definer
set search_path = public
as $$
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
begin
  select * into c from public.chat_chats where id = m.chat_id;
  v_shared := c.kind in ('group', 'task', 'project', 'event', 'topic');
  v_name := case when c.kind = 'topic'
                 then coalesce((select g.title from public.chat_chats g where g.id = c.parent_id), 'Группа')
                      || ' › ' || c.title
                 else c.title end;
  if m.reply_to_seq is not null then
    select author_id into v_reply_author from public.chat_messages
     where chat_id = m.chat_id and seq = m.reply_to_seq;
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
end;
$$;

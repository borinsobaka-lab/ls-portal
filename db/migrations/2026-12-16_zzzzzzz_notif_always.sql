-- Уведомления приходят всегда (решение владельца 2026-12-16).
--
-- 1. Пуш по умолчанию включён у всех видов: раньше без пуша были сообщения в
--    группах (chat.group — их не было ни пушем, ни всплывающим на открытом
--    портале), «задача завершена», «работу приняли», «срок перенесли»,
--    ответы на приглашение и дни рождения. Кто выключил вид сам — так и
--    остаётся (portal_user_settings.prefs).
-- 2. Пуш уходит на все устройства, даже когда человек смотрит на портал:
--    раньше портал, открытый на компьютере, глушил пуши на телефон.
--    Само открытое окно системное уведомление не показывает — всплывает
--    своё со звуком (apps/admin/public/sw.js). Письма на почту — как раньше:
--    не тому, кто сейчас на портале.

create or replace function public.notif_default_push(p_kind text)
 returns boolean
 language sql
 immutable
as $function$
  select true
$function$;

create or replace function public.notif_send_ex(p_user uuid, p_kind text, p_title text, p_body text, p_url text, p_actor uuid, p_group_key text, p_force_push boolean, p_feed boolean)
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
  -- Пуш — на все устройства, даже когда портал открыт перед глазами
  -- (решение владельца 2026-12-16: не пропустить ничего). Открытое и
  -- активное окно системное уведомление не показывает — его покажет само
  -- (public/sw.js), остальные устройства звонят.
  v_push := p_force_push or v_allowed;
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
$function$;

revoke all on function public.notif_send_ex(uuid, text, text, text, text, uuid, text, boolean, boolean) from public, anon, authenticated;
grant execute on function public.notif_send_ex(uuid, text, text, text, text, uuid, text, boolean, boolean) to service_role;

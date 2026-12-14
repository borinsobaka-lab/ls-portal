-- VK Inbox. Keeping the original per-user checkpoints for compatibility.
alter table public.an_inbox_communities add column if not exists is_demo boolean not null default false;
alter table public.an_inbox_dialogs add column if not exists partner_city text not null default '';
alter table public.an_inbox_reply_templates add column if not exists community_ids bigint[];
create table if not exists public.an_inbox_favorites (
 user_id uuid references auth.users on delete cascade,
 dialog_id bigint references public.an_inbox_dialogs on delete cascade,
 primary key(user_id,dialog_id));
create table if not exists public.an_inbox_shared_reads (
 dialog_id bigint primary key references public.an_inbox_dialogs on delete cascade,
 last_read_message_id bigint not null, updated_at timestamptz not null default now());
alter table public.an_inbox_favorites enable row level security;
alter table public.an_inbox_shared_reads enable row level security;
revoke all on public.an_inbox_favorites, public.an_inbox_shared_reads from public, anon, authenticated;
insert into public.an_inbox_shared_reads(dialog_id,last_read_message_id)
select dialog_id,max(last_read_message_id) from public.an_inbox_dialog_reads group by dialog_id
on conflict do nothing;
create index if not exists an_inbox_first_writer_idx on public.an_inbox_messages(dialog_id,sent_at)
 where direction='incoming' and (vk_sender_id is null or vk_sender_id>0)
 and (raw_payload->'action' is null or raw_payload->'action'='null'::jsonb);
create or replace function public.an_inbox_scope(_user_id uuid)
returns bigint[]
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if _user_id is null then
    return '{}';
  end if;
  if public.an_is_admin(_user_id) then
    return null;
  end if;
  if not public.an_inbox_is_manager(_user_id) then
    return '{}';
  end if;
  return array(select community_id from public.an_inbox_user_communities
                where user_id = _user_id union select c.id from public.an_inbox_communities c where c.is_active and c.vk_community_id in (244074187,9000000000003) order by 1);
end;
$$;
create or replace function public.an_inbox_stats_context()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_admin boolean := public.an_is_admin(v_uid);
begin
  if not v_admin and not public.an_inbox_is_manager(v_uid) then
    raise exception 'Нет доступа к диалогам VK. Попросите администратора назначить вам нужные сообщества.'
      using errcode = '42501';
  end if;
  return jsonb_build_object(
    'admin', v_admin,
    -- Их inbox_communities: доступные активные (фильтр «Группа VK»).
    'communities', (select coalesce(jsonb_agg(to_jsonb(a)), '[]')
                      from public.an_inbox_allowed(public.an_inbox_scope(v_uid)) a where exists (select 1 from public.an_inbox_communities c where c.id=a.id and not (c.vk_community_id in (244074187,9000000000003)))),
    -- Все активные: сводка команды для лид-менеджера.
    'active', (select coalesce(jsonb_agg(c.id order by c.id), '[]')
                 from public.an_inbox_communities c where c.is_active and not (c.vk_community_id in (244074187,9000000000003))),
    'people', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'user_id', x.user_id,
               'full_name', coalesce(nullif(btrim(p.full_name), ''), u.email::text, ''),
               'active', public.is_portal_user(x.user_id),
               'communities', (select coalesce(jsonb_agg(uc.community_id order by uc.community_id), '[]')
                                 from public.an_inbox_user_communities uc join public.an_inbox_communities c on c.id=uc.community_id where uc.user_id = x.user_id and c.is_active and not (c.vk_community_id in (244074187,9000000000003))))
             order by coalesce(nullif(btrim(p.full_name), ''), u.email::text, '') collate "C", x.user_id), '[]')
        from (select distinct r.user_id from public.access_user_rights r
               where 'an.inbox' = any (r.rights)) x
        join auth.users u on u.id = x.user_id
        left join public.profiles p on p.id = x.user_id));
end;
$$;
create or replace function public.an_inbox_profiles_pending(p_limit integer)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.an_inbox_dialogs set customer_vk_id = peer_id
   where customer_vk_id is null and peer_id > 0 and peer_id < 2000000000;
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', x.id, 'customer_vk_id', x.customer_vk_id, 'community_id', x.community_id,
             'has_name', x.customer_name <> '', 'has_avatar', x.customer_avatar_url <> '')
           order by x.updated_at desc, x.id), '[]')
      from (select d.id, d.customer_vk_id, d.community_id, d.customer_name, d.customer_avatar_url,
                   d.updated_at
              from public.an_inbox_dialogs d
              join public.an_inbox_communities c on c.id = d.community_id
             where (d.customer_name = '' or d.customer_avatar_url = '')
               and d.customer_vk_id is not null and d.customer_vk_id > 0
               and c.is_active and not c.is_demo
             order by d.updated_at desc
             limit greatest(1, least(coalesce(p_limit, 500), 500))) x);
end;
$$;
create or replace function public.an_inbox_first_pending(p_skip bigint[], p_limit integer)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', x.id, 'peer_id', x.peer_id, 'community_id', x.community_id,
           'vk_community_id', x.vk_community_id, 'oldest_local', x.oldest_local)
         order by x.last_message_at desc nulls last, x.id desc), '[]')
    from (select d.id, d.peer_id, d.community_id, c.vk_community_id, d.last_message_at,
                 (select min(m.sent_at) from public.an_inbox_messages m where m.dialog_id = d.id) as oldest_local
            from public.an_inbox_dialogs d
            join public.an_inbox_communities c on c.id = d.community_id
            left join public.an_inbox_first_messages h on h.dialog_id = d.id
           where c.is_active and not c.is_demo and h.checked_at is null
             and not (c.id = any (coalesce(p_skip, '{}')))
             and (h.retry_after is null or h.retry_after <= now())
           order by d.last_message_at desc nulls last, d.id desc
           limit greatest(1, least(coalesce(p_limit, 100), 100))) x
$$;
create or replace function public.an_inbox_communities()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  perform public.an_require_admin();
  return jsonb_build_object(
    'communities', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', c.id, 'vk_community_id', c.vk_community_id, 'display_name', c.display_name,
               'is_demo',c.is_demo, 'brand', c.brand, 'city', c.city, 'is_active', c.is_active,
               'connected_at', c.connected_at, 'last_verified_at', c.last_verified_at,
               'last_sync_at', c.last_sync_at,
               'has_token', exists (select 1 from public.an_secrets s
                                     where s.kind = 'vk_inbox' and s.ref = c.id::text and s.name = 'token'),
               'dialogs', (select count(*) from public.an_inbox_dialogs d where d.community_id = c.id))
             order by c.brand, c.city collate "C", c.display_name collate "C"), '[]')
        from public.an_inbox_communities c),
    'people', (
      select coalesce(jsonb_agg(public.an_person_json(x.id) || jsonb_build_object(
               'communities', (select coalesce(jsonb_agg(u.community_id order by u.community_id), '[]')
                                 from public.an_inbox_user_communities u where u.user_id = x.id),
               'manager', public.an_inbox_is_manager(x.id),
               'admin', public.an_is_admin(x.id))
             order by coalesce(nullif(btrim(p.full_name), ''), '') collate "C", x.id), '[]')
        from (select r.user_id as id from public.access_user_rights r
               where r.portal and 'an.inbox' = any (r.rights)
              union
              select user_id from public.an_inbox_user_communities) x
        left join public.profiles p on p.id = x.id
       where exists (select 1 from auth.users u where u.id = x.id)));
end;
$$;
create or replace function public.an_inbox_community_register(
  p_vk_community_id bigint, p_display_name text, p_brand text, p_city text,
  p_confirmation_code text, p_secret_hash text, p_token_cipher text)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name text := btrim(coalesce(p_display_name, ''));
  v_city text := btrim(coalesce(p_city, ''));
  v_code text := btrim(coalesce(p_confirmation_code, ''));
  v_id bigint;
begin
  perform public.an_require_admin();
  if coalesce(p_brand, '') not in ('Lady Stretch', 'Lady Jump') then
    raise exception 'Укажите направление Lady Stretch или Lady Jump.' using errcode = '22023';
  end if;
  if v_name = '' or v_city = '' or coalesce(p_token_cipher, '') = '' then
    raise exception 'Заполните название, город и токен сообщений сообщества.' using errcode = '22023';
  end if;
  if char_length(v_name) > 1000 or char_length(v_city) > 1000 then
    raise exception 'Название и город — не длиннее 1000 символов.' using errcode = '22023';
  end if;
  if v_code !~ '^[A-Za-z0-9_-]+$' or char_length(v_code) not between 4 and 256 then
    raise exception 'Вставьте строку подтверждения, которую показывает VK в Callback API.' using errcode = '22023';
  end if;
  if p_vk_community_id is null or p_vk_community_id <= 0 then
    raise exception 'Укажите числовой ID группы VK или ссылку вида vk.ru/public123456.' using errcode = '22023';
  end if;
  if coalesce(p_secret_hash, '') !~ '^[0-9a-f]{64}$' then
    raise exception 'Секрет не подготовлен — сохраните подключение через портал.' using errcode = '22023';
  end if;
  -- Шифртекст пустого ключа — 28 байт (38 знаков base64 и «==»).
  if p_token_cipher !~ '^[A-Za-z0-9+/]{38,}={0,2}$' then
    raise exception 'Ключ не зашифрован — сохраните его через портал.' using errcode = '22023';
  end if;
  if p_vk_community_id between 9000000000001 and 9000000000003 then
    raise exception 'Этот ID зарезервирован для стенда.';
  end if;
  insert into public.an_inbox_communities
    (vk_community_id, display_name, brand, city, callback_secret_hash, callback_confirmation_code)
  values (p_vk_community_id, v_name, p_brand, v_city, p_secret_hash, v_code)
  on conflict (vk_community_id) do update set
    display_name = excluded.display_name, brand = excluded.brand, city = excluded.city,
    callback_secret_hash = excluded.callback_secret_hash,
    callback_confirmation_code = excluded.callback_confirmation_code,
    is_active = true, last_verified_at = null
  returning id into v_id;
  insert into public.an_secrets (kind, ref, name, ciphertext, updated_at, updated_by)
  values ('vk_inbox', v_id::text, 'token', p_token_cipher, now(), auth.uid())
  on conflict (kind, ref, name) do update set
    ciphertext = excluded.ciphertext, updated_at = excluded.updated_at, updated_by = excluded.updated_by;
  perform public.an_audit_add(auth.uid(), 'vk_inbox_community_connected',
    v_name || ' · ' || p_vk_community_id::text);
  return v_id;
end;
$$;
create or replace function public.an_inbox_marker_for(p_vis bigint[])
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select max(r.updated_at)::text from public.an_inbox_shared_reads r
           join public.an_inbox_dialogs d on d.id=r.dialog_id
           where p_vis is null or d.community_id=any(p_vis)), '') || ':' ||
         coalesce((select string_agg(f.dialog_id::text,',' order by f.dialog_id)
          from public.an_inbox_favorites f where f.user_id=auth.uid()),'') || ':' ||
         count(*)::text || ':' || coalesce(max(m.id), 0)::text || ':' ||
         coalesce((select max(d.updated_at)::text from public.an_inbox_dialogs d
                    where p_vis is null or d.community_id = any (p_vis)), '')
    from public.an_inbox_messages m
   where p_vis is null or m.community_id = any (p_vis)
$$;
create or replace function public.an_inbox_queue_v2(
  p_community bigint, p_unread boolean, p_search text, p_offset integer, p_limit integer, p_favorites boolean)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_scope bigint[] := public.an_inbox_require();
  v_vis bigint[] := public.an_inbox_visible(v_scope, p_community);
  v_search text := public.an_inbox_search_text(p_search);
  v_pattern text;
  v_limit integer := greatest(1, least(coalesce(p_limit, 200), 500));
  v_offset integer := greatest(0, coalesce(p_offset, 0));
  v_dialogs jsonb;
  v_counts jsonb;
  v_marker text;
begin
  if v_search <> '' then
    v_pattern := '%' || replace(replace(replace(v_search, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  end if;
  select coalesce(jsonb_agg(to_jsonb(q) order by q.last_message_at desc nulls last, q.id desc), '[]')
    into v_dialogs
    from (
      select d.id, d.community_id, d.peer_id, d.customer_vk_id, d.customer_name, d.customer_avatar_url,
             d.status, d.last_message_at, c.is_demo, (c.vk_community_id in (244074187,9000000000003)) as is_partner, d.partner_city,
             exists(select 1 from public.an_inbox_favorites fav where fav.dialog_id=d.id and fav.user_id=v_uid) as favorite,
             c.display_name as community_name, c.brand, c.city,
             case when coalesce(lm.body, '') = '' then
                    case when lm.is_sticker then 'Стикер' when lm.is_photo then 'Картинка' else lm.body end
                  else lm.body end as last_body,
             lm.direction as last_direction,
             exists (select 1 from public.an_inbox_messages um
                      where um.dialog_id = d.id and um.direction = 'incoming'
                        and um.sent_at >= timestamptz '2026-11-18 00:00:00+03' and um.id > coalesce(r.last_read_message_id, 0)) as has_unread,
             lm.sent_at as last_sent_at
        from public.an_inbox_dialogs d
        join public.an_inbox_communities c on c.id = d.community_id and c.is_active
        left join public.an_inbox_shared_reads r on r.dialog_id = d.id
        left join lateral (
          select m.body, m.direction, m.sent_at,
                 (m.raw_payload->'attachments') @> '[{"type":"sticker"}]'::jsonb as is_sticker,
                 (m.raw_payload->'attachments') @> '[{"type":"photo"}]'::jsonb as is_photo
            from public.an_inbox_messages m
           where m.dialog_id = d.id order by m.sent_at desc, m.id desc limit 1) lm on true
       where (v_vis is null or d.community_id = any (v_vis))
         and (not coalesce(p_favorites,false) or exists(select 1 from public.an_inbox_favorites fa where fa.user_id=v_uid and fa.dialog_id=d.id))
         and (v_pattern is null
              or d.customer_name ilike v_pattern or d.peer_id::text ilike v_pattern
              or exists (select 1 from public.an_inbox_messages sm
                          where sm.dialog_id = d.id and sm.body ilike v_pattern))
         and (not coalesce(p_unread, false)
              or exists (select 1 from public.an_inbox_messages um
                          where um.dialog_id = d.id and um.direction = 'incoming'
                            and um.sent_at >= timestamptz '2026-11-18 00:00:00+03' and um.id > coalesce(r.last_read_message_id, 0)))
       order by d.last_message_at desc nulls last, d.id desc
       limit v_limit offset v_offset) q;

  -- Их dialog_counts: по группе фильтра, без поиска и страницы.
  select jsonb_build_object('total', count(*),
           'unread', count(*) filter (where exists (
              select 1 from public.an_inbox_messages m where m.dialog_id = d.id
                 and m.direction = 'incoming' and m.sent_at >= timestamptz '2026-11-18 00:00:00+03' and m.id > coalesce(r.last_read_message_id, 0))))
    into v_counts
    from public.an_inbox_dialogs d
    join public.an_inbox_communities c on c.id = d.community_id and c.is_active
    left join public.an_inbox_shared_reads r on r.dialog_id = d.id
   where v_vis is null or d.community_id = any (v_vis);

  v_marker := public.an_inbox_marker_for(v_vis);
  return jsonb_build_object(
    'admin', public.an_is_admin(v_uid),
    -- Их selected_community_id: выбранная группа, если она в доступе.
    'community', (select a.id from public.an_inbox_allowed(v_scope) a where a.id = p_community),
    'communities', (select coalesce(jsonb_agg(to_jsonb(a)), '[]') from public.an_inbox_allowed(v_scope) a),
    'dialogs', v_dialogs,
    'counts', v_counts,
    'marker', v_marker,
    'incoming',(select coalesce(max(m.id),0) from public.an_inbox_messages m join public.an_inbox_communities c on c.id=m.community_id where m.direction='incoming' and c.is_active and (v_scope is null or c.id=any(v_scope))),
    'next_offset', case when jsonb_array_length(v_dialogs) = v_limit
                        then v_offset + v_limit end);
end;
$$;
create or replace function public.an_inbox_open(
  p_dialog bigint, p_community bigint, p_mark boolean, p_before bigint)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_vis bigint[] := public.an_inbox_visible(public.an_inbox_require(), p_community);
  v_dialog jsonb;
  v_rows jsonb;
  v_count integer;
begin
  select to_jsonb(x) into v_dialog
    from (select d.id, d.community_id, d.peer_id, d.customer_vk_id, d.customer_name,
                 d.customer_avatar_url, d.status, d.last_message_at,
                 c.is_demo, (c.vk_community_id in (244074187,9000000000003)) as is_partner, d.partner_city,
             exists(select 1 from public.an_inbox_favorites fav where fav.dialog_id=d.id and fav.user_id=v_uid) as favorite,
             c.display_name as community_name, c.brand, c.city
            from public.an_inbox_dialogs d
            join public.an_inbox_communities c on c.id = d.community_id and c.is_active
           where d.id = p_dialog and (v_vis is null or d.community_id = any (v_vis))) x;
  if v_dialog is null then
    raise exception 'Диалог не найден или сообщество отключено.' using errcode = 'P0002';
  end if;
  select count(*), coalesce(jsonb_agg(to_jsonb(y) - 'n' order by y.sent_at, y.id) filter (where y.n <= 200), '[]')
    into v_count, v_rows
    from (select m.id, m.direction, m.body, m.vk_sender_id, m.portal_sender_user_id, m.sent_at,
                 m.edited_at, public.an_inbox_media(m.raw_payload) as media,
                 row_number() over (order by m.sent_at desc, m.id desc) as n
            from public.an_inbox_messages m
           where m.dialog_id = p_dialog and (p_before is null or m.id < p_before)
           order by m.sent_at desc, m.id desc
           limit 201) y;
  if p_mark and p_before is null and v_count>0 then
    insert into public.an_inbox_shared_reads as r(dialog_id,last_read_message_id)
    select p_dialog, max((rowdata->>'id')::bigint) from jsonb_array_elements(v_rows) rowdata
    on conflict(dialog_id) do update set last_read_message_id=excluded.last_read_message_id,updated_at=clock_timestamp()
      where r.last_read_message_id<excluded.last_read_message_id;
  end if;
  return jsonb_build_object('dialog', v_dialog, 'messages', v_rows, 'has_more', v_count > 200);
end;
$$;
create or replace function public.an_inbox_templates()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  perform public.an_inbox_require();
  return jsonb_build_object(
    'admin', public.an_is_admin(v_uid),
    'communities',(select coalesce(jsonb_agg(to_jsonb(a)),'[]') from public.an_inbox_allowed(public.an_inbox_require()) a), 'templates', (
      select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'title', t.title, 'body', t.body,
                                                   'visibility', t.visibility, 'community_ids', t.community_ids)
                                order by t.visibility, lower(t.title), t.id), '[]')
        from public.an_inbox_reply_templates t
       where t.created_by = v_uid or t.visibility = 'shared'));
end;
$$;
create or replace function public.an_inbox_template_save_v2(
  p_id bigint, p_title text, p_body text, p_visibility text,p_groups bigint[])
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_title text := regexp_replace(coalesce(p_title, ''), '^\s+|\s+$', '', 'g');
  v_body text := regexp_replace(coalesce(p_body, ''), '^\s+|\s+$', '', 'g');
  v_vis text := coalesce(nullif(p_visibility, ''), 'personal');
begin
  perform public.an_inbox_require();
  if v_vis not in ('personal', 'shared') then
    raise exception 'Неизвестный тип шаблона.' using errcode = '22023';
  end if;
  if v_vis = 'shared' and not public.an_is_admin(v_uid) then
    raise exception 'Общие шаблоны редактирует администратор.' using errcode = '42501';
  end if;
  if char_length(v_title) not between 1 and 100 or char_length(v_body) not between 1 and 4096 then
    raise exception 'Название: 1–100 символов. Текст шаблона: 1–4096 символов.' using errcode = '22023';
  end if;
  if v_vis='shared' then p_groups:=null; end if;
  if p_groups is not null and (cardinality(p_groups) not between 1 and 1000 or exists(
      select unnest(p_groups) except select id from public.an_inbox_allowed(public.an_inbox_require()))) then
    raise exception 'Выберите доступные группы.' using errcode='42501';
  end if;
  if p_id is null then
    insert into public.an_inbox_reply_templates (title, body, created_by, updated_by, visibility, community_ids)
    values (v_title, v_body, v_uid, v_uid, v_vis,p_groups);
  elsif v_vis = 'shared' then
    update public.an_inbox_reply_templates
       set community_ids=p_groups, title = v_title, body = v_body, updated_by = v_uid, updated_at = now()
     where id = p_id and visibility = 'shared';
    if not found then
      raise exception 'Общий шаблон не найден.' using errcode = 'P0002';
    end if;
  else
    update public.an_inbox_reply_templates
       set community_ids=p_groups, title = v_title, body = v_body, updated_by = v_uid, updated_at = now()
     where id = p_id and created_by = v_uid and visibility = 'personal';
    if not found then
      raise exception 'Шаблон не найден. Обновите страницу.' using errcode = 'P0002';
    end if;
  end if;
end;
$$;

create or replace function public.an_inbox_flag(p_dialog bigint,p_favorite boolean,p_city text)
returns void language plpgsql security definer set search_path=public as $$
declare v_scope bigint[]:=public.an_inbox_require(); v_partner boolean;
begin
 select c.vk_community_id in (244074187,9000000000003) into v_partner
 from public.an_inbox_dialogs d join public.an_inbox_communities c on c.id=d.community_id
 where d.id=p_dialog and c.is_active and (v_scope is null or c.id=any(v_scope));
 if not found then raise exception 'Диалог недоступен.' using errcode='42501'; end if;
 if p_city is not null then
   if not v_partner or length(p_city)>80 or p_city ~ '[[:cntrl:]]' then raise exception 'Проверьте город и группу.'; end if;
   update public.an_inbox_dialogs set partner_city=btrim(p_city),updated_at=clock_timestamp() where id=p_dialog;
 end if;
 if p_favorite then insert into public.an_inbox_favorites values(auth.uid(),p_dialog) on conflict do nothing;
 elsif p_favorite=false then delete from public.an_inbox_favorites where user_id=auth.uid() and dialog_id=p_dialog;
 end if;
end;
$$;

create or replace function public.an_inbox_disconnect(p_id bigint)
returns void language plpgsql security definer set search_path=public as $$
begin
 perform public.an_require_admin();
 update public.an_inbox_communities set is_active=false,callback_confirmation_code='disabled',
   callback_secret_hash=replace(gen_random_uuid()::text||gen_random_uuid()::text,'-',''),last_verified_at=null
 where id=p_id and is_active;
 if not found then raise exception 'Группа уже отключена.'; end if;
 delete from public.an_secrets where kind='vk_inbox' and ref=p_id::text;
 delete from public.an_inbox_user_communities where community_id=p_id;
 perform public.an_audit_add(auth.uid(),'vk_inbox_community_disconnected',p_id::text);
end;
$$;

create or replace function public.an_inbox_writers(p_start timestamptz,p_end timestamptz,p_groups bigint[])
returns jsonb language sql stable security definer set search_path=public as $$
 with firsts as (
   select m.community_id,m.dialog_id from public.an_inbox_messages m
   where m.community_id=any(p_groups) and m.direction='incoming' and m.sent_at<p_end
     and (m.vk_sender_id is null or m.vk_sender_id>0)
     and (m.raw_payload->'action' is null or m.raw_payload->'action'='null'::jsonb)
   group by m.community_id,m.dialog_id having min(m.sent_at)>=p_start
 ), totals as (
   select f.community_id,count(*) as writers,
    count(*) filter(where h.checked_at is not null and h.first_message_at is not null
      and least(h.first_message_at,t.lead_at)>=p_start and least(h.first_message_at,t.lead_at)<p_end) as fresh,
    count(*) filter(where h.checked_at is null or h.first_message_at is null) as pending
   from firsts f left join public.an_inbox_first_messages h on h.dialog_id=f.dialog_id
   left join lateral (select min(m.sent_at) lead_at from public.an_inbox_messages m
     where m.dialog_id=f.dialog_id and (m.direction='incoming' or (m.direction='outgoing' and m.portal_sender_user_id is null))) t on true
   group by f.community_id
 ) select coalesce(jsonb_agg(to_jsonb(totals)),'[]') from totals
$$;
-- Only a stand server after an admin check can create synthetic groups.
create or replace function public.an_inbox_demo_init(p_admin uuid)
returns void language plpgsql security definer set search_path=public as $$
declare
 cid bigint; did bigint; ts bigint:=floor(extract(epoch from now())); n integer; i integer;
begin
 if public.an_is_admin(p_admin) is not true then raise exception 'Нужны права администратора.'; end if;
 perform pg_advisory_xact_lock(2026121401);
 for i in 1..3 loop
   insert into public.an_inbox_communities as c
    (vk_community_id,display_name,brand,city,callback_secret_hash,callback_confirmation_code,is_demo)
   values (9000000000000+i,(array['Студия у парка · тест','Студия на Волге · тест','Вопросы партнёров · тест'])[i],
      case when i=2 then 'Lady Jump' else 'Lady Stretch' end,
      (array['Анапа','Казань','Все города'])[i],
      replace(gen_random_uuid()::text||gen_random_uuid()::text,'-',''),'demo',true)
   on conflict(vk_community_id) do update set is_active=true where c.is_demo returning id into cid;
   if cid is null then raise exception 'ID занят'; end if;
   if exists(select from public.an_inbox_dialogs where community_id=cid) then continue; end if;
   for n in 1..(case when i=3 then 1 else 3 end) loop
     perform public.an_inbox_store_message(cid,'seed',8000000000+i*10+n,n*10,ts-60*(i+n)-case when n=2 then 172800 else 0 end,
      -(9000000000000+i),true,null,'Здравствуйте! Чем можем помочь?','{}');
     perform public.an_inbox_store_message(cid,'seed',8000000000+i*10+n,n*10+1,ts-30*(i+n),
      8000000000+i*10+n,false,null,case when i=3 then 'Хочу открыть студию в Самаре. Какие условия?'
      when n=1 then 'Добрый день! Есть места на пробное занятие в субботу?'
      when n=2 then 'Подскажите, сколько стоит абонемент на восемь занятий?'
      else 'Мне удобнее после 19 часов. Мой номер +7 000 000 00 00.' end,'{}');
     update public.an_inbox_dialogs set customer_name=(array['София','Марина','Вера','Елена','Дарья','Алиса','Ирина'])[(i-1)*3+n]||' · тест'
       where community_id=cid and peer_id=8000000000+i*10+n returning id into did;
     insert into public.an_inbox_first_messages(dialog_id,first_message_at,checked_at)
       select did,min(sent_at),now() from public.an_inbox_messages where dialog_id=did;
     if n=3 then
       perform public.an_inbox_reply_store(p_admin,did,n*10+2,'Спасибо! Подберём вечернюю группу.','[]');
       insert into public.an_inbox_shared_reads(dialog_id,last_read_message_id)
         select did,max(id) from public.an_inbox_messages where dialog_id=did;
     end if;
   end loop;
   if i=1 then
     insert into public.an_inbox_reply_templates(title,body,created_by,updated_by,visibility,community_ids)
       values('Пробное занятие · тест','В субботу есть места в 11:00 и в 15:00. Какое время вам удобнее?',p_admin,p_admin,'personal',array[cid]);
   end if;
 end loop;
end;
$$;

create or replace function public.an_inbox_demo_message(p_dialog bigint,p_incoming boolean,p_body text,p_images integer)
returns void language plpgsql security definer set search_path=public as $$
declare target jsonb; cid bigint; mid bigint; peer bigint;
begin
 target:=public.an_inbox_reply_target(p_dialog);
 cid:=(target->>'community_id')::bigint; peer:=(target->>'peer_id')::bigint;
 perform 1 from public.an_inbox_communities where id=cid and is_demo and is_active for update;
 if not found then raise exception 'Нужна тестовая группа.'; end if;
 select coalesce(max(vk_message_id),0)+1 into mid from public.an_inbox_messages where community_id=cid;
 if p_incoming then
  perform public.an_inbox_store_message(cid,'message_new',peer,mid,floor(extract(epoch from now()))::bigint,
     peer,false,null,'Спасибо! Можно записаться на ближайшую тренировку?','{}');
 else
  if p_images is null or p_images not between 0 and 4 or char_length(coalesce(p_body,''))>4000 or
     (p_images=0 and btrim(coalesce(p_body,''))='') then raise exception 'Проверьте текст и вложения.'; end if;
  perform public.an_inbox_reply_store(auth.uid(),p_dialog,mid,coalesce(p_body,'')||
   case when p_images>0 then ' [Тестовых фото: '||p_images||']' else '' end,'[]');
 end if;
end;
$$;

create table if not exists public.an_inbox_alerts(user_id uuid primary key references auth.users on delete cascade);
alter table public.an_inbox_alerts enable row level security;
revoke all on public.an_inbox_alerts from public,anon,authenticated;
create or replace function public.an_inbox_alerts(p_enabled boolean)
returns boolean language plpgsql security definer set search_path=public as $$
begin
 perform public.an_inbox_require();
 if p_enabled then insert into public.an_inbox_alerts values(auth.uid()) on conflict do nothing;
 elsif not p_enabled then delete from public.an_inbox_alerts where user_id=auth.uid(); end if;
 return exists(select from public.an_inbox_alerts where user_id=auth.uid());
end;
$$;
create or replace function public.an_inbox_notify()
returns trigger language plpgsql security definer set search_path=public as $$
declare person uuid;
begin
 if new.direction<>'incoming' or new.sent_at<now()-interval '10 minutes' or current_setting('app.inbox_import',true)='on' then return new; end if;
 if not exists(select from public.an_inbox_communities where id=new.community_id and is_active and not is_demo) then return new; end if;
 for person in select user_id from public.an_inbox_alerts where public.an_is_admin(user_id)
  or new.community_id=any(public.an_inbox_scope(user_id)) loop
  perform public.notif_send(person,'inbox.vk','Диалоги VK','Новое сообщение в группе',
    '/analytics/inbox?dialog='||new.dialog_id,null,'inbox.vk.'||new.dialog_id);
 end loop;
 return new;
exception when others then
 raise warning 'Inbox notification failed, SQLSTATE %',SQLSTATE;
 return new;
end;
$$;
revoke all on function public.an_inbox_notify() from public,anon,authenticated;
drop trigger if exists an_inbox_message_notify on public.an_inbox_messages;
create trigger an_inbox_message_notify after insert on public.an_inbox_messages
 for each row execute function public.an_inbox_notify();

revoke all on function public.an_inbox_queue_v2(bigint,boolean,text,integer,integer,boolean) from public,anon,authenticated;
grant execute on function public.an_inbox_queue_v2(bigint,boolean,text,integer,integer,boolean) to authenticated;
revoke all on function public.an_inbox_flag(bigint,boolean,text) from public,anon,authenticated;
grant execute on function public.an_inbox_flag(bigint,boolean,text) to authenticated;
revoke all on function public.an_inbox_disconnect(bigint) from public,anon,authenticated;
grant execute on function public.an_inbox_disconnect(bigint) to authenticated;
revoke all on function public.an_inbox_template_save_v2(bigint,text,text,text,bigint[]) from public,anon,authenticated;
grant execute on function public.an_inbox_template_save_v2(bigint,text,text,text,bigint[]) to authenticated;
revoke all on function public.an_inbox_writers(timestamptz,timestamptz,bigint[]) from public,anon,authenticated;
grant execute on function public.an_inbox_writers(timestamptz,timestamptz,bigint[]) to service_role;
revoke all on function public.an_inbox_demo_init(uuid) from public,anon,authenticated;
grant execute on function public.an_inbox_demo_init(uuid) to service_role;
revoke all on function public.an_inbox_demo_message(bigint,boolean,text,integer) from public,anon,authenticated;
grant execute on function public.an_inbox_demo_message(bigint,boolean,text,integer) to authenticated;
revoke all on function public.an_inbox_alerts(boolean) from public,anon,authenticated;
grant execute on function public.an_inbox_alerts(boolean) to authenticated;
create or replace function public.an_inbox_callback(
  p_id bigint, p_type text, p_secret_hash text, p_message jsonb)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_c public.an_inbox_communities%rowtype;
begin
  select * into v_c from public.an_inbox_communities where id = p_id and is_active and not is_demo;
  if not found then
    raise exception 'Подключение сообщества не найдено или отключено.' using errcode = 'P0002';
  end if;
  if p_type = 'confirmation' then
    update public.an_inbox_communities set last_verified_at = now() where id = p_id;
    return v_c.callback_confirmation_code;
  end if;
  if coalesce(p_secret_hash, '') = '' or p_secret_hash is distinct from v_c.callback_secret_hash then
    raise exception 'Секрет Callback API не совпадает.' using errcode = '28000';
  end if;
  if p_type in ('message_new', 'message_reply', 'message_edit') and p_message is not null then
    perform public.an_inbox_store_message(p_id, p_type,
      (p_message->>'peer_id')::bigint, (p_message->>'id')::bigint, (p_message->>'date')::bigint,
      (p_message->>'from_id')::bigint, coalesce((p_message->>'out')::boolean, false),
      (p_message->>'conversation_message_id')::bigint, coalesce(p_message->>'text', ''),
      p_message->'raw');
  end if;
  return 'ok';
end;
$$;

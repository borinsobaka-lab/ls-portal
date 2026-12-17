-- Картинка группы и канала (решение владельца 2026-12-17).
--
-- Картинка — файл закрытого бакета `chat-files` в папке самого чата
-- (`<чат>/photo-<uuid>.<webp|jpg|png>`: читают участники, как файлы чата),
-- путь — `chat_chats.settings.photo`. Ставят и убирают владелец и админы
-- группы (`kind = 'group'`, каналы — тоже группы) через `chat_update`
-- (`p.photo` — путь или null). Файл должен уже лежать в бакете — его
-- загружает браузер, у нового чата — сразу после создания.
--
-- Сменённая или убранная картинка уходит в `storage_purge_queue` (триггер
-- `chat_chats_photo_au`), действующую держит `storage_file_referenced`
-- (иначе суточная уборка стёрла бы её как файл без сообщения). Удалённый
-- чат уносит всю свою папку — как раньше (`chat_chats_cleanup_ad`).

-- chat_update: + p.photo.
create or replace function public.chat_update(p_chat uuid, p jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := public.chat_require_portal();
  v_role text := public.chat_role(p_chat, auth.uid());
  c public.chat_chats;
  v_title text;
  v_settings jsonb;
  v_photo text;
begin
  select * into c from public.chat_chats where id = p_chat;
  if v_role is null then
    raise exception 'chat_forbidden' using errcode = '42501';
  end if;
  if c.kind <> 'group' or v_role = 'member' then
    raise exception 'chat_admin_only' using errcode = '42501';
  end if;
  v_title := case when p ? 'title' then btrim(coalesce(p->>'title', '')) else c.title end;
  if char_length(v_title) not between 1 and 100 then
    raise exception 'chat_title_invalid' using errcode = '22023';
  end if;
  v_settings := c.settings;
  if p ? 'settings' then
    v_settings := v_settings || jsonb_strip_nulls(jsonb_build_object(
      'pin', case when p->'settings'->>'pin' in ('admins', 'all') then p->'settings'->>'pin' end,
      'post', case when p->'settings'->>'post' in ('admins', 'all') then p->'settings'->>'post' end,
      'add', case when p->'settings'->>'add' in ('admins', 'all') then p->'settings'->>'add' end));
  end if;
  if p ? 'photo' then
    v_photo := nullif(btrim(coalesce(p->>'photo', '')), '');
    if v_photo is null then
      v_settings := v_settings - 'photo';
    else
      if v_photo !~ ('^' || p_chat::text || '/photo-[0-9a-f-]{36}\.(webp|jpg|jpeg|png)$')
         or not exists (select 1 from storage.objects o
                         where o.bucket_id = 'chat-files' and o.name = v_photo) then
        raise exception 'chat_photo_invalid' using errcode = '22023';
      end if;
      v_settings := v_settings || jsonb_build_object('photo', v_photo);
    end if;
  end if;
  update public.chat_chats
     set title = v_title,
         description = case when p ? 'description'
                             then left(nullif(btrim(coalesce(p->>'description', '')), ''), 1000)
                             else description end,
         settings = v_settings,
         updated_at = now()
   where id = p_chat;
  if v_title is distinct from c.title then
    perform public.chat_system_message(p_chat, v_uid,
      jsonb_build_object('type', 'renamed', 'title', v_title));
  end if;
  perform public.chat_broadcast(p_chat, jsonb_build_object('type', 'chat'));
end;
$$;

-- Прежняя картинка — в очередь стирания.
create or replace function public.chat_chats_photo_au()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if old.settings->>'photo' is not null
     and old.settings->>'photo' is distinct from new.settings->>'photo' then
    perform public.storage_purge_enqueue('chat-files', array[old.settings->>'photo']);
  end if;
  return null;
end;
$$;

revoke all on function public.chat_chats_photo_au() from public, anon, authenticated;

drop trigger if exists chat_chats_photo_au on public.chat_chats;
create trigger chat_chats_photo_au
  after update of settings on public.chat_chats
  for each row execute function public.chat_chats_photo_au();

-- storage_file_referenced: + картинка чата.
create or replace function public.storage_file_referenced(p_bucket text, p_name text)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  case p_bucket
    when 'chat-files' then
      return exists (select 1 from public.chat_messages m
                      where m.attachments @> jsonb_build_array(jsonb_build_object('path', p_name)))
          or exists (select 1 from public.chat_messages m
                      where m.attachments @> jsonb_build_array(jsonb_build_object('thumb', p_name)))
          or exists (select 1 from public.chat_scheduled s
                      where s.attachments @> jsonb_build_array(jsonb_build_object('path', p_name)))
          or exists (select 1 from public.chat_scheduled s
                      where s.attachments @> jsonb_build_array(jsonb_build_object('thumb', p_name)))
          or (p_name like '%/photo-%'
              and exists (select 1 from public.chat_chats c
                           where c.id::text = split_part(p_name, '/', 1)
                             and c.settings->>'photo' = p_name));
    when 'task-files' then
      return exists (select 1 from public.task_files f where f.path = p_name)
          or exists (select 1 from public.task_files f where f.thumb_path = p_name);
    when 'kb-media' then
      if p_name not like 'tasks/%' then
        return true;
      end if;
      return exists (select 1 from public.tasks t
                      where t.description is not null
                        and strpos(t.description::text, 'kbfile:' || p_name) > 0)
          or exists (select 1 from public.task_templates tt
                      where strpos(tt.task::text, 'kbfile:' || p_name) > 0);
    when 'avatars' then
      if p_name not like 'staff/%' then
        return true;
      end if;
      return exists (select 1 from public.profiles p where p.avatar_url = p_name);
    when 'studio-logos' then
      return exists (select 1 from public.studios s
                      where s.logo_url = p_name or s.photo_url = p_name
                         or s.logo_url like '%/studio-logos/' || p_name
                         or s.photo_url like '%/studio-logos/' || p_name);
    when 'an-onec' then
      return exists (select 1 from public.an_onec_files f where f.path = p_name);
    when 'an-content' then
      return exists (select 1 from public.an_content_post_media m where m.storage_path = p_name);
    when 'an-fitbase' then
      return exists (select 1 from public.an_fb_incremental i where i.object_path = p_name)
          or exists (select 1 from public.an_fb_connections c where c.checks_path = p_name);
    when 'bug-reports' then
      return exists (select 1 from public.portal_bug_reports r
                      where r.attachments @> jsonb_build_array(jsonb_build_object('path', p_name)))
          or exists (select 1 from public.portal_bug_reports r
                      where r.attachments @> jsonb_build_array(jsonb_build_object('thumb', p_name)));
    else
      return true;
  end case;
end;
$$;

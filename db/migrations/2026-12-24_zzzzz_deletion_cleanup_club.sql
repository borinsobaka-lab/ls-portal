-- Удалённое безвозвратно не оставляет следов: картинки «Клуба» и приложения,
-- опрос и уведомления удалённого сообщения (проверка владельца 2026-12-24).
--
-- Уборка 2026-11-08 (…_zzzz_deletion_cleanup.sql) писалась до переноса клуба
-- из Base40 и его бакетов не знала: картинка новости, услуги, абонемента,
-- фото тренера и тренировки, фото «О нас», иконка приложения, аватарка
-- клиента и фото диагностики тела оставались в Storage навсегда — и после
-- замены, и после удаления записи. Теперь они идут в ту же очередь
-- `storage_purge_queue`: триггер ставит файл при удалении строки и при
-- замене картинки, сервер стирает его, только если на него больше ничто не
-- ссылается (`storage_file_referenced` — та же картинка может стоять у
-- слитой строки каталога или у второй карточки клиента). Суточная страховка
-- (`storage_gc_candidates`) подбирает и то, что осиротело раньше, и
-- загруженное, но не сохранённое (файлы старше 7 дней без ссылок).
--
-- Архив и корзина не трогаются: строка на месте — файл на месте.
--
-- Там же: удалённое сообщение чата уносит свой опрос (вопрос, варианты,
-- голоса) и отметки «Прочитал», удалённые сообщение и комментарий задачи —
-- свой текст из уведомлений и неотправленных писем и сообщений в мессенджер.

-- ── Пути файлов строки ──────────────────────────────────────────────────────
-- Значения колонок: путь в бакете или полный адрес (…/<бакет>/<путь>); текст,
-- массив текста или массив объектов с `path`. Внешние адреса пропускаются.
create or replace function public.storage_row_paths(p_bucket text, p_row jsonb, p_cols text[])
returns text[]
language sql
immutable
set search_path = public
as $$
  select coalesce(array_agg(distinct x.path), '{}')
    from (
      select regexp_replace(regexp_replace(v.raw, '^.*/' || p_bucket || '/', ''), '[?#].*$', '') as path
        from unnest(p_cols) col
        cross join lateral (
          select p_row ->> col as raw
           where jsonb_typeof(p_row -> col) = 'string'
          union all
          select case jsonb_typeof(e) when 'string' then e #>> '{}'
                                      when 'object' then e ->> 'path' end
            from jsonb_array_elements(
                   case when jsonb_typeof(p_row -> col) = 'array' then p_row -> col else '[]'::jsonb end) e
        ) v
       where coalesce(v.raw, '') <> ''
    ) x
   where x.path <> '' and x.path !~* '^https?:' and x.path not like '%..%'
$$;

revoke all on function public.storage_row_paths(text, jsonb, text[]) from public, anon, authenticated;

-- Триггер: бакет и колонки — аргументами. Удалённая строка — все её файлы,
-- изменённая — те, которых в новой строке нет.
create or replace function public.storage_columns_purge_aud()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_bucket text := tg_argv[0];
  v_cols text[] := tg_argv[1:];
  v_old text[] := public.storage_row_paths(v_bucket, to_jsonb(old), v_cols);
  v_new text[] := '{}';
begin
  if cardinality(v_old) = 0 then
    return null;
  end if;
  if tg_op = 'UPDATE' then
    v_new := public.storage_row_paths(v_bucket, to_jsonb(new), v_cols);
  end if;
  perform public.storage_purge_enqueue(v_bucket,
    array(select x from unnest(v_old) x where not x = any (v_new)));
  return null;
end;
$$;

revoke all on function public.storage_columns_purge_aud() from public, anon, authenticated;

drop trigger if exists news_files_purge_aud on public.news;
create trigger news_files_purge_aud
  after delete or update of image_url, banner_url on public.news
  for each row execute function public.storage_columns_purge_aud('news-media', 'image_url', 'banner_url');

drop trigger if exists services_files_purge_aud on public.services;
create trigger services_files_purge_aud
  after delete or update of image_url, banner_url on public.services
  for each row execute function public.storage_columns_purge_aud('services-media', 'image_url', 'banner_url');

drop trigger if exists memberships_files_purge_aud on public.memberships;
create trigger memberships_files_purge_aud
  after delete or update of cover_url on public.memberships
  for each row execute function public.storage_columns_purge_aud('memberships-media', 'cover_url');

drop trigger if exists trainers_files_purge_aud on public.trainers;
create trigger trainers_files_purge_aud
  after delete or update of photo_url on public.trainers
  for each row execute function public.storage_columns_purge_aud('trainer-photos', 'photo_url');

drop trigger if exists workouts_files_purge_aud on public.workouts;
create trigger workouts_files_purge_aud
  after delete or update of photo_url on public.workouts
  for each row execute function public.storage_columns_purge_aud('workout-photos', 'photo_url');

-- Аватарка клиента из приложения — папка {учётная запись}/ бакета avatars.
drop trigger if exists clients_files_purge_aud on public.clients;
create trigger clients_files_purge_aud
  after delete or update of photo_url on public.clients
  for each row execute function public.storage_columns_purge_aud('avatars', 'photo_url');

drop trigger if exists body_diagnostics_files_purge_aud on public.body_diagnostics;
create trigger body_diagnostics_files_purge_aud
  after delete or update of photo_paths on public.body_diagnostics
  for each row execute function public.storage_columns_purge_aud('body-diagnostics', 'photo_paths');

drop trigger if exists app_about_settings_files_purge_aud on public.app_about_settings;
create trigger app_about_settings_files_purge_aud
  after delete or update of cover_photo_path, first_studio_photos, second_studio_photos,
                            community_photo_path, massage_photos, instagram_posts
  on public.app_about_settings
  for each row execute function public.storage_columns_purge_aud('studio-photos',
    'cover_photo_path', 'first_studio_photos', 'second_studio_photos',
    'community_photo_path', 'massage_photos', 'instagram_posts');

drop trigger if exists studio_app_settings_files_purge_aud on public.studio_app_settings;
create trigger studio_app_settings_files_purge_aud
  after delete or update of photo_path on public.studio_app_settings
  for each row execute function public.storage_columns_purge_aud('studio-photos', 'photo_path');

-- Иконка приложения — папка с нарезанными PNG: новая загрузка — новая папка.
create or replace function public.app_icons_purge_aud()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(old.app_icon_path, '') <> ''
     and (tg_op = 'DELETE' or new.app_icon_path is distinct from old.app_icon_path) then
    perform public.storage_purge_enqueue_prefix('app-icons', btrim(old.app_icon_path, '/') || '/');
  end if;
  return null;
end;
$$;

revoke all on function public.app_icons_purge_aud() from public, anon, authenticated;

drop trigger if exists app_install_settings_icons_purge_aud on public.app_install_settings;
create trigger app_install_settings_icons_purge_aud
  after delete or update of app_icon_path on public.app_install_settings
  for each row execute function public.app_icons_purge_aud();

drop trigger if exists club_settings_icons_purge_aud on public.club_settings;
create trigger club_settings_icons_purge_aud
  after delete or update of app_icon_path on public.club_settings
  for each row execute function public.app_icons_purge_aud();

-- Файл аватарки клиента по адресу в карточке — индексом (страховка проверяет
-- каждый файл бакета).
create index if not exists clients_photo_file_idx
  on public.clients ((substring(photo_url from '/avatars/(.*)$')))
  where photo_url is not null;

-- ── На файл ещё ссылаются? ──────────────────────────────────────────────────
-- Актуальное определение (прежнее — 2026-12-17_zzzzzzzz_task_no_templates.sql):
-- добавлены бакеты клуба и приложения, аватарки клиентов.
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
          or exists (select 1 from public.task_files f where f.thumb_path = p_name)
          or exists (select 1 from public.task_comments c
                      where c.attachments @> jsonb_build_array(jsonb_build_object('path', p_name)))
          or exists (select 1 from public.task_comments c
                      where c.attachments @> jsonb_build_array(jsonb_build_object('thumb', p_name)));
    when 'kb-media' then
      if p_name not like 'tasks/%' then
        return true;
      end if;
      return exists (select 1 from public.tasks t
                      where t.description is not null
                        and strpos(t.description::text, 'kbfile:' || p_name) > 0)
          or exists (select 1 from public.task_recurrences tr
                      where strpos(tr.task::text, 'kbfile:' || p_name) > 0);
    when 'avatars' then
      if p_name like 'staff/%' then
        return exists (select 1 from public.profiles p where p.avatar_url = p_name);
      end if;
      return exists (select 1 from public.clients c
                      where c.photo_url is not null
                        and substring(c.photo_url from '/avatars/(.*)$') = p_name)
          or exists (select 1 from public.clients c where c.photo_url = p_name);
    when 'studio-logos' then
      return exists (select 1 from public.studios s
                      where s.logo_url = p_name or s.photo_url = p_name
                         or s.logo_url like '%/studio-logos/' || p_name
                         or s.photo_url like '%/studio-logos/' || p_name);
    when 'news-media' then
      return exists (select 1 from public.news n
                      where p_name = any (public.storage_row_paths('news-media', to_jsonb(n),
                                            array['image_url', 'banner_url'])));
    when 'services-media' then
      return exists (select 1 from public.services s
                      where p_name = any (public.storage_row_paths('services-media', to_jsonb(s),
                                            array['image_url', 'banner_url'])));
    when 'memberships-media' then
      return exists (select 1 from public.memberships m
                      where m.cover_url = p_name or m.cover_url like '%/memberships-media/' || p_name);
    when 'trainer-photos' then
      return exists (select 1 from public.trainers t
                      where t.photo_url = p_name or t.photo_url like '%/trainer-photos/' || p_name);
    when 'workout-photos' then
      return exists (select 1 from public.workouts w
                      where w.photo_url = p_name or w.photo_url like '%/workout-photos/' || p_name);
    when 'studio-photos' then
      return exists (select 1 from public.app_about_settings a
                      where p_name = any (public.storage_row_paths('studio-photos', to_jsonb(a),
                                            array['cover_photo_path', 'first_studio_photos',
                                                  'second_studio_photos', 'community_photo_path',
                                                  'massage_photos', 'instagram_posts'])))
          or exists (select 1 from public.studio_app_settings s
                      where s.photo_path = p_name or s.photo_path like '%/studio-photos/' || p_name);
    when 'app-icons' then
      return exists (select 1 from public.app_install_settings s
                      where coalesce(s.app_icon_path, '') <> ''
                        and left(p_name, char_length(btrim(s.app_icon_path, '/')) + 1)
                            = btrim(s.app_icon_path, '/') || '/')
          or exists (select 1 from public.club_settings s
                      where coalesce(s.app_icon_path, '') <> ''
                        and left(p_name, char_length(btrim(s.app_icon_path, '/')) + 1)
                            = btrim(s.app_icon_path, '/') || '/');
    when 'body-diagnostics' then
      return exists (select 1 from public.body_diagnostics d where p_name = any (d.photo_paths));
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

revoke all on function public.storage_file_referenced(text, text) from public, anon, authenticated;
grant execute on function public.storage_file_referenced(text, text) to service_role;

-- Суточная страховка — и по бакетам клуба и приложения (запас 7 дней: форму
-- с загруженной картинкой могут сохранить не сразу).
create or replace function public.storage_gc_candidates(p_limit integer default 1000)
returns table (bucket_id text, name text)
language sql
stable
security definer
set search_path = public, storage
as $$
  select o.bucket_id, o.name
    from storage.objects o
   where o.bucket_id in ('chat-files', 'task-files', 'avatars', 'studio-logos',
                         'an-onec', 'an-content', 'an-fitbase', 'bug-reports',
                         'news-media', 'services-media', 'memberships-media',
                         'trainer-photos', 'workout-photos', 'studio-photos',
                         'app-icons', 'body-diagnostics')
     and o.created_at < now() - make_interval(days => case
           when o.bucket_id = 'avatars' and o.name like 'staff/%' then 2
           when o.bucket_id in ('an-onec', 'an-content') then 2
           when o.bucket_id = 'an-fitbase' then 3
           when o.bucket_id = 'bug-reports' then 1
           else 7 end)
     and not public.storage_file_referenced(o.bucket_id, o.name)
   order by o.created_at
   limit least(greatest(coalesce(p_limit, 1000), 1), 5000)
$$;

revoke all on function public.storage_gc_candidates(integer) from public, anon, authenticated;
grant execute on function public.storage_gc_candidates(integer) to service_role;

-- ── Текст удалённого — из уведомлений ───────────────────────────────────────
-- Уведомление о сообщении или комментарии, которого больше нет: одиночное
-- непрочитанное убирается, прочее остаётся строкой без текста; неотправленные
-- письма и сообщения в мессенджер не уходят. p_users — кому оно могло прийти.
create or replace function public.notif_scrub_deleted(p_users uuid[], p_url text, p_body text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_feed uuid[];
begin
  if p_url is null or coalesce(cardinality(p_users), 0) = 0 then
    return;
  end if;
  with gone as (
    delete from public.notif_items n
     where n.user_id = any (p_users) and n.url = p_url
       and n.read_at is null and n.count = 1
    returning n.user_id, n.feed
  )
  select array_agg(distinct g.user_id) filter (where g.feed) into v_feed from gone g;

  update public.notif_items n
     set body = p_body
   where n.user_id = any (p_users) and n.url = p_url and n.body is distinct from p_body;

  delete from public.portal_email_deliveries d
   where d.user_id = any (p_users) and d.url = p_url and d.status = 'pending';
  delete from public.messenger_deliveries d
   where d.user_id = any (p_users) and d.url = p_url and d.status = 'pending';

  if v_feed is not null then
    perform public.portal_shell_broadcast(u, array['notifications']) from unnest(v_feed) u;
  end if;
end;
$$;

revoke all on function public.notif_scrub_deleted(uuid[], text, text) from public, anon, authenticated;

-- Удалённое сообщение чата: опрос с голосами, отметки «Прочитал», уведомления.
create or replace function public.chat_messages_deleted_au()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.chat_polls where message_id = new.id;
  delete from public.chat_message_acks where message_id = new.id;
  perform public.notif_scrub_deleted(
    array(select m.user_id from public.chat_members m where m.chat_id = new.chat_id),
    '/chats/' || new.chat_id || '?m=' || new.seq,
    'Сообщение удалено');
  return null;
end;
$$;

revoke all on function public.chat_messages_deleted_au() from public, anon, authenticated;

drop trigger if exists chat_messages_deleted_au on public.chat_messages;
create trigger chat_messages_deleted_au
  after update of deleted_at on public.chat_messages
  for each row when (old.deleted_at is null and new.deleted_at is not null)
  execute function public.chat_messages_deleted_au();

-- Удалённый комментарий задачи: уведомления о нём.
create or replace function public.task_comments_deleted_au()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.notif_scrub_deleted(
    array(select m.user_id from public.task_members m where m.task_id = new.task_id
          union
          select c.author_id from public.task_comments c
           where c.task_id = new.task_id and c.author_id is not null),
    '/tasks/' || (select t.number from public.tasks t where t.id = new.task_id)
      || '?comment=' || new.id,
    'Комментарий удалён');
  return null;
end;
$$;

revoke all on function public.task_comments_deleted_au() from public, anon, authenticated;

drop trigger if exists task_comments_deleted_au on public.task_comments;
create trigger task_comments_deleted_au
  after update of deleted_at on public.task_comments
  for each row when (old.deleted_at is null and new.deleted_at is not null)
  execute function public.task_comments_deleted_au();

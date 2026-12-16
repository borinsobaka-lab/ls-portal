-- ============================================================================
-- «Сообщить об ошибке» — скриншоты и видео (решение владельца 2026-12-16):
-- к сообщению можно приложить до 5 файлов (картинки и видео), суперадминистратор
-- смотрит их в «Сообщениях об ошибках».
--
-- Файлы — закрытый бакет `bug-reports`, папка — автор (`<человек>/<uuid>.<расш.>`,
-- рядом миниатюра картинки `<имя>.thumb.webp`). Пишет только человек портала
-- в свою папку; читает автор свои и portal.admin — все. У сообщения —
-- `attachments` jsonb: [{path, name, mime, size, thumb?, width?, height?}],
-- проверяет portal_bug_report_submit (только своя папка, не больше 5).
-- Удалённое сообщение уносит файлы (storage_purge_queue); файлы, так и не
-- приложенные к сообщению, стирает суточная уборка (storage_gc_candidates).
-- Актуальные определения portal_bug_report_submit, portal_bug_reports_list,
-- storage_file_referenced, storage_gc_candidates — здесь. Идемпотентно.
-- ============================================================================

alter table public.portal_bug_reports
  add column if not exists attachments jsonb not null default '[]'::jsonb;

alter table public.portal_bug_reports
  drop constraint if exists portal_bug_reports_attachments_check;
alter table public.portal_bug_reports
  add constraint portal_bug_reports_attachments_check
  check (jsonb_typeof(attachments) = 'array' and jsonb_array_length(attachments) <= 5);

-- Бакет: до 200 МБ на файл (видео), закрытый.
insert into storage.buckets (id, name, public, file_size_limit)
values ('bug-reports', 'bug-reports', false, 209715200)
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit;

create or replace function public.bug_report_file_allowed(p_name text, p_write boolean default false)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null or not public.is_portal_user(v_uid) then
    return false;
  end if;
  if split_part(coalesce(p_name, ''), '/', 1) = v_uid::text then
    return true;
  end if;
  return not p_write and public.access_has_right(v_uid, 'portal.admin');
end;
$$;

revoke all on function public.bug_report_file_allowed(text, boolean) from public, anon;
grant execute on function public.bug_report_file_allowed(text, boolean) to authenticated;

drop policy if exists "bug-reports read" on storage.objects;
create policy "bug-reports read" on storage.objects
  for select to authenticated
  using (bucket_id = 'bug-reports' and public.bug_report_file_allowed(name));

drop policy if exists "bug-reports insert" on storage.objects;
create policy "bug-reports insert" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'bug-reports' and public.bug_report_file_allowed(name, true));

-- Вложения сообщения: только файлы своей папки, известные поля, до 5.
create or replace function public.bug_report_clean_attachments(p_uid uuid, p_files jsonb)
returns jsonb
language sql
immutable
set search_path = public
as $$
  select coalesce(jsonb_agg(x.f order by x.ord), '[]'::jsonb)
    from (
      select a.ord,
             jsonb_strip_nulls(jsonb_build_object(
               'path', a.v ->> 'path',
               'name', left(coalesce(nullif(btrim(a.v ->> 'name'), ''), 'файл'), 200),
               'mime', left(coalesce(a.v ->> 'mime', ''), 100),
               'size', case when jsonb_typeof(a.v -> 'size') = 'number'
                            then greatest((a.v ->> 'size')::numeric, 0)::bigint end,
               'thumb', case when a.v ->> 'thumb' like p_uid::text || '/%'
                                  and a.v ->> 'thumb' not like '%..%'
                             then a.v ->> 'thumb' end,
               'width', case when jsonb_typeof(a.v -> 'width') = 'number'
                                  and (a.v ->> 'width')::numeric between 1 and 100000
                             then (a.v ->> 'width')::numeric::int end,
               'height', case when jsonb_typeof(a.v -> 'height') = 'number'
                                   and (a.v ->> 'height')::numeric between 1 and 100000
                              then (a.v ->> 'height')::numeric::int end
             )) as f
        from jsonb_array_elements(
               case when jsonb_typeof(p_files) = 'array' then p_files else '[]'::jsonb end
             ) with ordinality a(v, ord)
       where jsonb_typeof(a.v) = 'object'
         and a.v ->> 'path' like p_uid::text || '/%'
         and a.v ->> 'path' not like '%..%'
         and char_length(a.v ->> 'path') <= 500
       order by a.ord
       limit 5
    ) x
$$;

revoke all on function public.bug_report_clean_attachments(uuid, jsonb) from public, anon, authenticated;

-- Отправить сообщение — любой человек портала; p_attachments — файлы из бакета.
drop function if exists public.portal_bug_report_submit(text, text, text, text, text, text);
create or replace function public.portal_bug_report_submit(
  p_page_path text,
  p_page_title text,
  p_message text,
  p_app_version text default null,
  p_user_agent text default null,
  p_viewport text default null,
  p_attachments jsonb default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_message text := btrim(coalesce(p_message, ''));
  v_files jsonb;
  v_id uuid;
begin
  if v_uid is null or not public.is_portal_user(v_uid) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  v_files := public.bug_report_clean_attachments(v_uid, p_attachments);
  if v_message = '' and jsonb_array_length(v_files) > 0 then
    v_message := 'Без описания — см. вложения';
  end if;
  if v_message = '' then
    raise exception 'bug_report_empty' using errcode = '22023';
  end if;
  if (select count(*) from public.portal_bug_reports
       where user_id = v_uid and created_at > now() - interval '1 hour') >= 20 then
    raise exception 'bug_report_rate_limit' using errcode = '54000';
  end if;

  insert into public.portal_bug_reports (
    user_id, author_name, author_email, page_path, page_title, message,
    app_version, user_agent, viewport, attachments
  )
  select v_uid,
         nullif(btrim(p.full_name), ''),
         nullif(btrim(p.email), ''),
         left(coalesce(nullif(btrim(p_page_path), ''), '/'), 2000),
         left(nullif(btrim(p_page_title), ''), 300),
         left(v_message, 5000),
         left(nullif(btrim(p_app_version), ''), 40),
         left(nullif(btrim(p_user_agent), ''), 1000),
         left(nullif(btrim(p_viewport), ''), 40),
         v_files
    from (select 1) one
    left join public.profiles p on p.id = v_uid
  returning id into v_id;
  return v_id;
end;
$$;

revoke all on function public.portal_bug_report_submit(text, text, text, text, text, text, jsonb) from public, anon;
grant execute on function public.portal_bug_report_submit(text, text, text, text, text, text, jsonb) to authenticated;

-- Список для суперадминистратора — с вложениями.
drop function if exists public.portal_bug_reports_list(text);
create or replace function public.portal_bug_reports_list(p_status text default null)
returns table (
  id uuid,
  user_id uuid,
  author_name text,
  author_email text,
  page_path text,
  page_title text,
  message text,
  app_version text,
  user_agent text,
  viewport text,
  created_at timestamptz,
  resolved_at timestamptz,
  resolved_by_name text,
  attachments jsonb
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.access_has_right(auth.uid(), 'portal.admin') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return query
    select r.id, r.user_id, r.author_name, r.author_email, r.page_path, r.page_title,
           r.message, r.app_version, r.user_agent, r.viewport, r.created_at,
           r.resolved_at, r.resolved_by_name, r.attachments
      from public.portal_bug_reports r
     where p_status is null
        or (p_status = 'open' and r.resolved_at is null)
        or (p_status = 'resolved' and r.resolved_at is not null)
     order by (r.resolved_at is null) desc, r.created_at desc
     limit 1000;
end;
$$;

revoke all on function public.portal_bug_reports_list(text) from public, anon;
grant execute on function public.portal_bug_reports_list(text) to authenticated;

-- Удалённое сообщение уносит свои файлы.
create or replace function public.portal_bug_reports_files_ad()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.storage_purge_enqueue('bug-reports', array(
    select f ->> 'path' from jsonb_array_elements(old.attachments) f
    union all
    select f ->> 'thumb' from jsonb_array_elements(old.attachments) f
  ));
  return old;
end;
$$;

revoke all on function public.portal_bug_reports_files_ad() from public, anon, authenticated;

drop trigger if exists portal_bug_reports_files_ad on public.portal_bug_reports;
create trigger portal_bug_reports_files_ad
  after delete on public.portal_bug_reports
  for each row execute function public.portal_bug_reports_files_ad();

create index if not exists portal_bug_reports_attachments_idx
  on public.portal_bug_reports using gin (attachments jsonb_path_ops);

-- Ссылка на файл — и из сообщения об ошибке.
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
                      where s.attachments @> jsonb_build_array(jsonb_build_object('thumb', p_name)));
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

revoke all on function public.storage_file_referenced(text, text) from public, anon, authenticated;
grant execute on function public.storage_file_referenced(text, text) to service_role;

-- Файлы, так и не приложенные к сообщению (окно закрыли), — через сутки.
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
                         'an-onec', 'an-content', 'an-fitbase', 'bug-reports')
     and (o.bucket_id <> 'avatars' or o.name like 'staff/%')
     and o.created_at < now() - make_interval(days => case o.bucket_id
           when 'chat-files' then 7 when 'task-files' then 7 when 'studio-logos' then 7
           when 'an-fitbase' then 3 when 'bug-reports' then 1 else 2 end)
     and not public.storage_file_referenced(o.bucket_id, o.name)
   order by o.created_at
   limit least(greatest(coalesce(p_limit, 1000), 1), 5000)
$$;

revoke all on function public.storage_gc_candidates(integer) from public, anon, authenticated;
grant execute on function public.storage_gc_candidates(integer) to service_role;

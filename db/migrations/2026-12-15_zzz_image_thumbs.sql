-- Миниатюры картинок в чатах и задачах (решение владельца 2026-12-15).
--
-- Раньше фото в чатах и файлах задач хранились и показывались оригиналами:
-- снимок с телефона на 3–5 МБ грузился ради маленькой плитки. Теперь портал
-- до загрузки делает картинке миниатюру (~480 px, WebP, 20–40 КБ) и кладёт её
-- рядом с файлом в ту же папку бакета (`<папка>/<имя>.thumb.webp`); картинку,
-- отправленную в чат «как фото», ещё и сжимает (сам сохраняемый файл),
-- «как файл» — сохраняет оригиналом. Плитка грузит миниатюру, файл — по
-- нажатию. Код — apps/admin/src/lib/image-shrink.ts.
--
-- В базе:
-- • Чаты: у вложения сообщения — `thumb` (путь миниатюры в `chat-files`) и
--   размеры `width` / `height`. `chat_check_attachments` пропускает `thumb`
--   только у картинки (`mime` image/*) и только из той же папки, что сам
--   файл (то есть папки того же чата; `storage_thumb_ok`); неверная
--   миниатюра и размеры вне 1…100000 отбрасываются, файл принимается (как с
--   голосовыми). Прежнее определение — 2026-11-08_zzzzzzzzzzzzzz_chat_voice.sql.
-- • Миниатюру читают те же, кто читает сам файл, — и в чате, куда сообщение
--   переслали (`chat_file_allowed`; прежнее определение —
--   2026-11-08_zzzzzzzzzz_security_fixes.sql).
-- • Задачи: `task_files.thumb_path`; пишет `task_put_files` (из
--   `task_file_add` и постановки; прежнее определение — 2026-11-08_zz_tasks.sql),
--   отдаёт `task_json` (`files[].thumb`; прежнее определение —
--   2026-11-08_zzzzzzzzz_task_tags.sql), читают — как файл
--   (`task_file_allowed`: и миниатюру файла постановки `new/<человек>/`;
--   прежнее определение — 2026-11-08_zz_tasks.sql).
-- • Уборка: путь миниатюры — такая же ссылка, как путь файла
--   (`storage_file_referenced`; прежнее определение —
--   2026-11-08_zzzzzz_chat_scheduled_polls.sql) — суточная уборка
--   (`storage_gc_candidates`) миниатюры не стирает, пока есть сообщение,
--   отложенное сообщение или файл задачи. Уходит файл — уходит и миниатюра:
--   триггеры очереди `storage_purge_queue` ставят в неё оба пути
--   (`chat_messages_files_aud`, `task_files_purge_ad` — прежние определения в
--   2026-11-08_zzzz_deletion_cleanup.sql; `chat_scheduled_files_ad` —
--   2026-11-08_zzzzzz_chat_scheduled_polls.sql). Пока файл держит пересылка
--   или другая задача той же постановки, миниатюра тоже остаётся: её держит
--   та же строка. Удалённый чат и удалённая задача уносят папку целиком —
--   как раньше.
--
-- Прежние сообщения и файлы — без миниатюр, показываются как раньше.
-- Актуальные определения `chat_check_attachments`, `chat_file_allowed`,
-- `storage_file_referenced`, `chat_messages_files_aud`,
-- `chat_scheduled_files_ad`, `task_put_files`, `task_json`,
-- `task_file_allowed`, `task_files_purge_ad` — здесь.
-- Идемпотентно. Выполняет мигратор при старте портала (db/migrate.ts).
-- ============================================================================

-- 1. Общее ---------------------------------------------------------------------

-- Годится ли путь миниатюры: лежит в той же папке, что сам файл (не глубже),
-- не он сам, без «..», разумной длины.
create or replace function public.storage_thumb_ok(p_path text, p_thumb text)
returns boolean
language sql
immutable
as $$
  select coalesce(
    p_path is not null and p_thumb is not null
    and char_length(p_thumb) between 3 and 500
    and p_thumb <> p_path
    and p_thumb not like '%..%'
    and strpos(p_path, '/') > 0
    and left(p_thumb, char_length(regexp_replace(p_path, '[^/]+$', '')))
        = regexp_replace(p_path, '[^/]+$', '')
    and substr(p_thumb, char_length(regexp_replace(p_path, '[^/]+$', '')) + 1) ~ '^[^/]+$',
    false)
$$;

revoke all on function public.storage_thumb_ok(text, text) from public, anon, authenticated;
grant execute on function public.storage_thumb_ok(text, text) to service_role;

-- Пути вложений сообщения: файлы и их миниатюры.
create or replace function public.chat_attachment_paths(p_attachments jsonb)
returns text[]
language sql
immutable
as $$
  select coalesce(array_agg(v.p), '{}'::text[])
    from jsonb_array_elements(case when jsonb_typeof(p_attachments) = 'array'
                                   then p_attachments else '[]'::jsonb end) a
    cross join lateral (values (a->>'path'), (a->>'thumb')) v(p)
   where coalesce(v.p, '') <> ''
$$;

revoke all on function public.chat_attachment_paths(jsonb) from public, anon, authenticated;
grant execute on function public.chat_attachment_paths(jsonb) to service_role;

-- 2. Чаты ----------------------------------------------------------------------

create or replace function public.chat_check_attachments(p_chat uuid, p_attachments jsonb)
returns jsonb
language plpgsql
immutable
as $$
declare
  a jsonb;
  v_voice boolean;
  v_image boolean;
  out jsonb := '[]'::jsonb;
begin
  if p_attachments is null or jsonb_typeof(p_attachments) <> 'array' then
    return '[]'::jsonb;
  end if;
  if jsonb_array_length(p_attachments) > 20 then
    raise exception 'chat_too_many_files' using errcode = '22023';
  end if;
  for a in select * from jsonb_array_elements(p_attachments) loop
    if jsonb_typeof(a) <> 'object' or coalesce(a->>'path', '') not like p_chat::text || '/%'
       or char_length(a->>'path') > 500 or coalesce(a->>'name', '') = '' then
      raise exception 'chat_file_invalid' using errcode = '22023';
    end if;
    v_voice := coalesce(a->'voice' = 'true'::jsonb, false)
               and coalesce(a->>'mime', '') like 'audio/%';
    v_image := coalesce(a->>'mime', '') like 'image/%';
    out := out || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
      'path', a->>'path',
      'name', left(a->>'name', 200),
      'mime', left(coalesce(a->>'mime', 'application/octet-stream'), 100),
      'size', case when jsonb_typeof(a->'size') = 'number' then (a->>'size')::bigint end,
      'width', case
        when jsonb_typeof(a->'width') = 'number' and (a->>'width')::numeric between 1 and 100000
        then round((a->>'width')::numeric)::int
      end,
      'height', case
        when jsonb_typeof(a->'height') = 'number' and (a->>'height')::numeric between 1 and 100000
        then round((a->>'height')::numeric)::int
      end,
      -- Миниатюра — только у картинки и только рядом с файлом (папка этого чата).
      'thumb', case
        when v_image and jsonb_typeof(a->'thumb') = 'string'
         and public.storage_thumb_ok(a->>'path', a->>'thumb')
        then a->>'thumb'
      end,
      'voice', case when v_voice then true end,
      'duration', case
        when v_voice and jsonb_typeof(a->'duration') = 'number'
         and (a->>'duration')::numeric between 0 and 7200
        then round((a->>'duration')::numeric, 1)
      end,
      'waveform', case when v_voice then public.chat_voice_waveform(a->'waveform') end)));
  end loop;
  return out;
end;
$$;

-- Файл или миниатюру читает участник чата папки или чата, где есть сообщение
-- с этим файлом (пересылка без копий).
create or replace function public.chat_file_allowed(p_name text, p_write boolean default false)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_folder text := split_part(coalesce(p_name, ''), '/', 1);
  v_uid uuid := auth.uid();
begin
  if v_uid is null or not public.is_portal_user(v_uid) then
    return false;
  end if;
  if v_folder ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     and exists (select 1 from public.chat_members
                  where chat_id = v_folder::uuid and user_id = v_uid) then
    return true;
  end if;
  if p_write then
    return false;
  end if;
  return exists (
    select 1
      from public.chat_messages m
      join public.chat_members cm on cm.chat_id = m.chat_id and cm.user_id = v_uid
     where (m.attachments @> jsonb_build_array(jsonb_build_object('path', p_name))
            or m.attachments @> jsonb_build_array(jsonb_build_object('thumb', p_name)))
       and m.deleted_at is null
  );
end;
$$;

-- Сообщение удалено или из него убрали файл — проверить файл и миниатюру.
create or replace function public.chat_messages_files_aud()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old text[];
  v_new text[] := '{}';
begin
  if jsonb_typeof(old.attachments) <> 'array' or jsonb_array_length(old.attachments) = 0 then
    return null;
  end if;
  v_old := public.chat_attachment_paths(old.attachments);
  if tg_op = 'UPDATE' then
    v_new := public.chat_attachment_paths(new.attachments);
  end if;
  perform public.storage_purge_enqueue('chat-files',
    array(select x from unnest(v_old) x where not x = any (v_new)));
  return null;
end;
$$;

-- Удалённое отложенное (отправлено, отменено, чат удалён) — файлы и миниатюры
-- в очередь стирания; у отправленного их держит сообщение.
create or replace function public.chat_scheduled_files_ad()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if jsonb_array_length(old.attachments) > 0 and to_regclass('public.storage_purge_queue') is not null then
    perform public.storage_purge_enqueue('chat-files', public.chat_attachment_paths(old.attachments));
  end if;
  return old;
end;
$$;

-- 3. Задачи --------------------------------------------------------------------

alter table public.task_files add column if not exists thumb_path text;
do $$
begin
  if not exists (select 1 from pg_constraint
                  where conname = 'task_files_thumb_path_check'
                    and conrelid = 'public.task_files'::regclass) then
    alter table public.task_files add constraint task_files_thumb_path_check
      check (thumb_path is null or char_length(thumb_path) between 3 and 500);
  end if;
end;
$$;
create index if not exists task_files_thumb_path_idx
  on public.task_files (thumb_path) where thumb_path is not null;

-- Файлы [{path, name, mime, size, width, height, thumb}]: из папки задачи или
-- из своей папки постановки `new/<человек>/`; миниатюра — только у картинки и
-- только рядом с файлом, неверная — без неё.
create or replace function public.task_put_files(p_task uuid, p_actor uuid, p_files jsonb)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  f jsonb;
  n integer := 0;
  v_path text;
  v_mime text;
begin
  for f in select * from jsonb_array_elements(case when jsonb_typeof(p_files) = 'array' then p_files else '[]' end)
  loop
    v_path := coalesce(f->>'path', '');
    if not (v_path like p_task::text || '/%' or v_path like 'new/' || p_actor::text || '/%')
       or v_path like '%..%' then
      raise exception 'task_bad_file' using errcode = '22023';
    end if;
    n := n + 1;
    exit when n > 50;
    v_mime := left(coalesce(nullif(f->>'mime', ''), 'application/octet-stream'), 200);
    insert into public.task_files (task_id, path, name, mime, size, width, height, thumb_path,
                                   uploaded_by)
    values (p_task, v_path, left(coalesce(nullif(f->>'name', ''), 'файл'), 300),
            v_mime,
            greatest(coalesce((f->>'size')::bigint, 0), 0),
            nullif(f->>'width', '')::int, nullif(f->>'height', '')::int,
            case when v_mime like 'image/%' and jsonb_typeof(f->'thumb') = 'string'
                  and public.storage_thumb_ok(v_path, f->>'thumb')
                 then f->>'thumb' end,
            p_actor);
  end loop;
  return n;
end;
$$;

-- Карточка задачи: у файла — и миниатюра (`thumb`).
create or replace function public.task_json(t public.tasks, p_uid uuid, p_full boolean default false)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v jsonb;
  s public.task_user_state;
  v_roles text[];
begin
  select * into s from public.task_user_state where task_id = t.id and user_id = p_uid;
  if p_full then
    v_roles := public.task_roles(t.id, p_uid);
  else
    select coalesce(array_agg(role order by role), '{}') into v_roles
      from public.task_members where task_id = t.id and user_id = p_uid;
  end if;
  v := jsonb_build_object(
    'id', t.id, 'number', t.number, 'title', t.title, 'status', t.status, 'urgent', t.urgent,
    'deadline', t.deadline, 'requires_review', t.requires_review, 'created_by', t.created_by,
    'created_at', t.created_at, 'updated_at', t.updated_at, 'completed_at', t.completed_at,
    'batch_id', t.batch_id, 'chat_id', t.chat_id,
    'project_id', t.project_id, 'stage_id', t.stage_id, 'recurrence_id', t.recurrence_id,
    'parent_id', t.parent_id,
    'parent_number', (select pt.number from public.tasks pt where pt.id = t.parent_id),
    'subtasks_total', (select count(*) from public.tasks st where st.parent_id = t.id),
    'subtasks_done', (select count(*) from public.tasks st
                       where st.parent_id = t.id and st.status in ('done', 'cancelled')),
    'result_required', t.result_required,
    'has_result', t.result_text is not null,
    'tags', coalesce((select jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'color', g.color)
                                       order by lower(g.name))
                        from public.task_tag_links l join public.task_tags g on g.id = l.tag_id
                       where l.task_id = t.id), '[]'),
    'project', case when t.project_id is not null then public.task_project_brief(t.project_id) end,
    'members', coalesce((select jsonb_agg(jsonb_build_object('user_id', m.user_id, 'role', m.role)
                                          order by m.added_at, m.user_id)
                           from public.task_members m where m.task_id = t.id), '[]'),
    'my_roles', to_jsonb(v_roles),
    'notify', coalesce(s.notify, 'all'),
    'unseen', s.seen_at is null or s.seen_at < t.activity_at,
    'check_total', (select count(*) from public.task_checklist_items i where i.task_id = t.id),
    'check_done', (select count(*) from public.task_checklist_items i
                    where i.task_id = t.id and i.done_at is not null),
    'files_count', (select count(*) from public.task_files f where f.task_id = t.id)
  );
  if t.batch_id is not null then
    v := v || jsonb_build_object('batch', (
      select jsonb_build_object(
               'total', count(*),
               'done', count(*) filter (where b.status = 'done'),
               'cancelled', count(*) filter (where b.status = 'cancelled'),
               'overdue', count(*) filter (where b.status not in ('done', 'cancelled')
                                             and b.deadline < now()))
        from public.tasks b where b.batch_id = t.batch_id));
  end if;
  if p_full then
    v := v || jsonb_build_object(
      'description', t.description,
      'deadline_rule', public.task_deadline_rule_of(t.id),
      'result', case when t.result_text is not null then
                  jsonb_build_object('text', t.result_text, 'by', t.result_by, 'at', t.result_at) end,
      'parent', case when t.parent_id is null then null
                     when cardinality(public.task_roles(t.parent_id, p_uid)) > 0 then
                       (select public.task_brief(pt) from public.tasks pt where pt.id = t.parent_id)
                     else jsonb_build_object('number', (select pt.number from public.tasks pt
                                                         where pt.id = t.parent_id), 'hidden', true) end,
      'subtasks', coalesce((
        select jsonb_agg(public.task_brief(st) order by st.created_at, st.number)
          from public.tasks st
         where st.parent_id = t.id and cardinality(public.task_roles(st.id, p_uid)) > 0), '[]'),
      'source', case when t.source_chat_id is not null
                      and public.chat_role(t.source_chat_id, p_uid) is not null then
                  jsonb_build_object('chat_id', t.source_chat_id, 'seq', t.source_seq) end,
      'checklists', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', cl.id, 'title', cl.title,
                 'items', coalesce((
                   select jsonb_agg(jsonb_build_object(
                            'id', i.id, 'text', i.text, 'assignee_id', i.assignee_id,
                            'done_at', i.done_at, 'done_by', i.done_by)
                          order by i.sort_order, i.created_at)
                     from public.task_checklist_items i where i.checklist_id = cl.id), '[]'))
               order by cl.sort_order, cl.created_at)
          from public.task_checklists cl where cl.task_id = t.id), '[]'),
      'files', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', f.id, 'path', f.path, 'name', f.name, 'mime', f.mime, 'size', f.size,
                 'width', f.width, 'height', f.height, 'thumb', f.thumb_path,
                 'uploaded_by', f.uploaded_by, 'created_at', f.created_at)
               order by f.created_at)
          from public.task_files f where f.task_id = t.id), '[]'),
      'reminders', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', r.id, 'remind_at', r.remind_at, 'before_minutes', r.before_minutes,
                 'sent_at', r.sent_at)
               order by r.remind_at)
          from public.task_reminders r where r.task_id = t.id and r.user_id = p_uid), '[]'));
  end if;
  return v;
end;
$$;

-- Бакет task-files: папка — задача (видят её участники) или `new/<человек>/`
-- (файлы постановки до создания задачи); файл, записанный в задачи одной
-- постановки, и его миниатюру читают участники любой из них.
create or replace function public.task_file_allowed(p_name text, p_write boolean default false)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_folder text := split_part(coalesce(p_name, ''), '/', 1);
begin
  if v_uid is null or not public.is_portal_user(v_uid) then
    return false;
  end if;
  if v_folder = 'new' then
    return split_part(p_name, '/', 2) = v_uid::text
        or (not p_write and exists (
              select 1 from public.task_files f
               where (f.path = p_name or f.thumb_path = p_name)
                 and cardinality(public.task_roles(f.task_id, v_uid)) > 0));
  end if;
  if v_folder !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return false;
  end if;
  if p_write then
    return coalesce(public.task_roles(v_folder::uuid, v_uid)
                    && array['creator', 'manager', 'assignee', 'coassignee'], false);
  end if;
  return coalesce(cardinality(public.task_roles(v_folder::uuid, v_uid)) > 0, false);
end;
$$;

-- Убрали файл из задачи — проверить его и миниатюру (у постановки «отдельно
-- каждому» их держат и другие задачи).
create or replace function public.task_files_purge_ad()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.storage_purge_enqueue('task-files', array[old.path, old.thumb_path]);
  return null;
end;
$$;

-- 4. Уборка ----------------------------------------------------------------------

-- Держит ли что-то файл: путь миниатюры — такая же ссылка, как путь файла.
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
    else
      return true;
  end case;
end;
$$;

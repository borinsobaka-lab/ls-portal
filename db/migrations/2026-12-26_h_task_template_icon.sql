-- ============================================================================
-- Вид шаблона задачи — иконка на цветной подложке вместо картинки (решение
-- владельца 2026-12-25; картинка — 2026-12-25_zzzz_task_template_image.sql).
--
-- task_templates.icon — ключ иконки из набора портала (список —
-- apps/admin/src/lib/tasks/template-look.ts), color — ключ общей палитры
-- меток; null — вид подбирает портал. Картинки шаблонов больше не нужны:
-- файлы уходят в очередь стирания, колонка image_path удалена.
--
-- Действующие определения task_template_save, task_templates_list,
-- task_template_file, storage_file_referenced — здесь.
-- Идемпотентно. Тесты — db/task-templates.test.ts.
-- ============================================================================

alter table public.task_templates add column if not exists icon text;
alter table public.task_templates add column if not exists color text;

alter table public.task_templates drop constraint if exists task_templates_icon_check;
alter table public.task_templates add constraint task_templates_icon_check
  check (icon is null or icon ~ '^[a-z][a-z0-9-]{0,39}$');
alter table public.task_templates drop constraint if exists task_templates_color_check;
alter table public.task_templates add constraint task_templates_color_check
  check (color is null or color in ('green', 'yellow', 'orange', 'red', 'purple',
                                    'blue', 'sky', 'lime', 'pink', 'gray'));

comment on column public.task_templates.icon is
  'Иконка шаблона: ключ из lib/tasks/template-look.ts портала; null — по умолчанию';
comment on column public.task_templates.color is
  'Цвет подложки иконки: ключ общей палитры меток; null — подбирает портал';

do $$
begin
  if exists (select 1 from information_schema.columns
              where table_schema = 'public' and table_name = 'task_templates'
                and column_name = 'image_path') then
    execute $q$
      select public.storage_purge_enqueue('task-files',
        array(select image_path from public.task_templates where image_path is not null))
    $q$;
  end if;
end $$;

drop trigger if exists task_templates_image_aud on public.task_templates;
alter table public.task_templates drop column if exists image_path;

CREATE OR REPLACE FUNCTION public.task_template_save(p_id uuid, p jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := public.chat_require_portal();
  v_scope text := coalesce(nullif(p->>'scope', ''), 'personal');
  v_project uuid;
  v_task jsonb := case when jsonb_typeof(p->'task') = 'object' then p->'task' else '{}'::jsonb end;
  v_id uuid := p_id;
  v_old jsonb;
  v_files jsonb;
  v_required text[];
  v_targets integer;
  v_icon text;
  v_color text;
  tp public.task_templates;
begin
  if char_length(btrim(coalesce(p->>'name', ''))) not between 1 and 120 then
    raise exception 'template_name_invalid' using errcode = '22023';
  end if;
  if char_length(btrim(coalesce(v_task->>'title', ''))) not between 1 and 300 then
    raise exception 'task_title_invalid' using errcode = '22023';
  end if;
  if char_length(coalesce(p->>'description', '')) > 5000 then
    raise exception 'template_description_invalid' using errcode = '22023';
  end if;
  if v_scope not in ('personal', 'project', 'shared', 'custom') then
    raise exception 'template_forbidden' using errcode = '42501';
  end if;
  if v_scope = 'project' then
    v_project := nullif(p->>'project_id', '')::uuid;
    -- Задачи шаблона проекта — в этом проекте.
    v_task := v_task || jsonb_build_object('project_id', v_project);
  end if;
  if v_id is not null then
    select * into tp from public.task_templates where id = v_id for update;
    if not found or not public.task_template_editable(tp, v_uid) then
      raise exception 'template_forbidden' using errcode = '42501';
    end if;
    -- Что уже открыто всем этим шаблоном, заново не проверяется.
    v_old := case when tp.scope in ('shared', 'custom') then tp.task end;
  elsif (select count(*) from public.task_templates x
          where case v_scope when 'personal' then x.owner_id = v_uid
                             when 'project' then x.project_id = v_project
                             else x.scope in ('shared', 'custom') end) >= 200 then
    raise exception 'too_many_templates' using errcode = '22023';
  end if;

  -- Вид: ключа нет (старая вкладка, ИИ-агент) — прежний. Значения проверяют
  -- ограничения таблицы.
  v_icon := case when p ? 'icon' then nullif(p->>'icon', '') else tp.icon end;
  v_color := case when p ? 'color' then nullif(p->>'color', '') else tp.color end;

  -- Файлы — только те, что человек сам может открыть.
  select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
           'path', f->>'path', 'name', left(coalesce(nullif(f->>'name', ''), 'файл'), 300),
           'mime', left(coalesce(nullif(f->>'mime', ''), 'application/octet-stream'), 200),
           'size', case when coalesce(f->>'size', '') ~ '^\d{1,15}$' then (f->>'size')::bigint else 0 end,
           'width', case when coalesce(f->>'width', '') ~ '^\d{1,5}$' then (f->>'width')::int end,
           'height', case when coalesce(f->>'height', '') ~ '^\d{1,5}$' then (f->>'height')::int end,
           'thumb', case when public.storage_thumb_ok(f->>'path', f->>'thumb') then f->>'thumb' end)))
    into v_files
    from jsonb_array_elements(case when jsonb_typeof(v_task->'files') = 'array'
                                   then v_task->'files' else '[]' end) f;
  if jsonb_array_length(coalesce(v_files, '[]')) > 20 then
    raise exception 'template_files_limit' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_array_elements(coalesce(v_files, '[]')) f
              where coalesce(f->>'path', '') like '%..%' or char_length(coalesce(f->>'path', '')) > 500
                 or not public.task_file_allowed(f->>'path', false)) then
    raise exception 'task_bad_file' using errcode = '22023';
  end if;
  v_task := v_task - 'recurrence_id' - 'deadline' - 'source' - 'parent_id' - 'files' - 'template_id';
  if v_files is not null then
    v_task := v_task || jsonb_build_object('files', v_files);
  end if;
  if octet_length(v_task::text) > 200000 then
    raise exception 'task_too_large' using errcode = '22023';
  end if;

  -- Куда кладут — тоже по правам: личный становится личным того, кто сохранил.
  tp.scope := v_scope;
  tp.project_id := v_project;
  if v_scope = 'project' and v_project is null then
    raise exception 'template_forbidden' using errcode = '42501';
  end if;
  tp.owner_id := case when v_scope = 'personal' then v_uid end;
  if not public.task_template_editable(tp, v_uid) then
    raise exception 'template_forbidden' using errcode = '42501';
  end if;

  if v_scope in ('shared', 'custom') then
    -- Этих людей и проект шаблон откроет всем, кому доступен: добавить можно
    -- только тех, кому человек сам может ставить задачи, и свой проект.
    perform public.access_reach_require(v_uid, 'task', array(
      select unnest(public.task_draft_people(v_task))
      except select unnest(public.task_draft_people(coalesce(v_old, '{}')))));
    perform public.access_reach_require(v_uid, 'watch', array(
      select unnest(public.task_uuid_array(v_task->'watchers'))
      except select unnest(public.task_draft_people(coalesce(v_old, '{}'))
                           || public.task_uuid_array(v_old->'watchers'))));
    if nullif(v_task->>'project_id', '') is not null
       and v_task->>'project_id' is distinct from v_old->>'project_id'
       and public.task_project_role((v_task->>'project_id')::uuid, v_uid) is null
       and not public.access_has_right(v_uid, 'tasks.admin') then
      raise exception 'project_forbidden' using errcode = '42501';
    end if;
  end if;

  select coalesce(array_agg(distinct x order by x), '{}') into v_required
    from jsonb_array_elements_text(case when jsonb_typeof(p->'required') = 'array'
                                        then p->'required' else '[]' end) x
   where x in ('assignee', 'head', 'coassignees', 'watchers', 'deadline', 'project',
               'tags', 'description', 'checklists', 'files');

  if v_id is not null then
    update public.task_templates
       set name = btrim(p->>'name'), scope = v_scope, project_id = v_project, task = v_task,
           description = nullif(btrim(coalesce(p->>'description', '')), ''), required = v_required,
           icon = v_icon, color = v_color,
           owner_id = tp.owner_id, updated_at = now(), updated_by = v_uid,
           created_by = case when v_scope = 'personal' then v_uid else created_by end
     where id = v_id;
  else
    insert into public.task_templates (owner_id, scope, project_id, name, task, description, required,
                                       created_by, updated_by, icon, color)
    values (tp.owner_id, v_scope, v_project, btrim(p->>'name'), v_task,
            nullif(btrim(coalesce(p->>'description', '')), ''), v_required, v_uid, v_uid, v_icon, v_color)
    returning id into v_id;
  end if;

  delete from public.task_template_targets where template_id = v_id;
  if v_scope = 'custom' then
    insert into public.task_template_targets (template_id, target_role_id, target_unit_id, target_user_id)
    select v_id,
           case when x->>'type' = 'role' then (x->>'id')::uuid end,
           case when x->>'type' = 'unit' then (x->>'id')::uuid end,
           case when x->>'type' = 'user' then (x->>'id')::uuid end
      from (select distinct e as x
              from jsonb_array_elements(case when jsonb_typeof(p->'targets') = 'array'
                                             then p->'targets' else '[]' end) e) z
     where x->>'type' = 'role' and exists (select 1 from public.access_roles r
                                            where r.id = (x->>'id')::uuid and r.personal_user_id is null)
        or x->>'type' = 'unit' and exists (select 1 from public.org_units u where u.id = (x->>'id')::uuid)
        or x->>'type' = 'user' and public.is_portal_user((x->>'id')::uuid)
    on conflict do nothing;
    get diagnostics v_targets = row_count;
    if v_targets = 0 then
      raise exception 'template_targets_required' using errcode = '22023';
    elsif v_targets > 500 then
      raise exception 'reach_too_many' using errcode = '22023';
    end if;
  end if;
  return v_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.task_templates_list()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := public.chat_require_portal();
  v_admin boolean := public.task_templates_admin(v_uid);
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', x.id, 'name', x.name, 'scope', x.scope, 'project_id', x.project_id,
             'project', case when x.project_id is not null then public.task_project_brief(x.project_id) end,
             'task_project', case when nullif(x.task->>'project_id', '') is not null
                                  then public.task_project_brief((x.task->>'project_id')::uuid) end,
             'owner_id', x.owner_id, 'created_by', x.created_by, 'description', x.description,
             'required', to_jsonb(x.required),
             'targets', coalesce((select jsonb_agg(jsonb_build_object(
                                           'type', case when t.target_role_id is not null then 'role'
                                                        when t.target_unit_id is not null then 'unit'
                                                        else 'user' end,
                                           'id', coalesce(t.target_role_id, t.target_unit_id, t.target_user_id))
                                         order by t.target_unit_id nulls last, t.target_role_id nulls last)
                                    from public.task_template_targets t where t.template_id = x.id), '[]'),
             'task', x.task, 'updated_at', x.updated_at, 'updated_by', x.updated_by,
             'icon', x.icon, 'color', x.color,
             'available', x.available,
             'can_edit', x.can_edit)
           order by case x.scope when 'personal' then 0 when 'project' then 1 else 2 end, lower(x.name))
      from (select tp.*, public.task_template_available(tp, v_uid) as available,
                   public.task_template_editable(tp, v_uid) as can_edit
              from public.task_templates tp
             where tp.scope <> 'personal' or tp.owner_id = v_uid) x
     where x.available or (v_admin and x.scope = 'custom')), '[]');
end;
$function$;

CREATE OR REPLACE FUNCTION public.task_template_file(p_name text, p_uid uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1 from public.task_templates tp
     where (tp.task->'files' @> jsonb_build_array(jsonb_build_object('path', p_name))
            or tp.task->'files' @> jsonb_build_array(jsonb_build_object('thumb', p_name)))
       and (public.task_template_available(tp, p_uid) or public.task_template_editable(tp, p_uid)))
$function$;

CREATE OR REPLACE FUNCTION public.storage_file_referenced(p_bucket text, p_name text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
          or exists (select 1 from public.task_templates tp
                      where tp.task->'files' @> jsonb_build_array(jsonb_build_object('path', p_name))
                         or tp.task->'files' @> jsonb_build_array(jsonb_build_object('thumb', p_name)))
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
$function$;

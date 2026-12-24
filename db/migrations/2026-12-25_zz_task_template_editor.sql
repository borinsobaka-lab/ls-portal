-- ============================================================================
-- Шаблоны задач: кто последним менял (решение владельца 2026-12-24).
--
-- task_templates.updated_by — кто сохранил шаблон в последний раз; окно
-- шаблона показывает его имя, аватарку и время (updated_at). Кто правил
-- прежние шаблоны, известно не всегда: личный меняет только владелец, а
-- шаблон, который после создания не трогали, — за тем, кто его завёл;
-- у остальных — null (имени в окне нет, только время).
--
-- Действующие определения task_template_save и task_templates_list — здесь.
-- Идемпотентно. Тесты — db/task-templates.test.ts.
-- ============================================================================

alter table public.task_templates
  add column if not exists updated_by uuid references auth.users(id) on delete set null;

comment on column public.task_templates.updated_by is
  'Кто последним сохранил шаблон; null — неизвестно (правка до 2026-12-25) или учётной записи больше нет';

update public.task_templates
   set updated_by = case when scope = 'personal' then owner_id else created_by end
 where updated_by is null
   and (scope = 'personal' or updated_at = created_at);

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
           owner_id = tp.owner_id, updated_at = now(), updated_by = v_uid,
           created_by = case when v_scope = 'personal' then v_uid else created_by end
     where id = v_id;
  else
    insert into public.task_templates (owner_id, scope, project_id, name, task, description, required,
                                       created_by, updated_by)
    values (tp.owner_id, v_scope, v_project, btrim(p->>'name'), v_task,
            nullif(btrim(coalesce(p->>'description', '')), ''), v_required, v_uid, v_uid)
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

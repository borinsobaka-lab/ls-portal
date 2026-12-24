-- Шаблоны задач для отделов и ролей, описание, обязательные поля, файлы
-- (решение владельца 2026-12-24).
--
-- * Право `tasks.templates` «Шаблоны задач для всех» — настройка роли: с ним
--   человек создаёт и правит шаблоны для всех и для выбранных (отделы, роли,
--   сотрудники), без него — только для себя (и для проектов, которые ведёт).
--   Прежде общие шаблоны вёл «Администратор задач» — его роли право получают.
-- * Область `custom` — «Выбранным»: цели в `task_template_targets`, попадает
--   ли человек — по готовым ключам `access_reach_rights.keys` (он сам, его
--   роли, его подразделения и все выше), как в «Кому можно».
-- * `description` — что это за шаблон и как его заполнять (Markdown),
--   `required` — поля, без которых задача по шаблону не ставится: проверяет
--   `task_create` (в `p.template_id` — какой шаблон).
-- * Люди и проект, заданные в шаблоне для всех или для выбранных, доступны
--   каждому, кому открыт шаблон, даже если «Кому можно» не разрешает ставить
--   им задачи (решение владельца): их проверяют при сохранении шаблона — у
--   того, кто его сохраняет. Других недоступных людей добавить нельзя.
-- * Файлы шаблона — `task.files`, те же пути бакета `task-files` без копий:
--   задача по шаблону ссылается на тот же файл, стирается он, когда на него не
--   ссылаются ни задачи, ни шаблоны.
-- * Теги новой задачи ставит `task_create` (`p.tags`) — одним запросом.
--
-- Тесты — db/task-templates.test.ts.

-- 1. Право роли --------------------------------------------------------------------

insert into public.access_permissions (key, block, label, hint, scope, levels, target, sort_order) values
  ('tasks.templates', 'admin', 'Шаблоны задач для всех',
   'Создаёт и правит шаблоны задач для всех сотрудников или для выбранных отделов и ролей. Без этого права шаблоны — только для себя.',
   'network', '{on}', null, 342)
on conflict (key) do update
  set block = excluded.block, label = excluded.label, hint = excluded.hint, scope = excluded.scope,
      levels = excluded.levels, target = excluded.target, sort_order = excluded.sort_order;

-- Кто вёл общие шаблоны до этого («Администратор задач»), ведёт и дальше —
-- один раз, при появлении колонки `required` (повторный запуск ролей не трогает).
do $$
declare
  r record;
begin
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'task_templates'
                    and column_name = 'required') then
    insert into public.access_role_permissions (role_id, perm_key, level)
    select rp.role_id, 'tasks.templates', 'on'
      from public.access_role_permissions rp
     where rp.perm_key = 'tasks.admin'
       and not exists (select 1 from public.access_role_permissions x
                        where x.role_id = rp.role_id and x.perm_key = 'tasks.templates');
  end if;
  for r in select user_id from public.access_user_rights
            where rights && array['portal.admin', 'tasks.admin'] loop
    perform public.access_compile(r.user_id);
  end loop;
end $$;

create or replace function public.task_templates_admin(p_uid uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.access_has_right(p_uid, 'tasks.templates') or public.access_has_right(p_uid, 'portal.admin')
$$;
revoke all on function public.task_templates_admin(uuid) from public, anon, authenticated;

-- 2. Таблицы -----------------------------------------------------------------------

alter table public.task_templates add column if not exists description text;
alter table public.task_templates add column if not exists required text[] not null default '{}';
alter table public.task_templates add column if not exists created_by uuid
  references auth.users (id) on delete set null;
update public.task_templates set created_by = owner_id where created_by is null and owner_id is not null;

alter table public.task_templates drop constraint if exists task_templates_scope_check;
alter table public.task_templates add constraint task_templates_scope_check
  check (scope in ('personal', 'project', 'shared', 'custom'));
alter table public.task_templates drop constraint if exists task_templates_description_check;
alter table public.task_templates add constraint task_templates_description_check
  check (description is null or char_length(description) <= 5000);
alter table public.task_templates drop constraint if exists task_templates_required_check;
alter table public.task_templates add constraint task_templates_required_check
  check (required <@ array['assignee', 'head', 'coassignees', 'watchers', 'deadline', 'project',
                           'tags', 'description', 'checklists', 'files']);
create index if not exists task_templates_files_idx on public.task_templates
  using gin ((task -> 'files') jsonb_path_ops);

create table if not exists public.task_template_targets (
  id uuid primary key default gen_random_uuid(),
  template_id uuid not null references public.task_templates (id) on delete cascade,
  target_role_id uuid references public.access_roles (id) on delete cascade,
  target_unit_id uuid references public.org_units (id) on delete cascade,
  target_user_id uuid references auth.users (id) on delete cascade,
  constraint task_template_targets_one_check
    check (num_nonnulls(target_role_id, target_unit_id, target_user_id) = 1)
);
create unique index if not exists task_template_targets_uidx on public.task_template_targets
  (template_id, coalesce(target_role_id, target_unit_id, target_user_id));
create index if not exists task_template_targets_role_idx on public.task_template_targets (target_role_id)
  where target_role_id is not null;
create index if not exists task_template_targets_unit_idx on public.task_template_targets (target_unit_id)
  where target_unit_id is not null;
create index if not exists task_template_targets_user_idx on public.task_template_targets (target_user_id)
  where target_user_id is not null;
alter table public.task_template_targets enable row level security;
revoke all on public.task_template_targets from public, anon, authenticated;
grant all on public.task_template_targets to service_role;

-- 3. Кому открыт и кто правит --------------------------------------------------------

create or replace function public.task_template_editable(tp public.task_templates, p_uid uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select case tp.scope
    when 'personal' then tp.owner_id is not distinct from p_uid
    when 'project' then coalesce(public.task_project_manages(tp.project_id, p_uid), false)
                     or public.access_has_right(p_uid, 'tasks.admin')
    else public.task_templates_admin(p_uid) end
$$;

create or replace function public.task_template_available(tp public.task_templates, p_uid uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select case tp.scope
    when 'personal' then tp.owner_id is not distinct from p_uid
    when 'project' then public.task_project_role(tp.project_id, p_uid) is not null
    when 'shared' then true
    else coalesce(tp.created_by = p_uid and public.task_templates_admin(p_uid), false)
      or exists (
        select 1 from public.task_template_targets t
         where t.template_id = tp.id
           and coalesce(t.target_role_id, t.target_unit_id, t.target_user_id)
               = any (coalesce((select r.keys from public.access_reach_rights r where r.user_id = p_uid),
                               array[p_uid]))) end
$$;
revoke all on function public.task_template_available(public.task_templates, uuid) from public, anon, authenticated;

-- Люди полей задачи: кому её поставят (watchers — отдельно, у них свой вид «Кому можно»).
create or replace function public.task_draft_people(p_task jsonb)
returns uuid[]
language sql
immutable
set search_path = public
as $$
  select array_remove(public.task_uuid_array(p_task->'assignees') || public.task_uuid_array(p_task->'coassignees')
    || nullif(p_task->>'head', '')::uuid
    || array(select nullif(i->>'assignee_id', '')::uuid
               from jsonb_array_elements(case when jsonb_typeof(p_task->'checklists') = 'array'
                                              then p_task->'checklists' else '[]' end) l
               cross join lateral jsonb_array_elements(
                 case when jsonb_typeof(l->'items') = 'array' then l->'items' else '[]' end) i), null)
$$;
revoke all on function public.task_draft_people(jsonb) from public, anon, authenticated;

-- Шаблон, по которому ставят задачу, если его люди и проект открыты всем, у
-- кого есть шаблон: только «для всех» и «выбранным» и только доступный.
create or replace function public.task_template_pass(p_uid uuid, p_template uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select tp.task from public.task_templates tp
   where tp.id = p_template and tp.scope in ('shared', 'custom')
     and public.task_template_available(tp, p_uid)
$$;
revoke all on function public.task_template_pass(uuid, uuid) from public, anon, authenticated;

-- 4. Список, сохранение, люди для «Кому доступен» --------------------------------------

create or replace function public.task_templates_list()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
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
             'task', x.task, 'updated_at', x.updated_at,
             'available', x.available,
             'can_edit', x.can_edit)
           order by case x.scope when 'personal' then 0 when 'project' then 1 else 2 end, lower(x.name))
      from (select tp.*, public.task_template_available(tp, v_uid) as available,
                   public.task_template_editable(tp, v_uid) as can_edit
              from public.task_templates tp
             where tp.scope <> 'personal' or tp.owner_id = v_uid) x
     where x.available or (v_admin and x.scope = 'custom')), '[]');
end;
$$;
comment on function public.task_templates_list() is
  'Шаблоны задач, открытые человеку; с правом «Шаблоны задач для всех» — и чужие выборочные (available = false)';

create or replace function public.task_template_save(p_id uuid, p jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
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
           owner_id = tp.owner_id, updated_at = now(),
           created_by = case when v_scope = 'personal' then v_uid else created_by end
     where id = v_id;
  else
    insert into public.task_templates (owner_id, scope, project_id, name, task, description, required, created_by)
    values (tp.owner_id, v_scope, v_project, btrim(p->>'name'), v_task,
            nullif(btrim(coalesce(p->>'description', '')), ''), v_required, v_uid)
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
$$;

create or replace function public.task_template_people()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := public.chat_require_portal();
begin
  if not public.task_templates_admin(v_uid) then
    raise exception 'template_forbidden' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'user_id', r.user_id, 'portal', true,
             'full_name', coalesce(nullif(btrim(pr.full_name), ''), 'Без имени'),
             'avatar_url', pr.avatar_url,
             'units', coalesce((select jsonb_agg(jsonb_build_object('unit_id', m.unit_id))
                                  from public.org_unit_members m where m.user_id = r.user_id), '[]'),
             'roles', coalesce((select jsonb_agg(jsonb_build_object('role_id', ro.id, 'personal', false))
                                  from public.access_roles ro
                                 where ro.id = any (r.keys) and ro.personal_user_id is null), '[]'))
           order by pr.full_name)
      from public.access_reach_rights r
      left join public.profiles pr on pr.id = r.user_id
     where public.is_portal_user(r.user_id)), '[]');
end;
$$;
revoke all on function public.task_template_people() from public, anon;
grant execute on function public.task_template_people() to authenticated, service_role;
comment on function public.task_template_people() is
  'Люди портала с их подразделениями и ролями — итог «Кому доступен» шаблона; только с правом «Шаблоны задач для всех»';

-- 5. Постановка по шаблону --------------------------------------------------------------

create or replace function public.task_template_missing(p_required text[], p jsonb)
returns text[]
language sql
immutable
set search_path = public
as $$
  select array(
    select k from unnest(p_required) with ordinality as z(k, o)
     where not coalesce(case k
       when 'assignee' then cardinality(public.task_uuid_array(p->'assignees')) > 0
       when 'head' then nullif(p->>'head', '') is not null
       when 'coassignees' then cardinality(public.task_uuid_array(p->'coassignees')) > 0
       when 'watchers' then cardinality(public.task_uuid_array(p->'watchers')) > 0
       when 'deadline' then nullif(p->>'deadline', '') is not null
       when 'project' then nullif(p->>'project_id', '') is not null
       when 'tags' then cardinality(public.task_uuid_array(p->'tags')) > 0
       -- Картинки описания грузятся после постановки: `has_images` — они есть.
       when 'description' then coalesce((p->>'has_images')::boolean, false)
         or jsonb_typeof(p->'description') = 'array' and jsonb_array_length(p->'description') > 0
       when 'checklists' then exists (
         select 1 from jsonb_array_elements(case when jsonb_typeof(p->'checklists') = 'array'
                                                 then p->'checklists' else '[]' end) l
           cross join lateral jsonb_array_elements(
             case when jsonb_typeof(l->'items') = 'array' then l->'items' else '[]' end) i
          where btrim(coalesce(i->>'text', '')) <> '')
       when 'files' then jsonb_typeof(p->'files') = 'array' and jsonb_array_length(p->'files') > 0
       else true end, false)
     order by o)
$$;
revoke all on function public.task_template_missing(text[], jsonb) from public, anon, authenticated;

create or replace function public.task_create(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := public.chat_require_portal();
  v_template uuid := nullif(p->>'template_id', '')::uuid;
  tp public.task_templates;
  v_missing text[];
  v_out jsonb;
begin
  if v_template is not null then
    select * into tp from public.task_templates where id = v_template;
    if not found or not public.task_template_available(tp, v_uid) then
      raise exception 'template_unavailable' using errcode = '42501';
    end if;
    v_missing := public.task_template_missing(tp.required, p);
    if cardinality(v_missing) > 0 then
      raise exception 'template_required' using errcode = '22023', detail = array_to_string(v_missing, ',');
    end if;
  end if;
  v_out := public.task_create_as(v_uid, p);
  -- Теги — сразу; удалённые к этому времени пропускаются.
  insert into public.task_tag_links (task_id, tag_id, added_by)
  select (x->>'id')::uuid, g.id, v_uid
    from jsonb_array_elements(v_out->'tasks') x
    cross join (select id from public.task_tags
                 where id = any (public.task_uuid_array(p->'tags')) order by id limit 10) g
  on conflict do nothing;
  return v_out;
end;
$$;

CREATE OR REPLACE FUNCTION public.task_create_as(p_uid uuid, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := p_uid;
  v_title text := btrim(coalesce(p->>'title', ''));
  v_assignees uuid[];
  v_order uuid[];
  v_co uuid[] := public.task_uuid_array(p->'coassignees');
  v_watch uuid[] := public.task_uuid_array(p->'watchers');
  v_separate boolean := coalesce(p->>'mode', '') = 'separate';
  v_batch uuid;
  v_deadline timestamptz := nullif(p->>'deadline', '')::timestamptz;
  v_desc jsonb := case when jsonb_typeof(p->'description') = 'array'
                        and jsonb_array_length(p->'description') > 0 then p->'description' end;
  v_lists jsonb := p->'checklists';
  v_task uuid;
  v_number bigint;
  v_out jsonb := '[]'::jsonb;
  a uuid;
  v_shared_list jsonb;
  v_project uuid := nullif(p->>'project_id', '')::uuid;
  v_stage uuid;
  v_review boolean := (p->>'requires_review')::boolean;
  v_parent uuid := nullif(p->>'parent_id', '')::uuid;
  v_src_chat uuid := case when jsonb_typeof(p->'source') = 'object'
                          then nullif(p->'source'->>'chat_id', '')::uuid end;
  v_src_seq bigint := case when jsonb_typeof(p->'source') = 'object'
                           then nullif(p->'source'->>'seq', '')::bigint end;
  v_numbers jsonb := '[]'::jsonb;
  v_head uuid := nullif(p->>'head', '')::uuid;
  -- Поля шаблона «для всех» или «выбранным»: его люди и проект доступны.
  v_pass jsonb := public.task_template_pass(p_uid, nullif(p->>'template_id', '')::uuid);
begin
  if v_uid is null or not public.is_portal_user(v_uid) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if v_project is not null then
    if public.task_project_role(v_project, v_uid) is null
       and not public.access_has_right(v_uid, 'tasks.admin')
       and v_project::text is distinct from v_pass->>'project_id' then
      raise exception 'project_forbidden' using errcode = '42501';
    end if;
    select id into v_stage from public.task_stages where project_id = v_project
     order by sort_order, created_at limit 1;
    if v_review is null then
      select requires_review into v_review from public.task_projects where id = v_project;
    end if;
  end if;
  if char_length(v_title) not between 1 and 300 then
    raise exception 'task_title_invalid' using errcode = '22023';
  end if;
  -- Подзадача — к задаче, которую человек видит.
  if v_parent is not null and cardinality(public.task_roles(v_parent, v_uid)) = 0 then
    raise exception 'task_not_found' using errcode = '42501';
  end if;
  -- Задача из сообщения — из чата, где человек участник.
  if v_src_chat is not null and (
       public.chat_role(v_src_chat, v_uid) is null
       or not exists (select 1 from public.chat_messages cm
                       where cm.chat_id = v_src_chat and cm.seq = v_src_seq
                         and cm.kind = 'text' and cm.deleted_at is null)) then
    raise exception 'task_source_invalid' using errcode = '42501';
  end if;
  -- Порядок исполнителей — как выбрали.
  select coalesce(array_agg(x::uuid order by o), '{}') into v_order
    from jsonb_array_elements_text(case when jsonb_typeof(p->'assignees') = 'array'
                                        then p->'assignees' else '[]' end) with ordinality as e(x, o);
  select coalesce(array_agg(u order by min_o), '{}') into v_assignees
    from (select u, min(o) as min_o from unnest(v_order) with ordinality as z(u, o) group by u) d;
  if cardinality(v_assignees) = 0 then
    v_assignees := array[v_uid];
  end if;
  if cardinality(v_assignees) > 300 then
    raise exception 'task_too_many_assignees' using errcode = '22023';
  end if;
  if v_head is not null and not public.is_portal_user(v_head) then
    raise exception 'task_bad_head' using errcode = '22023';
  end if;
  -- Руководитель — не ещё и соисполнитель или наблюдатель.
  v_co := array_remove(v_co, v_head);
  v_watch := array_remove(v_watch, v_head);
  perform public.access_reach_require(v_uid, 'task', array(
    select unnest(v_assignees || v_co || v_head || public.task_draft_people(jsonb_build_object('checklists', v_lists)))
    except select unnest(public.task_draft_people(coalesce(v_pass, '{}')))));
  perform public.access_reach_require(v_uid, 'watch', array(
    select unnest(v_watch)
    except select unnest(public.task_draft_people(coalesce(v_pass, '{}'))
                         || public.task_uuid_array(v_pass->'watchers'))));
  if v_separate and cardinality(v_assignees) > 1 then
    v_batch := gen_random_uuid();
  end if;

  foreach a in array case when v_separate then v_assignees else array[v_assignees[1]] end loop
    insert into public.tasks (title, description, urgent, deadline, requires_review, created_by, batch_id,
                              project_id, stage_id, recurrence_id, parent_id, source_chat_id, source_seq,
                              result_required)
    values (v_title, v_desc, coalesce((p->>'urgent')::boolean, false), v_deadline,
            coalesce(v_review, false), v_uid, v_batch, v_project, v_stage,
            nullif(p->>'recurrence_id', '')::uuid, v_parent, v_src_chat,
            case when v_src_chat is not null then v_src_seq end,
            coalesce((p->>'result_required')::boolean, false))
    returning id, number into v_task, v_number;
    insert into public.task_members (task_id, user_id, role, added_by) values (v_task, v_uid, 'creator', v_uid);
    if v_head is not null and v_head <> a then
      insert into public.task_members (task_id, user_id, role, added_by) values (v_task, v_head, 'head', v_uid);
    end if;
    if v_separate then
      perform public.task_put_members(v_task, v_uid, a, v_co, v_watch);
    else
      perform public.task_put_members(v_task, v_uid, a, array_remove(v_assignees[2:], v_head) || v_co, v_watch);
    end if;
    perform public.task_put_checklists(v_task, v_uid, v_lists);
    -- Общая задача на нескольких: пункт на каждого исполнителя.
    if not v_separate and cardinality(v_assignees) > 1 then
      select jsonb_build_array(jsonb_build_object('title', 'Исполнители', 'items',
               jsonb_agg(jsonb_build_object('text', public.chat_display_name(u), 'assignee_id', u)
                         order by o)))
        into v_shared_list
        from unnest(v_assignees) with ordinality as z(u, o);
      perform public.task_put_checklists(v_task, v_uid, v_shared_list);
    end if;
    perform public.task_put_files(v_task, v_uid, p->'files');
    if jsonb_typeof(p->'reminder') = 'object' then
      perform public.task_put_reminder(v_task, v_uid, nullif(p->'reminder'->>'remind_at', '')::timestamptz,
                                       nullif(p->'reminder'->>'before_minutes', '')::int);
    end if;
    insert into public.task_user_state (task_id, user_id, seen_at) values (v_task, v_uid, now());
    perform public.task_event(v_task, v_uid, 'created',
      jsonb_build_object('batch_id', v_batch, 'deadline', v_deadline));
    perform public.task_notify(v_task, m.user_id,
              'task.assigned',
              case m.role when 'assignee' then 'Вам поставили задачу'
                          when 'head' then 'Вы руководитель задачи'
                          else 'Вы соисполнитель задачи' end,
              v_uid, 'mine')
       from public.task_members m
      where m.task_id = v_task and m.role in ('assignee', 'coassignee', 'head');
    perform public.task_broadcast(v_task);
    if v_parent is not null then
      perform public.task_event(v_parent, v_uid, 'subtask',
        jsonb_build_object('number', v_number, 'title', v_title));
    end if;
    v_out := v_out || jsonb_build_object('id', v_task, 'number', v_number);
    v_numbers := v_numbers || to_jsonb(v_number);
  end loop;
  if v_parent is not null then
    perform public.task_touch(v_parent, v_uid);
    perform public.task_broadcast(v_parent);
  end if;
  -- В чате сообщения — строка «Поставлена задача #N» со ссылкой на сообщение.
  if v_src_chat is not null then
    perform public.chat_system_message(v_src_chat, v_uid,
      jsonb_build_object('type', 'task_created', 'title', v_title, 'seq', v_src_seq,
                         'numbers', (select coalesce(jsonb_agg(x), '[]') from (
                                       select x from jsonb_array_elements(v_numbers) x limit 20) z),
                         'count', jsonb_array_length(v_numbers)));
    perform public.chat_broadcast(v_src_chat, jsonb_build_object('type', 'message'));
  end if;
  return jsonb_build_object('tasks', v_out, 'batch_id', v_batch);
end;
$function$;

CREATE OR REPLACE FUNCTION public.task_recurrence_save(p_id uuid, p jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := public.chat_require_portal();
  v_id uuid := p_id;
  v_task jsonb := case when jsonb_typeof(p->'task') = 'object' then p->'task' end;
  v_rule jsonb := p->'rule';
  v_time time := coalesce(nullif(p->>'at_time', '')::time, '09:00');
  v_tz text;
  v_next timestamptz;
  v_active boolean := coalesce((p->>'active')::boolean, true);
  v_first uuid[] := public.task_uuid_array(p->'first_tasks');
begin
  if v_task is null and v_id is not null then
    select r.task into v_task from public.task_recurrences r where r.id = v_id and r.owner_id = v_uid;
  end if;
  if v_task is null or char_length(btrim(coalesce(v_task->>'title', ''))) not between 1 and 300 then
    raise exception 'task_title_invalid' using errcode = '22023';
  end if;
  if octet_length(v_task::text) > 200000 then
    raise exception 'task_too_large' using errcode = '22023';
  end if;
  v_task := v_task - 'recurrence_id' - 'deadline' - 'source' - 'parent_id' - 'files';
  -- Теги — до 10 существующих; напоминание — только «за N минут до срока»
  -- и только при сроке.
  if v_task ? 'tags' then
    v_task := jsonb_set(v_task, '{tags}', coalesce((
      select jsonb_agg(g.id) from (
        select g.id from public.task_tags g
         where g.id = any (public.task_uuid_array(v_task->'tags')) limit 10) g), '[]'::jsonb));
  end if;
  if jsonb_typeof(v_task->'reminder') = 'object'
     and nullif(v_task->>'deadline_days', '') is not null
     and coalesce((v_task->'reminder'->>'before_minutes')::int, -1) between 0 and 10080 then
    v_task := jsonb_set(v_task, '{reminder}',
      jsonb_build_object('before_minutes', (v_task->'reminder'->>'before_minutes')::int));
  else
    v_task := v_task - 'reminder';
  end if;
  if nullif(v_task->>'project_id', '') is not null
     and public.task_project_role((v_task->>'project_id')::uuid, v_uid) is null
     and not public.access_has_right(v_uid, 'tasks.admin')
     and v_task->>'project_id' is distinct from
         public.task_template_pass(v_uid, nullif(v_task->>'template_id', '')::uuid)->>'project_id' then
    raise exception 'project_forbidden' using errcode = '42501';
  end if;
  if v_rule is null or not public.task_rec_valid(v_rule) then
    raise exception 'recurrence_invalid' using errcode = '22023';
  end if;
  select coalesce(max(timezone), 'Europe/Moscow') into v_tz
    from public.portal_user_settings where user_id = v_uid;
  v_next := case when coalesce((p->>'start_now')::boolean, false) then now()
                 else public.task_recurrence_first_run(v_rule, v_time, v_tz, now()) end;
  if cardinality(v_first) > 0 then
    if v_id is not null or cardinality(v_first) > 200 or exists (
         select 1 from unnest(v_first) f(id)
          where not exists (
                select 1 from public.tasks t
                  join public.task_members m on m.task_id = t.id and m.user_id = v_uid and m.role = 'creator'
                 where t.id = f.id and t.recurrence_id is null and t.parent_id is null)) then
      raise exception 'recurrence_forbidden' using errcode = '42501';
    end if;
    v_next := case when v_rule->>'freq' = 'after_close' then null
                   else (public.task_rec_next(v_rule, (now() at time zone v_tz)::date) + v_time)
                        at time zone v_tz end;
  elsif v_id is not null and v_rule->>'freq' = 'after_close' and exists (
          select 1 from public.task_recurrences r join public.tasks t on t.id = r.last_task_id
           where r.id = v_id and t.status not in ('done', 'cancelled')) then
    v_next := null;
  end if;
  if v_id is null then
    if (select count(*) from public.task_recurrences where owner_id = v_uid) >= 100 then
      raise exception 'too_many_recurrences' using errcode = '22023';
    end if;
    insert into public.task_recurrences (task, owner_id, rule, at_time, tz, mode, active, next_run_at)
    values (v_task, v_uid, v_rule, v_time, v_tz, coalesce(nullif(p->>'mode', ''), 'wait'), v_active, v_next)
    returning id into v_id;
    if cardinality(v_first) > 0 then
      update public.tasks set recurrence_id = v_id where id = any (v_first);
      update public.task_recurrences set last_task_id = v_first[1], last_run_at = now() where id = v_id;
    end if;
  else
    update public.task_recurrences
       set task = v_task, rule = v_rule, at_time = v_time, tz = v_tz,
           mode = coalesce(nullif(p->>'mode', ''), mode), active = v_active, next_run_at = v_next,
           last_error = null
     where id = v_id and owner_id = v_uid;
    if not found then
      raise exception 'recurrence_forbidden' using errcode = '42501';
    end if;
  end if;
  return v_id;
end;
$function$;

-- 6. Файлы шаблона ------------------------------------------------------------------------

create or replace function public.task_template_file(p_name text, p_uid uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.task_templates tp
     where (tp.task->'files' @> jsonb_build_array(jsonb_build_object('path', p_name))
            or tp.task->'files' @> jsonb_build_array(jsonb_build_object('thumb', p_name)))
       and (public.task_template_available(tp, p_uid) or public.task_template_editable(tp, p_uid)))
$$;
revoke all on function public.task_template_file(text, uuid) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.task_put_files(p_task uuid, p_actor uuid, p_files jsonb)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  f jsonb;
  n integer := 0;
  v_path text;
  v_mime text;
begin
  for f in select * from jsonb_array_elements(case when jsonb_typeof(p_files) = 'array' then p_files else '[]' end)
  loop
    v_path := coalesce(f->>'path', '');
    if v_path like '%..%'
       or not (v_path like p_task::text || '/%' or v_path like 'new/' || p_actor::text || '/%'
               -- Файл доступного шаблона — ссылкой, без копии.
               or public.task_template_file(v_path, p_actor)) then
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
$function$;

CREATE OR REPLACE FUNCTION public.task_file_allowed(p_name text, p_write boolean DEFAULT false)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
                 and cardinality(public.task_roles(f.task_id, v_uid)) > 0))
        or (not p_write and public.task_template_file(p_name, v_uid));
  end if;
  if v_folder !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return false;
  end if;
  -- Файлы комментариев: <задача>/comments/<автор>/… — пишет любой, кто видит задачу, в свою папку.
  if p_write and split_part(p_name, '/', 2) = 'comments' then
    return split_part(p_name, '/', 3) = v_uid::text
       and coalesce(cardinality(public.task_roles(v_folder::uuid, v_uid)) > 0, false);
  end if;
  if p_write then
    return coalesce(public.task_roles(v_folder::uuid, v_uid)
                    && array['creator', 'manager', 'assignee', 'coassignee'], false);
  end if;
  -- Файл задачи, оставшийся в шаблоне или в задачах по нему.
  return coalesce(cardinality(public.task_roles(v_folder::uuid, v_uid)) > 0, false)
      or public.task_template_file(p_name, v_uid)
      or exists (select 1 from public.task_files f
                  where (f.path = p_name or f.thumb_path = p_name)
                    and f.task_id <> v_folder::uuid
                    and cardinality(public.task_roles(f.task_id, v_uid)) > 0);
end;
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

-- Убранный файл и файлы удалённого шаблона — в очередь стирания (сотрутся,
-- если на них не ссылаются ни задача, ни другой шаблон).
create or replace function public.task_templates_files_aud()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.storage_purge_enqueue('task-files', array(
    select n from (
      select unnest(array[f->>'path', f->>'thumb']) as n
        from jsonb_array_elements(case when jsonb_typeof(old.task->'files') = 'array'
                                       then old.task->'files' else '[]' end) f) x
     where n is not null
       and (tg_op = 'DELETE' or strpos(coalesce(new.task->'files', '[]')::text, to_jsonb(n)::text) = 0)));
  return null;
end;
$$;
drop trigger if exists task_templates_files_aud on public.task_templates;
create trigger task_templates_files_aud after delete or update of task on public.task_templates
  for each row execute function public.task_templates_files_aud();

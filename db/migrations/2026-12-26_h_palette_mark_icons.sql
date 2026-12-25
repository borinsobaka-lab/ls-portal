-- ============================================================================
-- Решения владельца 2026-12-25:
-- 1. одна палитра на весь портал — папки чатов, этапы «Моего плана», теги
--    задач и базы знаний, календари и события (проект хранит #rrggbb, тема
--    группы — ключ в настройках чата: их проверки не меняются);
-- 2. иконки своих папок чатов и проектов «Задач»:
-- ключ набора портала (apps/admin/src/lib/mark-icons.ts), null — «Папка».
-- База проверяет только вид ключа: новые иконки набора миграции не требуют.
-- Идемпотентно.
-- ============================================================================

-- ---- Палитра ----------------------------------------------------------------

create or replace function public.palette_colors()
returns text[]
language sql immutable as $$
  select array['green', 'yellow', 'orange', 'red', 'purple', 'blue', 'sky', 'lime', 'pink', 'gray',
               'mint', 'sand', 'peach', 'rose', 'lilac', 'indigo', 'teal', 'olive', 'plum', 'coffee']
$$;
revoke all on function public.palette_colors() from public, anon;
grant execute on function public.palette_colors() to authenticated, service_role;
comment on function public.palette_colors() is
  'Ключи общей палитры портала (apps/admin/src/lib/palette.ts): 10 основных цветов и ещё 10.';

alter table public.chat_folders drop constraint if exists chat_folders_color_check;
alter table public.chat_folders add constraint chat_folders_color_check
  check (color is null or color = any (public.palette_colors()));
alter table public.task_plan_columns drop constraint if exists task_plan_columns_color_check;
alter table public.task_plan_columns add constraint task_plan_columns_color_check
  check (color is null or color = any (public.palette_colors()));
alter table public.task_plan_stage_colors drop constraint if exists task_plan_stage_colors_color_check;
alter table public.task_plan_stage_colors add constraint task_plan_stage_colors_color_check
  check (color = any (public.palette_colors()));
alter table public.task_tags drop constraint if exists task_tags_color_check;
alter table public.task_tags add constraint task_tags_color_check
  check (color is null or color = any (public.palette_colors()));
alter table public.kb_tags drop constraint if exists kb_tags_color_check;
alter table public.kb_tags add constraint kb_tags_color_check
  check (color = any (public.palette_colors()));
-- amber и violet — ключи прежней палитры календарей: у заведённых остаются.
alter table public.cal_calendars drop constraint if exists cal_calendars_color_check;
alter table public.cal_calendars add constraint cal_calendars_color_check
  check (color = any (public.palette_colors()) or color in ('amber', 'violet'));

-- Проекты: прежние девять ярких цветов — ближайшими цветами палитры.
update public.task_projects p
   set color = v.new
  from (values
    ('#3e63dd', '#6a9cf6'),
    ('#0d9488', '#5fb8b0'),
    ('#16a34a', '#74cc9a'),
    ('#ca8a04', '#efcf5e'),
    ('#ea580c', '#f2a66a'),
    ('#dc2626', '#e87a6e'),
    ('#db2777', '#d97cb8'),
    ('#7c3aed', '#a193e8'),
    ('#475569', '#8a93a3')
       ) as v (old, new)
 where p.color = v.old;

-- Цвет события: прежние ключи (палитра Google) остаются у старых событий.
CREATE OR REPLACE FUNCTION public.cal_event_colors()
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE
AS $function$
  select array['radicchio', 'cherry', 'flamingo', 'tomato', 'tangerine', 'pumpkin', 'mango',
               'banana', 'citron', 'avocado', 'pistachio', 'basil', 'sage', 'eucalyptus',
               'peacock', 'cobalt', 'blueberry', 'lavender', 'wisteria', 'grape', 'amethyst',
               'graphite', 'birch', 'cocoa'] || public.palette_colors()
$function$;

CREATE OR REPLACE FUNCTION public.task_plan_column_color(p_id uuid, p_color text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := public.chat_require_portal();
begin
  if p_color is not null and p_color <> all (public.palette_colors()) then
    raise exception 'task_plan_column_invalid' using errcode = '22023';
  end if;
  update public.task_plan_columns set color = p_color where id = p_id and user_id = v_uid;
  if not found then
    raise exception 'task_plan_column_not_found' using errcode = '42501';
  end if;
end;
$function$;

CREATE OR REPLACE FUNCTION public.task_plan_stage_color(p_stage text, p_color text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := public.chat_require_portal();
begin
  if p_stage is null or p_stage not in ('inbox', 'done')
     or (p_color is not null and p_color <> all (public.palette_colors())) then
    raise exception 'task_plan_column_invalid' using errcode = '22023';
  end if;
  if p_color is null then
    delete from public.task_plan_stage_colors where user_id = v_uid and stage = p_stage;
  else
    insert into public.task_plan_stage_colors (user_id, stage, color)
    values (v_uid, p_stage, p_color)
    on conflict (user_id, stage) do update set color = excluded.color;
  end if;
end;
$function$;

CREATE OR REPLACE FUNCTION public.task_tag_save(p_id uuid, p_name text, p_color text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := public.chat_require_portal();
  v_name text := public.task_tag_name(p_name);
  v_id uuid;
  g public.task_tags;
begin
  if v_name = '' then
    raise exception 'task_tag_invalid' using errcode = '22023';
  end if;
  if p_color is not null and p_color <> all (public.palette_colors()) then
    raise exception 'task_tag_invalid' using errcode = '22023';
  end if;
  if p_id is null then
    select id into v_id from public.task_tags where lower(name) = lower(v_name);
    if v_id is not null then
      return v_id;
    end if;
    insert into public.task_tags (name, color, created_by) values (v_name, p_color, v_uid)
    returning id into v_id;
    return v_id;
  end if;
  select * into g from public.task_tags where id = p_id;
  if not found then
    raise exception 'task_tag_not_found' using errcode = '42501';
  end if;
  if g.created_by is distinct from v_uid and not public.access_has_right(v_uid, 'tasks.admin') then
    raise exception 'task_tag_forbidden' using errcode = '42501';
  end if;
  if exists (select 1 from public.task_tags where lower(name) = lower(v_name) and id <> p_id) then
    raise exception 'task_tag_exists' using errcode = '23505';
  end if;
  update public.task_tags set name = v_name, color = p_color where id = p_id;
  return p_id;
end;
$function$;

-- ---- Иконки -----------------------------------------------------------------

alter table public.chat_folders add column if not exists icon text;
alter table public.chat_folders drop constraint if exists chat_folders_icon_check;
alter table public.chat_folders add constraint chat_folders_icon_check
  check (icon is null or icon ~ '^[a-z0-9-]{1,32}$');

alter table public.task_projects add column if not exists icon text;
alter table public.task_projects drop constraint if exists task_projects_icon_check;
alter table public.task_projects add constraint task_projects_icon_check
  check (icon is null or icon ~ '^[a-z0-9-]{1,32}$');

-- ---- Папки чатов ------------------------------------------------------------

drop function if exists public.chat_folders_list();
CREATE OR REPLACE FUNCTION public.chat_folders_list()
 RETURNS TABLE(id uuid, title text, sort_order integer, chat_ids uuid[], color text, icon text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select f.id, f.title, f.sort_order,
         array(select x from unnest(f.chat_ids) x
                where exists (select 1 from public.chat_members cm
                               where cm.chat_id = x and cm.user_id = auth.uid())),
         f.color, f.icon
    from public.chat_folders f
   where f.user_id = auth.uid()
   order by f.sort_order, f.created_at
$function$;
revoke all on function public.chat_folders_list() from public, anon;
grant execute on function public.chat_folders_list() to authenticated;
comment on function public.chat_folders_list() is
  'Свои папки чатов по порядку: название, цвет (ключ палитры или null), иконка (ключ или null — папка), чаты.';

-- p_color, p_icon: null — не менять (старая вкладка, «В папку»), пустая
-- строка — без цвета / иконка «Папка».
drop function if exists public.chat_folder_save(uuid, text, uuid[], integer, text);
CREATE OR REPLACE FUNCTION public.chat_folder_save(p_id uuid, p_title text, p_chat_ids uuid[], p_sort_order integer DEFAULT NULL::integer, p_color text DEFAULT NULL::text, p_icon text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := public.chat_require_portal();
  v_title text := btrim(coalesce(p_title, ''));
  v_color text := nullif(p_color, '');
  v_icon text := nullif(nullif(p_icon, ''), 'folder');
  v_ids uuid[];
  v_id uuid;
begin
  if char_length(v_title) not between 1 and 40 then
    raise exception 'chat_folder_title_invalid' using errcode = '22023';
  end if;
  if v_color is not null and v_color <> all (public.palette_colors()) then
    raise exception 'chat_folder_color_invalid' using errcode = '22023';
  end if;
  if v_icon is not null and v_icon !~ '^[a-z0-9-]{1,32}$' then
    raise exception 'chat_folder_icon_invalid' using errcode = '22023';
  end if;
  select coalesce(array_agg(distinct x), '{}') into v_ids
    from unnest(coalesce(p_chat_ids, '{}')) x
   where exists (select 1 from public.chat_members cm where cm.chat_id = x and cm.user_id = v_uid);
  if p_id is null then
    if (select count(*) from public.chat_folders where user_id = v_uid) >= 20 then
      raise exception 'chat_too_many_folders' using errcode = '22023';
    end if;
    insert into public.chat_folders (user_id, title, chat_ids, color, icon, sort_order)
    values (v_uid, v_title, v_ids, v_color, v_icon,
            coalesce(p_sort_order, (select coalesce(max(sort_order), 0) + 1 from public.chat_folders
                                     where user_id = v_uid)))
    returning id into v_id;
  else
    update public.chat_folders
       set title = v_title, chat_ids = v_ids, sort_order = coalesce(p_sort_order, sort_order),
           color = case when p_color is null then color else v_color end,
           icon = case when p_icon is null then icon else v_icon end
     where id = p_id and user_id = v_uid
    returning id into v_id;
    if v_id is null then
      raise exception 'chat_forbidden' using errcode = '42501';
    end if;
  end if;
  return v_id;
end;
$function$;
revoke all on function public.chat_folder_save(uuid, text, uuid[], integer, text, text) from public, anon;
grant execute on function public.chat_folder_save(uuid, text, uuid[], integer, text, text) to authenticated;

-- ---- Проекты ----------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.task_project_brief(p_project uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select jsonb_build_object('id', p.id, 'title', p.title, 'color', p.color, 'icon', p.icon)
    from public.task_projects p where p.id = p_project
$function$;

CREATE OR REPLACE FUNCTION public.task_project_json(pr task_projects, p_uid uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select jsonb_build_object(
    'id', pr.id, 'title', pr.title, 'description', pr.description, 'color', pr.color, 'icon', pr.icon,
    'kind', pr.kind, 'visibility', pr.visibility, 'deadline_rule', pr.deadline_rule,
    'requires_review', pr.requires_review, 'unit_id', pr.unit_id, 'unit_scope', pr.unit_scope,
    'with_subunits', pr.with_subunits, 'chat_id', pr.chat_id, 'archived_at', pr.archived_at,
    'created_at', pr.created_at,
    'my_role', public.task_project_role(pr.id, p_uid),
    'can_manage', public.task_project_manages(pr.id, p_uid),
    'member_count', (select count(*) from public.task_project_members m where m.project_id = pr.id),
    'open_count', (select count(*) from public.tasks t
                    where t.project_id = pr.id and t.status not in ('done', 'cancelled')),
    'overdue_count', (select count(*) from public.tasks t
                       where t.project_id = pr.id and t.status in ('new', 'in_progress', 'deferred')
                         and t.deadline < now()))
$function$;

CREATE OR REPLACE FUNCTION public.task_project_save(p_id uuid, p jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := public.chat_require_portal();
  v_id uuid := p_id;
  v_title text := btrim(coalesce(p->>'title', ''));
  v_icon text := nullif(nullif(p->>'icon', ''), 'folder');
  v_chat uuid;
  i integer := 0;
  s text;
begin
  if char_length(v_title) not between 1 and 120 then
    raise exception 'project_title_invalid' using errcode = '22023';
  end if;
  if v_icon is not null and v_icon !~ '^[a-z0-9-]{1,32}$' then
    raise exception 'project_icon_invalid' using errcode = '22023';
  end if;
  if v_id is null then
    insert into public.task_projects (title, description, color, icon, kind, visibility, deadline_rule,
                                      requires_review, unit_id, unit_scope, with_subunits, created_by)
    values (v_title, nullif(btrim(coalesce(p->>'description', '')), ''), nullif(p->>'color', ''), v_icon,
            coalesce(nullif(p->>'kind', ''), 'project'), coalesce(nullif(p->>'visibility', ''), 'closed'),
            coalesce(nullif(p->>'deadline_rule', ''), 'reason'),
            coalesce((p->>'requires_review')::boolean, false), nullif(p->>'unit_id', '')::uuid,
            coalesce(nullif(p->>'unit_scope', ''), 'all'), coalesce((p->>'with_subunits')::boolean, true),
            v_uid)
    returning id into v_id;
    insert into public.task_project_members (project_id, user_id, role) values (v_id, v_uid, 'owner');
    perform public.access_reach_require(v_uid, 'watch', public.task_uuid_array(p->'members'));
    insert into public.task_project_members (project_id, user_id, role)
    select v_id, u, 'member' from unnest(public.task_uuid_array(p->'members')) u
     where u <> v_uid and public.is_portal_user(u)
     limit 1000
    on conflict do nothing;
    foreach s in array array['Входящие', 'В планах нужно сделать', 'Запланировано', 'В процессе', 'Готово'] loop
      i := i + 1;
      insert into public.task_stages (project_id, title, sort_order) values (v_id, s, i);
    end loop;
    insert into public.chat_chats (kind, title, created_by, settings)
    values ('project', left(v_title, 100), v_uid,
            jsonb_build_object('pin', 'all', 'post', 'all', 'add', 'admins', 'project_id', v_id))
    returning id into v_chat;
    update public.task_projects set chat_id = v_chat where id = v_id;
    perform public.access_reach_require(v_uid, 'watch',
      array(select u from public.task_project_unit_users(v_id) u
             where not exists (select 1 from public.task_project_members m
                                where m.project_id = v_id and m.user_id = u)));
    perform public.task_project_sync_unit(v_id);
    perform public.chat_system_message(v_chat, v_uid,
      jsonb_build_object('type', 'project_created', 'title', v_title));
    perform public.chat_broadcast(v_chat, jsonb_build_object('type', 'chat'));
    return v_id;
  end if;

  if not public.task_project_manages(v_id, v_uid) then
    raise exception 'project_forbidden' using errcode = '42501';
  end if;
  update public.task_projects
     set title = v_title,
         description = nullif(btrim(coalesce(p->>'description', '')), ''),
         color = nullif(p->>'color', ''),
         -- Старая вкладка портала иконку не присылает — остаётся прежняя.
         icon = case when p ? 'icon' then v_icon else icon end,
         kind = coalesce(nullif(p->>'kind', ''), kind),
         visibility = coalesce(nullif(p->>'visibility', ''), visibility),
         deadline_rule = coalesce(nullif(p->>'deadline_rule', ''), deadline_rule),
         requires_review = coalesce((p->>'requires_review')::boolean, requires_review),
         unit_id = case when p ? 'unit_id' then nullif(p->>'unit_id', '')::uuid else unit_id end,
         unit_scope = coalesce(nullif(p->>'unit_scope', ''), unit_scope),
         with_subunits = coalesce((p->>'with_subunits')::boolean, with_subunits),
         updated_at = now()
   where id = v_id
  returning chat_id into v_chat;
  if v_chat is not null then
    update public.chat_chats set title = left(v_title, 100) where id = v_chat;
    perform public.chat_broadcast(v_chat, jsonb_build_object('type', 'chat'));
  end if;
  -- Подразделение проекта: новых людей — только тех, кого можно.
  perform public.access_reach_require(v_uid, 'watch',
    array(select u from public.task_project_unit_users(v_id) u
           where not exists (select 1 from public.task_project_members m
                              where m.project_id = v_id and m.user_id = u)));
  perform public.task_project_sync_unit(v_id);
  return v_id;
end;
$function$;

-- Проекты в окне «Кому открыт календарь» — с иконкой.
CREATE OR REPLACE FUNCTION public.cal_source_options()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := public.chat_require_portal();
  v_company boolean := public.cal_can_company(v_uid);
begin
  return jsonb_build_object(
    'company', v_company,
    'units', coalesce((
      select jsonb_agg(u.id order by cardinality(u.path), u.sort_order, u.name)
        from public.org_units u
       where v_company or exists (
               select 1 from public.org_unit_members m
                where m.user_id = v_uid and m.member_role in ('head', 'deputy')
                  and (m.unit_id = u.id or m.unit_id = any (u.path)))), '[]'::jsonb),
    'projects', coalesce((
      select jsonb_agg(jsonb_build_object('id', p.id, 'title', p.title, 'color', p.color, 'icon', p.icon) order by lower(p.title))
        from public.task_projects p
       where p.archived_at is null
         and exists (select 1 from public.task_project_members pm
                      where pm.project_id = p.id and pm.user_id = v_uid)), '[]'::jsonb));
end;
$function$;

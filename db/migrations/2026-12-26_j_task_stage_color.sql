-- ============================================================================
-- Цвет этапа канбана проекта (решение владельца 2026-12-25), как у своих
-- этапов «Моего плана»: полоска сверху колонки, ключ общей палитры
-- (palette_colors(), null — без цвета). Меняет ведущий проекта; у «Входящих» и
-- «Готово» цвет постоянный (stage_fixed). Идемпотентно.
-- ============================================================================

alter table public.task_stages add column if not exists color text;
alter table public.task_stages drop constraint if exists task_stages_color_check;
alter table public.task_stages add constraint task_stages_color_check
  check (color is null or color = any (public.palette_colors()));

create or replace function public.task_stage_color(p_id uuid, p_color text)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_project uuid;
begin
  if p_color is not null and p_color <> all (public.palette_colors()) then
    raise exception 'stage_color_invalid' using errcode = '22023';
  end if;
  select project_id into v_project from public.task_stages where id = p_id;
  if v_project is null then
    raise exception 'project_not_found' using errcode = '42501';
  end if;
  if not public.task_project_manages(v_project, public.chat_require_portal()) then
    raise exception 'project_forbidden' using errcode = '42501';
  end if;
  if p_id in (public.task_stage_edge(v_project, false), public.task_stage_edge(v_project, true)) then
    raise exception 'stage_fixed' using errcode = '22023';
  end if;
  update public.task_stages set color = p_color where id = p_id;
end;
$$;
revoke all on function public.task_stage_color(uuid, text) from public, anon;
grant execute on function public.task_stage_color(uuid, text) to authenticated;
comment on function public.task_stage_color(uuid, text) is
  'Цвет этапа канбана проекта (ключ палитры, null — без цвета). Ведущий проекта; «Входящие» и «Готово» — нельзя.';

-- Этапы — с цветом.
CREATE OR REPLACE FUNCTION public.task_project_get(p_project uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := public.chat_require_portal();
  pr public.task_projects;
begin
  select * into pr from public.task_projects where id = p_project;
  if not found or not (pr.visibility = 'open' or public.task_project_role(p_project, v_uid) is not null
                       or public.access_has_right(v_uid, 'tasks.admin')) then
    raise exception 'project_not_found' using errcode = '42501';
  end if;
  return public.task_project_json(pr, v_uid) || jsonb_build_object(
    'members', coalesce((select jsonb_agg(jsonb_build_object('user_id', m.user_id, 'role', m.role,
                                                             'source', m.source)
                                          order by case m.role when 'owner' then 0 when 'moderator' then 1 else 2 end,
                                                   m.added_at)
                           from public.task_project_members m where m.project_id = p_project), '[]'),
    'stages', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'title', s.title, 'sort_mode', s.sort_mode,
                                                            'color', s.color)
                                         order by s.sort_order, s.created_at)
                          from public.task_stages s where s.project_id = p_project), '[]'));
end;
$function$;

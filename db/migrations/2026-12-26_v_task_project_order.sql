-- ============================================================================
-- Свой порядок проектов в меню «Задач» (решение владельца 2026-12-25): проект
-- перетаскивают или двигают «Выше» / «Ниже», как свои папки чатов. Порядок
-- личный — у коллег ничего не меняется. Проект без места (новый или только
-- что открытый человеку) — после расставленных, по названию. Идемпотентно.
-- ============================================================================

create table if not exists public.task_project_order (
  user_id uuid not null references auth.users(id) on delete cascade,
  project_id uuid not null references public.task_projects(id) on delete cascade,
  sort_order integer not null,
  primary key (user_id, project_id)
);
create index if not exists task_project_order_project_idx on public.task_project_order (project_id);
alter table public.task_project_order enable row level security;
revoke all on public.task_project_order from public, anon, authenticated;
comment on table public.task_project_order is
  'Личный порядок проектов в меню «Задач». Закрыта браузеру: пишет task_projects_reorder.';

create or replace function public.task_projects_reorder(p_ids uuid[])
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_uid uuid := public.chat_require_portal();
  v_admin boolean := public.access_has_right(v_uid, 'tasks.admin');
begin
  -- Только видимые человеку проекты; расставленные раньше, но не присланные
  -- (архивные, появились в другой вкладке), — после присланных.
  with ordered as (
    select pr.id, row_number() over (
             order by array_position(p_ids, pr.id) nulls last, o.sort_order, lower(pr.title), pr.id) as n
      from public.task_projects pr
      left join public.task_project_order o on o.project_id = pr.id and o.user_id = v_uid
     where (pr.id = any (p_ids) or o.project_id is not null)
       and (v_admin or pr.visibility = 'open'
            or exists (select 1 from public.task_project_members m
                        where m.project_id = pr.id and m.user_id = v_uid))
  )
  insert into public.task_project_order as t (user_id, project_id, sort_order)
  select v_uid, id, n from ordered
  on conflict (user_id, project_id) do update set sort_order = excluded.sort_order
   where t.sort_order is distinct from excluded.sort_order;
end;
$$;
revoke all on function public.task_projects_reorder(uuid[]) from public, anon;
grant execute on function public.task_projects_reorder(uuid[]) to authenticated;
comment on function public.task_projects_reorder(uuid[]) is
  'Личный порядок проектов в меню «Задач»: id по порядку. Чужие закрытые проекты пропускаются.';

-- Список — в порядке человека.
CREATE OR REPLACE FUNCTION public.task_projects_list()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := public.chat_require_portal();
  v_admin boolean := public.access_has_right(v_uid, 'tasks.admin');
begin
  return coalesce((
    select jsonb_agg(public.task_project_json(pr, v_uid)
                     order by pr.archived_at nulls first, o.sort_order nulls last, lower(pr.title))
      from public.task_projects pr
      left join public.task_project_order o on o.project_id = pr.id and o.user_id = v_uid
     where v_admin or pr.visibility = 'open'
        or exists (select 1 from public.task_project_members m
                    where m.project_id = pr.id and m.user_id = v_uid)), '[]');
end;
$function$;

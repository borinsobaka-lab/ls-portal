-- Счётчик «Пункты на мне» (2026-12-18): task_counters отдаёт и `checklist` —
-- открытые задачи, где на человеке есть невыполненный пункт чек-листа (тот же
-- набор, что список «Пункты на мне»: task_list с checklist_mine). Раньше у
-- пункта меню числа не было вовсе. Пункт на постановщике (себе) тоже
-- считается. Остальное — как в 2026-12-09_z_task_team_report.sql.

create or replace function public.task_counters()
 returns jsonb
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  with mine as (
    select t.id, t.status, t.deadline, t.activity_at, m.role
      from public.task_members m join public.tasks t on t.id = m.task_id
     where m.user_id = auth.uid()
  ),
  flags as (
    select mine.id,
           bool_or(role = 'assignee' and status in ('new', 'in_progress', 'deferred') and deadline < now()) as overdue,
           bool_or(role = 'creator' and status = 'review') as review,
           bool_or(role in ('assignee', 'coassignee') and status not in ('done', 'cancelled')
                   and not exists (select 1 from public.task_user_state s
                                    where s.task_id = mine.id and s.user_id = auth.uid()
                                      and s.seen_at >= mine.activity_at)) as unseen
      from mine group by mine.id
  )
  select jsonb_build_object(
    'overdue', count(*) filter (where overdue),
    'review', count(*) filter (where review),
    'unseen', count(*) filter (where unseen),
    'badge', count(*) filter (where overdue or review or unseen),
    'checklist', (select count(distinct i.task_id)
                    from public.task_checklist_items i
                    join public.tasks t on t.id = i.task_id
                   where i.assignee_id = auth.uid() and i.done_at is null
                     and t.status not in ('done', 'cancelled')),
    'leader', exists (select 1 from public.org_unit_members u
                       where u.user_id = auth.uid() and u.member_role in ('head', 'deputy'))
              or coalesce(public.access_has_right(auth.uid(), 'tasks.admin'), false))
    from flags
$function$;

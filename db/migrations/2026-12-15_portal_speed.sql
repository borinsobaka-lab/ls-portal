-- Скорость портала (2026-12-15).
--
-- 1) «В сети» — отдельным лёгким запросом. Портал раз в минуту и при каждом
--    переходе между разделами перезапрашивал весь справочник company_people
--    (роли, клубы, подразделения ~500 человек) только ради last_seen_at.
--    Теперь справочник держится в кэше браузера, а раз в минуту приходит
--    company_presence: кто был на портале за последние 10 минут.
-- 2) Индекс пунктов чек-листов по задаче: task_json считает пункты для
--    каждой строки списка задач (а task_counters и task_get — для своей),
--    индекса по task_id не было.

create or replace function public.company_presence()
returns table (user_id uuid, last_seen_at timestamptz)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.is_portal_user(auth.uid()) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return query
  select pr.user_id, pr.last_seen_at
    from public.portal_presence pr
   where pr.last_seen_at > now() - interval '10 minutes'
     and pr.user_id in (select public.portal_people_ids());
end;
$$;

revoke all on function public.company_presence() from public, anon;
grant execute on function public.company_presence() to authenticated, service_role;

create index if not exists task_checklist_items_task_idx
  on public.task_checklist_items (task_id);

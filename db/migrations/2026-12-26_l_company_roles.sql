-- ============================================================================
-- Роли портала в окне выбора людей (решение владельца 2026-12-25): слева,
-- кроме списков и подразделений, — роли. `company_roles()` — роль и люди с
-- ней: выданной лично, через подразделение или должность (итог считает
-- access_reach_compile — `access_reach_rights.keys`). Личных ролей и тех, кого
-- вызывающий не видит («Кому можно»), нет; роль без видимых людей не отдаётся.
--
-- Там же чек-лист «Что тестировать». Идемпотентно.
-- ============================================================================

create or replace function public.company_roles()
returns table (id uuid, name text, user_ids uuid[])
language plpgsql stable security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_hidden uuid[];
begin
  if not public.is_portal_user(v_uid) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  v_hidden := public.access_reach_hidden(v_uid);
  return query
  with held as (
    select k.key as role_id, r.user_id
      from public.access_reach_rights r cross join lateral unnest(r.keys) k(key)
     where r.user_id in (select public.portal_people_ids())
       and r.user_id <> all (v_hidden)
  )
  select ro.id, ro.name, array_agg(distinct h.user_id)
    from public.access_roles ro join held h on h.role_id = ro.id
   where ro.personal_user_id is null
   group by ro.id
   order by ro.sort_order, lower(ro.name);
end;
$function$;

revoke all on function public.company_roles() from public, anon;
grant execute on function public.company_roles() to authenticated;
comment on function public.company_roles() is
  'Роли портала и люди с ними (кого вызывающий видит) — для выбора людей; любому человеку портала.';

update public.dev_test_items i
   set details = i.details || E'\n' || v.line
  from public.dev_test_plans p,
       (values
    ('chats', 'people_lists', 'Легко ли в окне выбора найти людей по роли — блок «Роли» слева, под подразделениями')
       ) as v (plan, key, line)
 where p.key = v.plan and i.plan_id = p.id and i.key = v.key
   and position(v.line in i.details) = 0;

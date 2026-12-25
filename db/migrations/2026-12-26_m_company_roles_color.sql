-- ============================================================================
-- Цвет роли в окне выбора людей (решение владельца 2026-12-25): перед
-- названием роли — точка её цвета, как в «Пользователях и ролях».
-- `company_roles()` отдаёт и `color` (#rrggbb, null — без цвета). Тип ответа
-- меняется, поэтому функция пересоздаётся. Идемпотентно.
-- ============================================================================

drop function if exists public.company_roles();
create function public.company_roles()
returns table (id uuid, name text, user_ids uuid[], color text)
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
  select ro.id, ro.name, array_agg(distinct h.user_id), ro.color
    from public.access_roles ro join held h on h.role_id = ro.id
   where ro.personal_user_id is null
   group by ro.id
   order by ro.sort_order, lower(ro.name);
end;
$function$;

revoke all on function public.company_roles() from public, anon;
grant execute on function public.company_roles() to authenticated;
comment on function public.company_roles() is
  'Роли портала (название, цвет) и люди с ними (кого вызывающий видит) — для выбора людей; любому человеку портала.';

-- ============================================================================
-- «Пользователи и роли»: дыры повышения прав (аудит MCP 2026-12-24; есть и в
-- портале — те же RPC зовут кнопки).
--
--  * `access_role_save`: человек с «Управляет ролями» (не суперадминистратор)
--    добавляет в роль только права, которые мог бы выдать сам
--    (`access_perm_grant_problem`: сетевое — есть у него, база знаний и
--    «Скрипты LS» — как при выдаче роли, права «в клубе» — только
--    администратору всех пользователей), иначе `access_role_grant`; права и
--    «Кому можно» роли, которая выдана ему самому, не меняет —
--    `access_role_self` (название, описание, цвет — можно);
--  * `access_user_save`: смена должности (и «Доступа до»), от которой у
--    человека прибавляются права, — та же проверка, что у оргструктуры
--    (`access_structure_guard` смотрит и на `user.update` / `user.create`);
--    тип «Управляющая компания» (открывает ИИ-агентов — `mcp_can_use`) ставит
--    суперадминистратор, администратор всех пользователей или человек с
--    правом `mcp.use`, иначе `access_hq_forbidden`;
--  * `access_user`, `access_explain`, `access_user_reach_get`,
--    `access_user_reach_people`: чужую карточку открывает тот, кто видит
--    человека в списке `access_users` (`access_can_view_user`) — партнёр
--    больше не читает карточку любого;
--  * `org_member_set`: себя руководителем или заместителем подразделения
--    не-суперадминистратор не назначает (`access_structure_self`).
--
-- Определения — действующие из db/schema/functions.sql с правками. Идемпотентно.
-- ============================================================================

-- ---------------------------------------------------------------- внутренние

-- Может ли человек добавить это право в роль (null — можно). Правила — как у
-- `access_grant_problem` при выдаче роли; у роли нет клубов, поэтому права
-- «в клубе» добавляет только администратор всех пользователей.
create or replace function public.access_perm_grant_problem(
  _actor public.access_user_rights, _perm_key text, _target_id uuid, _level text
)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  c public.access_permissions;
  v_my jsonb := coalesce(_actor.effective, '{}'::jsonb);
begin
  if 'portal.admin' = any (_actor.rights) then
    return null;
  end if;
  select * into c from public.access_permissions where key = _perm_key;
  if not found then
    return null;  -- неизвестный ключ отклонит внешний ключ таблицы
  end if;
  if _perm_key = 'kb.base' then
    if 'kb.admin' = any (_actor.rights) then
      return null;
    end if;
    if _target_id is null then
      return 'Доступ ко всем базам знаний добавляет в роль администратор баз знаний';
    end if;
    if coalesce(v_my->'kb'->>(_target_id::text), '') = ''
       or (_level = 'edit' and v_my->'kb'->>(_target_id::text) <> 'edit') then
      return format('Нельзя добавить в роль «%s» на базу, где у вас нет такого доступа', c.label);
    end if;
  elsif _perm_key = 'scripts' then
    if v_my->'rails' <> 'null'::jsonb and not coalesce(
         v_my->'rails' ? (case when _level = 'edit' then 'scripts-edit' else 'scripts' end), false) then
      return format('Нельзя добавить в роль «%s» — у вас его нет', c.label);
    end if;
  elsif c.scope = 'network' then
    if not (_perm_key = any (_actor.rights)) then
      return format('Нельзя добавить в роль «%s» — у вас его нет', c.label);
    end if;
  elsif not coalesce(_actor.manage_all, false) then
    return format('Права «в клубе» («%s») добавляет в роль администратор всех пользователей', c.label);
  end if;
  return null;
end;
$$;

revoke all on function public.access_perm_grant_problem(public.access_user_rights, text, uuid, text)
  from public, anon, authenticated;

-- Видит ли человек карточку другого: тот же отбор строк, что в `access_users`.
create or replace function public.access_can_view_user(_actor public.access_user_rights, _target uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select _target = _actor.user_id
      or 'portal.admin' = any (_actor.rights) or coalesce(_actor.manage_all, false)
      or _actor.rights && array['audit.view', 'roles.manage', 'structure.manage']
      or exists (
        select 1
          from public.portal_users pu
          left join public.access_user_rights r on r.user_id = pu.user_id
         where pu.user_id = _target
           and (pu.created_by = _actor.user_id
                or exists (select 1 from public.access_assignments x
                            where x.subject_type = 'user' and x.user_id = pu.user_id
                              and x.scope_type = 'studios' and x.scope_ids && _actor.manage_studio_ids)
                or (r.effective->'studios') ?| array(select s::text from unnest(_actor.manage_studio_ids) s)))
$$;

revoke all on function public.access_can_view_user(public.access_user_rights, uuid)
  from public, anon, authenticated;

-- ---------------------------------------------------------------- роли

CREATE OR REPLACE FUNCTION public.access_role_save(p jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  me public.access_user_rights := public.access_require('roles.manage');
  v_before integer := public.access_superadmin_count();
  v_id uuid := nullif(p->>'id', '')::uuid;
  v_role public.access_roles;
  v_perms jsonb := coalesce(p->'permissions', '[]'::jsonb);
  v_old jsonb;
  v_admin boolean := 'portal.admin' = any (me.rights);
  v_reach jsonb;
  v_after jsonb;
  v_problem text;
  v_mine boolean := false;
  r record;
begin
  if v_id is not null then
    select * into v_role from public.access_roles where id = v_id and personal_user_id is null;
    if not found then
      raise exception 'access_role_not_found' using errcode = 'P0002';
    end if;
  end if;
  if not v_admin then
    if v_role.locked or exists (select 1 from public.access_role_permissions
                                 where role_id = v_id and perm_key = 'portal.admin')
       or exists (select 1 from jsonb_array_elements(v_perms) e where e->>'perm_key' = 'portal.admin') then
      raise exception 'access_superadmin_only' using errcode = '42501';
    end if;
    -- Добавляемое в роль право — только то, что человек мог бы выдать сам.
    for r in
      select distinct e->>'perm_key' as k, nullif(e->>'target_id', '')::uuid as t,
             coalesce(e->>'level', 'on') as l
        from jsonb_array_elements(v_perms) e
       where not exists (select 1 from public.access_role_permissions rp
                          where rp.role_id = v_id and rp.perm_key = e->>'perm_key'
                            and rp.target_id is not distinct from nullif(e->>'target_id', '')::uuid
                            and rp.level = coalesce(e->>'level', 'on'))
    loop
      v_problem := public.access_perm_grant_problem(me, r.k, r.t, r.l);
      if v_problem is not null then
        raise exception 'access_role_grant' using errcode = '42501', detail = v_problem;
      end if;
    end loop;
    -- Роль выдана самому человеку (лично, подразделению, должности).
    v_mine := v_id is not null and coalesce(auth.uid() = any (public.access_role_user_ids(v_id)), false);
  end if;
  -- Права «в клубе» без доступа к данным клуба ничего не дают.
  if exists (select 1 from jsonb_array_elements(v_perms) e
              join public.access_permissions c on c.key = e->>'perm_key'
             where c.scope = 'studio' and c.key like 'club.%')
     and not exists (select 1 from jsonb_array_elements(v_perms) e where e->>'perm_key' = 'studio.tier') then
    raise exception 'access_sections_need_tier' using errcode = '22023';
  end if;

  if v_id is null then
    insert into public.access_roles (name, description, color, created_by, updated_by, sort_order)
    values (btrim(p->>'name'), nullif(btrim(coalesce(p->>'description', '')), ''),
            nullif(p->>'color', ''), auth.uid(), auth.uid(),
            coalesce((select max(sort_order) + 1 from public.access_roles where personal_user_id is null), 0))
    returning * into v_role;
  else
    select coalesce(jsonb_agg(jsonb_build_object('perm_key', perm_key, 'target_id', target_id, 'level', level)
                              order by perm_key, target_id), '[]') into v_old
      from public.access_role_permissions where role_id = v_id;
    update public.access_roles
       set name = btrim(p->>'name'),
           description = nullif(btrim(coalesce(p->>'description', '')), ''),
           color = nullif(p->>'color', ''),
           updated_at = now(), updated_by = auth.uid()
     where id = v_id
    returning * into v_role;
  end if;

  if not v_role.locked then
    delete from public.access_role_permissions rp
     where rp.role_id = v_role.id
       and not exists (select 1 from jsonb_array_elements(v_perms) e
                        where e->>'perm_key' = rp.perm_key
                          and nullif(e->>'target_id', '')::uuid is not distinct from rp.target_id
                          and coalesce(e->>'level', 'on') = rp.level);
    insert into public.access_role_permissions (role_id, perm_key, target_id, level)
    select distinct v_role.id, e->>'perm_key', nullif(e->>'target_id', '')::uuid, coalesce(e->>'level', 'on')
      from jsonb_array_elements(v_perms) e
     where not exists (select 1 from public.access_role_permissions rp
                        where rp.role_id = v_role.id and rp.perm_key = e->>'perm_key'
                          and rp.target_id is not distinct from nullif(e->>'target_id', '')::uuid);
    -- Тот же ключ и база, другой уровень — уровень меняем.
    update public.access_role_permissions rp
       set level = coalesce(e->>'level', 'on')
      from jsonb_array_elements(v_perms) e
     where rp.role_id = v_role.id and rp.perm_key = e->>'perm_key'
       and rp.target_id is not distinct from nullif(e->>'target_id', '')::uuid
       and rp.level <> coalesce(e->>'level', 'on');
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('perm_key', perm_key, 'target_id', target_id, 'level', level)
                            order by perm_key, target_id), '[]') into v_after
    from public.access_role_permissions where role_id = v_role.id;
  -- Права своей роли меняет другой администратор.
  if v_mine and v_old is distinct from v_after then
    raise exception 'access_role_self' using errcode = '42501';
  end if;
  perform public.access_log_add(
    case when v_id is null then 'role.create' else 'role.update' end,
    format(case when v_id is null then 'Создана роль «%s»' else 'Изменена роль «%s»' end, v_role.name),
    null, v_role.id,
    jsonb_build_object('before', v_old, 'after', v_after));
  -- «Кому можно»: роль суперадминистратора ограничений не знает.
  if p ? 'reach' and not v_role.locked then
    v_reach := public.access_reach_json(v_role.id, null);
    if public.access_reach_write(v_role.id, null, p->'reach') then
      if v_mine then
        raise exception 'access_role_self' using errcode = '42501';
      end if;
      perform public.access_reach_compile(public.access_role_user_ids(v_role.id));
      perform public.access_log_add('role.reach', format('Роль «%s»: кому можно', v_role.name), null, v_role.id,
        jsonb_build_object('before', v_reach, 'after', public.access_reach_json(v_role.id, null)));
    end if;
  end if;
  perform public.access_guard(v_before);
  return v_role.id;
end;
$function$;

-- ---------------------------------------------------------------- проверка «права прибавились»

CREATE OR REPLACE FUNCTION public.access_structure_guard()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  me public.access_user_rights;
  r record;
begin
  if v_uid is null or not exists (
       select 1 from public.access_log l
        where l.at = now() and l.actor_id = v_uid
          and (l.action in ('member.set', 'studio.owners', 'studio.update', 'studio.delete',
                            'user.update', 'user.create')
               or l.action like 'unit.%' or l.action like 'brand.%' or l.action like 'position.%')) then
    return;
  end if;
  select * into me from public.access_user_rights where user_id = v_uid;
  if found and 'portal.admin' = any (me.rights) then
    return;
  end if;
  for r in
    select l.target_user, l.details from public.access_log l
     where l.at = now() and l.actor_id = v_uid and l.action = 'effective'
       and l.target_user is not null
  loop
    if coalesce(r.details->'before', '{}'::jsonb) @> coalesce(r.details->'after', '{}'::jsonb) then
      continue;  -- права не прибавились
    end if;
    if r.target_user = v_uid then
      raise exception 'access_structure_self' using errcode = '42501';
    end if;
    if me.user_id is null or not public.access_can_manage_user(me, r.target_user)
       or exists (select 1 from jsonb_array_elements_text(coalesce(r.details->'after'->'rights', '[]'::jsonb)) x
                   where not (x = any (me.rights))
                     and not (coalesce(r.details->'before'->'rights', '[]'::jsonb) ? x)) then
      raise exception 'access_structure_grant' using errcode = '42501';
    end if;
  end loop;
end;
$function$;

-- ---------------------------------------------------------------- люди

CREATE OR REPLACE FUNCTION public.access_user_save(p_user uuid, p jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  me public.access_user_rights := public.access_actor();
  v_before integer := public.access_superadmin_count();
  v_exists boolean;
  v_name text;
begin
  if not ('users.manage' = any (me.rights)) then
    raise exception 'access_forbidden' using errcode = '42501';
  end if;
  select true into v_exists from public.portal_users where user_id = p_user;
  v_exists := coalesce(v_exists, false);
  if v_exists and p_user <> me.user_id and not public.access_can_manage_user(me, p_user) then
    raise exception 'access_forbidden' using errcode = '42501';
  end if;
  if not v_exists and public.is_staff(p_user) and not me.manage_all then
    -- Сотрудник других клубов, ещё не перенесённый в модель.
    raise exception 'access_forbidden' using errcode = '42501';
  end if;
  if not exists (select 1 from auth.users where id = p_user) then
    raise exception 'access_user_not_found' using errcode = 'P0002';
  end if;
  -- Должность и тип меняет только тот, кто управляет человеком; себе — данные.
  if p_user = me.user_id and not ('portal.admin' = any (me.rights)) then
    p := p - 'user_type' - 'position_id' - 'access_until';
  end if;
  -- Тип «Управляющая компания» открывает ИИ-агентов (mcp_can_use).
  if nullif(p->>'user_type', '') = 'hq'
     and not ('portal.admin' = any (me.rights) or coalesce(me.manage_all, false)
              or 'mcp.use' = any (me.rights))
     and not coalesce((select pu.user_type = 'hq' from public.portal_users pu where pu.user_id = p_user), false) then
    raise exception 'access_hq_forbidden' using errcode = '42501';
  end if;

  if not v_exists then
    insert into public.portal_users (user_id, user_type, position_id, access_until, note, created_by, updated_by)
    values (p_user, nullif(p->>'user_type', ''), nullif(p->>'position_id', '')::uuid,
            nullif(p->>'access_until', '')::date, nullif(btrim(coalesce(p->>'note', '')), ''),
            auth.uid(), auth.uid());
  else
    update public.portal_users
       set user_type = case when p ? 'user_type' then nullif(p->>'user_type', '') else user_type end,
           position_id = case when p ? 'position_id' then nullif(p->>'position_id', '')::uuid else position_id end,
           access_until = case when p ? 'access_until' then nullif(p->>'access_until', '')::date else access_until end,
           note = case when p ? 'note' then nullif(btrim(coalesce(p->>'note', '')), '') else note end,
           updated_at = now(), updated_by = auth.uid()
     where user_id = p_user;
  end if;

  if p ? 'last_name' and p ? 'first_name' then
    v_name := btrim(btrim(coalesce(p->>'last_name', '')) || ' ' || btrim(coalesce(p->>'first_name', '')));
    if v_name = '' then
      raise exception 'access_name_required' using errcode = '22023';
    end if;
    update public.profiles set full_name = v_name where id = p_user;
  end if;
  if p ? 'phone' then
    update public.profiles set phone = nullif(btrim(coalesce(p->>'phone', '')), '') where id = p_user;
  end if;

  perform public.access_log_add(case when v_exists then 'user.update' else 'user.create' end,
    format(case when v_exists then 'Изменены данные — %s' else 'Добавлен в портал — %s' end,
           public.access_user_name(p_user)),
    p_user, null, jsonb_build_object('fields', p));
  perform public.access_guard(v_before);
end;
$function$;

-- ---------------------------------------------------------------- карточка

CREATE OR REPLACE FUNCTION public.access_user(p_user uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  me public.access_user_rights;
  v jsonb;
begin
  me := public.access_actor();
  if p_user <> me.user_id
     and (not (me.rights && array['users.manage', 'roles.manage', 'audit.view', 'structure.manage'])
          or not coalesce(public.access_can_view_user(me, p_user), false)) then
    raise exception 'access_forbidden' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'user_id', pu.user_id,
    'email', u.email,
    'full_name', p.full_name,
    'phone', p.phone,
    'avatar_url', p.avatar_url,
    'user_type', pu.user_type,
    'position_id', pu.position_id,
    'status', pu.status,
    'access_until', pu.access_until,
    'note', pu.note,
    'blocked_at', pu.blocked_at,
    'blocked_reason', pu.blocked_reason,
    'created_at', pu.created_at,
    'created_by_name', public.access_user_name(pu.created_by),
    'last_sign_in_at', u.last_sign_in_at,
    'can_manage', public.access_can_manage_user(me, pu.user_id),
    'effective', coalesce(r.effective, '{}'::jsonb),
    'units', coalesce((select jsonb_agg(jsonb_build_object('unit_id', m.unit_id, 'member_role', m.member_role)
                                        order by m.created_at)
                         from public.org_unit_members m where m.user_id = pu.user_id), '[]'::jsonb),
    'assignments', coalesce((select jsonb_agg(to_jsonb(x) || jsonb_build_object(
                               'created_by_name', public.access_user_name(x.created_by),
                               'active', exists (select 1 from public.access_applicable(pu.user_id) y where y.id = x.id))
                               order by x.created_at)
                               from public.access_assignments x
                               join public.access_roles ro on ro.id = x.role_id
                              where x.subject_type = 'user' and x.user_id = pu.user_id
                                and ro.personal_user_id is null), '[]'::jsonb),
    'personal_role_id', (select ro.id from public.access_roles ro where ro.personal_user_id = pu.user_id),
    'personal', coalesce((select jsonb_agg(jsonb_build_object('perm_key', rp.perm_key,
                                                             'target_id', rp.target_id, 'level', rp.level))
                            from public.access_roles ro
                            join public.access_role_permissions rp on rp.role_id = ro.id
                           where ro.personal_user_id = pu.user_id), '[]'::jsonb)
  ) into v
    from public.portal_users pu
    join auth.users u on u.id = pu.user_id
    left join public.profiles p on p.id = pu.user_id
    left join public.access_user_rights r on r.user_id = pu.user_id
   where pu.user_id = p_user;
  if v is null then
    raise exception 'access_user_not_found' using errcode = 'P0002';
  end if;
  return v;
end;
$function$;

-- ---------------------------------------------------------------- откуда права

CREATE OR REPLACE FUNCTION public.access_explain(p_user uuid)
 RETURNS TABLE(assignment_id uuid, role_id uuid, role_name text, personal boolean, subject_type text, via text, scope_type text, scope_ids uuid[], valid_from timestamp with time zone, valid_until timestamp with time zone, perm_key text, target_id uuid, level text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  me public.access_user_rights;
begin
  if p_user is distinct from auth.uid() then
    me := public.access_actor();
    if not (me.rights && array['users.manage', 'roles.manage', 'audit.view', 'structure.manage'])
       or not coalesce(public.access_can_view_user(me, p_user), false) then
      raise exception 'access_forbidden' using errcode = '42501';
    end if;
  end if;
  return query
  select x.id, x.role_id, ro.name, ro.personal_user_id is not null, x.subject_type,
         case x.subject_type
           when 'user' then 'Лично'
           when 'unit' then 'Подразделение «' || un.name || '»'
                            || case when x.unit_members = 'heads' then ' (руководители)' else '' end
                            || case when x.with_subunits then ' и ниже' else '' end
           else 'Должность «' || po.name || '»'
         end,
         x.scope_type, x.scope_ids, x.valid_from, x.valid_until,
         rp.perm_key, rp.target_id, rp.level
    from public.access_applicable(p_user) x
    join public.access_roles ro on ro.id = x.role_id
    left join public.org_units un on un.id = x.unit_id
    left join public.org_positions po on po.id = x.position_id
    left join public.access_role_permissions rp on rp.role_id = x.role_id
   order by ro.sort_order, ro.name, rp.perm_key;
end;
$function$;

-- ---------------------------------------------------------------- «Кому можно» человека

CREATE OR REPLACE FUNCTION public.access_user_reach_get(p_user uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  me public.access_user_rights := public.access_actor();
  r public.access_reach_rights;
  v_people uuid[];
  v_total integer;
begin
  if not (me.rights && array['users.manage', 'roles.manage', 'audit.view', 'structure.manage'])
     or not coalesce(public.access_can_view_user(me, p_user), false) then
    raise exception 'access_forbidden' using errcode = '42501';
  end if;
  select * into r from public.access_reach_rights where user_id = p_user;
  v_people := array(select x from public.portal_people_ids() x where x <> p_user);
  v_total := cardinality(v_people);
  return jsonb_build_object(
    'can_edit', public.access_can_manage_user(me, p_user),
    'superadmin', public.access_has_right(p_user, 'portal.admin'),
    'deny', public.access_reach_json(null, p_user),
    'people', v_total,
    'result', (
      select jsonb_object_agg(k.kind, jsonb_build_object(
               'limited', case k.kind when 'see' then r.see_allow is not null
                                      when 'message' then r.message_allow is not null
                                      when 'task' then r.task_allow is not null
                                      else r.meet_allow is not null end,
               'count', v_total - cardinality(public.access_reach_blocked(p_user, k.kind, v_people))))
        from unnest(array['see', 'message', 'task', 'meet']) k(kind)));
end;
$function$;

-- ---------------------------------------------------------------- кого видит человек

CREATE OR REPLACE FUNCTION public.access_user_reach_people(p_user uuid, p_kind text)
 RETURNS uuid[]
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  me public.access_user_rights := public.access_actor();
  v_people uuid[];
  v_bad uuid[];
begin
  if not (me.rights && array['users.manage', 'roles.manage', 'audit.view', 'structure.manage'])
     or not coalesce(public.access_can_view_user(me, p_user), false) then
    raise exception 'access_forbidden' using errcode = '42501';
  end if;
  v_people := array(select x from public.portal_people_ids() x where x <> p_user);
  v_bad := public.access_reach_blocked(p_user, p_kind, v_people);
  return array(select x from unnest(v_people) x where x <> all (v_bad));
end;
$function$;

-- ---------------------------------------------------------------- оргструктура

CREATE OR REPLACE FUNCTION public.org_member_set(p_unit uuid, p_user uuid, p_role text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  me public.access_user_rights := public.access_require('structure.manage');
  v_before integer := public.access_superadmin_count();
begin
  -- Себя руководителем не назначают: руководителям подразделения идут роли и задачи подчинённых.
  if p_user = auth.uid() and p_role in ('head', 'deputy')
     and not ('portal.admin' = any (me.rights)) then
    raise exception 'access_structure_self' using errcode = '42501';
  end if;
  if p_role is null then
    delete from public.org_unit_members where unit_id = p_unit and user_id = p_user;
  else
    insert into public.org_unit_members (unit_id, user_id, member_role)
    values (p_unit, p_user, p_role)
    on conflict (unit_id, user_id) do update set member_role = excluded.member_role;
  end if;
  perform public.access_log_add('member.set',
    format('%s — %s: %s', (select name from public.org_units where id = p_unit),
           public.access_user_name(p_user),
           case p_role when 'head' then 'руководитель' when 'deputy' then 'заместитель'
                       when 'member' then 'сотрудник' else 'убран' end),
    p_user, null, jsonb_build_object('unit_id', p_unit, 'member_role', p_role));
  perform public.access_guard(v_before);
end;
$function$;

comment on function public.access_user(uuid) is
  'Карточка человека портала: себе или тому, кто видит его в списке access_users';

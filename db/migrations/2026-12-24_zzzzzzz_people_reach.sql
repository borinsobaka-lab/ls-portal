-- ============================================================================
-- Кто с кем работает на портале (решение владельца 2026-12-24, ACCESS.md,
-- «Кому можно»): у роли — кого видит, кому пишет и добавляет в чаты, кому
-- ставит задачи, кого зовёт на встречи (все / выбранные роли, подразделения
-- целиком, сотрудники); у человека — личные запреты по тем же четырём
-- видам, сильнее любой роли.
--
-- Как считается (быстро и без пар «человек × человек»):
--  * у каждого человека одна строка access_reach_rights: `keys` — его id,
--    роли и подразделения (со всеми выше), `<вид>_allow` — кого разрешают
--    его роли (null — без ограничений), `<вид>_deny` — личные запреты;
--  * «можно» = allow пересекается с keys того человека, а deny — нет;
--  * сменились роль, подразделение или должность — пересчитывается только
--    строка этого человека (access_compile), правило роли — только у тех, кому
--    она выдана.
--
-- Вид в роли не задан — роль на него не влияет; не задан ни в одной роли
-- человека — ограничений нет (как было до этой миграции). Задан в нескольких
-- ролях — разрешения складываются. Суперадминистратор — без ограничений.
-- Уже созданное (чаты, задачи, встречи) не меняется: проверяются только
-- новые люди. Идемпотентно.
-- ============================================================================

-- ---- 1. Таблицы (закрыты браузеру) -----------------------------------------

create table if not exists public.access_reach_modes (
  role_id uuid not null references public.access_roles (id) on delete cascade,
  kind text not null check (kind in ('see', 'message', 'task', 'meet')),
  -- list без строк в access_reach_targets — никого. Отдельно от строк: удалили
  -- последнее выбранное подразделение — роль не должна открыть всех.
  mode text not null check (mode in ('all', 'list')),
  primary key (role_id, kind)
);

create table if not exists public.access_reach_targets (
  id uuid primary key default gen_random_uuid(),
  -- Чьё правило: роль — разрешение, человек — личный запрет.
  role_id uuid references public.access_roles (id) on delete cascade,
  user_id uuid references public.portal_users (user_id) on delete cascade,
  kind text not null check (kind in ('see', 'message', 'task', 'meet')),
  target_role_id uuid references public.access_roles (id) on delete cascade,
  target_unit_id uuid references public.org_units (id) on delete cascade,
  target_user_id uuid references public.portal_users (user_id) on delete cascade,
  created_at timestamptz not null default now(),
  created_by uuid references auth.users (id) on delete set null,
  constraint access_reach_targets_owner_check check (num_nonnulls(role_id, user_id) = 1),
  constraint access_reach_targets_target_check
    check (num_nonnulls(target_role_id, target_unit_id, target_user_id) = 1)
);
create unique index if not exists access_reach_targets_uidx on public.access_reach_targets
  ((coalesce(role_id, user_id)), kind, (coalesce(target_role_id, target_unit_id, target_user_id)));
create index if not exists access_reach_targets_role_idx
  on public.access_reach_targets (role_id) where role_id is not null;
create index if not exists access_reach_targets_user_idx
  on public.access_reach_targets (user_id) where user_id is not null;
create index if not exists access_reach_targets_t_role_idx
  on public.access_reach_targets (target_role_id) where target_role_id is not null;
create index if not exists access_reach_targets_t_unit_idx
  on public.access_reach_targets (target_unit_id) where target_unit_id is not null;
create index if not exists access_reach_targets_t_user_idx
  on public.access_reach_targets (target_user_id) where target_user_id is not null;

create table if not exists public.access_reach_rights (
  user_id uuid primary key references auth.users (id) on delete cascade,
  keys uuid[] not null,
  see_allow uuid[], see_deny uuid[],
  message_allow uuid[], message_deny uuid[],
  task_allow uuid[], task_deny uuid[],
  meet_allow uuid[], meet_deny uuid[],
  updated_at timestamptz not null default now()
);

alter table public.access_reach_modes enable row level security;
alter table public.access_reach_targets enable row level security;
alter table public.access_reach_rights enable row level security;
revoke all on public.access_reach_modes, public.access_reach_targets, public.access_reach_rights
  from public, anon, authenticated;
grant all on public.access_reach_modes, public.access_reach_targets, public.access_reach_rights
  to service_role;

comment on table public.access_reach_modes is
  'Роль × вид (see / message / task / meet): all — все, list — только access_reach_targets. Нет строки — роль на вид не влияет.';
comment on table public.access_reach_targets is
  'Кому можно (role_id) и личные запреты (user_id): роль, подразделение целиком (с нижними) или сотрудник.';
comment on table public.access_reach_rights is
  'Итог по человеку: его ключи, кого разрешают роли (null — без ограничений) и личные запреты. Пишет только access_reach_compile.';

-- ---- 2. Пересчёт ------------------------------------------------------------

create or replace function public.access_reach_compile(_users uuid[])
returns void
language sql security definer set search_path = public as $$
  delete from public.access_reach_rights r
   where r.user_id = any (_users)
     and not exists (select 1 from public.portal_users pu where pu.user_id = r.user_id);

  with people as (
    select pu.user_id,
           pu.status = 'active'
             and (pu.access_until is null or pu.access_until >= public.access_today()) as active
      from public.portal_users pu
     where pu.user_id = any (_users)
  ),
  roles as materialized (
    select distinct p.user_id, a.role_id
      from people p cross join lateral public.access_applicable(p.user_id) a
     where p.active
  ),
  admins as (
    select distinct r.user_id
      from roles r
      join public.access_role_permissions rp on rp.role_id = r.role_id and rp.perm_key = 'portal.admin'
  ),
  keys as (
    select p.user_id,
           array(select p.user_id
                 union
                 select r.role_id from roles r
                   join public.access_roles ro on ro.id = r.role_id and ro.personal_user_id is null
                  where r.user_id = p.user_id
                 union
                 select unnest(array[u.id] || u.path)
                   from public.org_unit_members m join public.org_units u on u.id = m.unit_id
                  where m.user_id = p.user_id) as ids
      from people p
  ),
  modes as (
    select r.user_id, m.kind, bool_or(m.mode = 'all') as everyone
      from roles r join public.access_reach_modes m on m.role_id = r.role_id
     where not exists (select 1 from admins a where a.user_id = r.user_id)
     group by r.user_id, m.kind
  ),
  allowed as (
    select x.user_id, x.kind,
           array(select distinct coalesce(t.target_role_id, t.target_unit_id, t.target_user_id)
                   from roles r
                   join public.access_reach_modes m
                     on m.role_id = r.role_id and m.kind = x.kind and m.mode = 'list'
                   join public.access_reach_targets t on t.role_id = r.role_id and t.kind = x.kind
                  where r.user_id = x.user_id
                  order by 1) as ids
      from modes x
     where not x.everyone
  ),
  denied as (
    select t.user_id, t.kind,
           array_agg(coalesce(t.target_role_id, t.target_unit_id, t.target_user_id)
                     order by coalesce(t.target_role_id, t.target_unit_id, t.target_user_id)) as ids
      from public.access_reach_targets t
     where t.user_id = any (_users)
       and not exists (select 1 from admins a where a.user_id = t.user_id)
     group by t.user_id, t.kind
  )
  insert into public.access_reach_rights as cur
    (user_id, keys, see_allow, see_deny, message_allow, message_deny,
     task_allow, task_deny, meet_allow, meet_deny)
  select k.user_id, k.ids,
         (select a.ids from allowed a where a.user_id = k.user_id and a.kind = 'see'),
         (select d.ids from denied d where d.user_id = k.user_id and d.kind = 'see'),
         (select a.ids from allowed a where a.user_id = k.user_id and a.kind = 'message'),
         (select d.ids from denied d where d.user_id = k.user_id and d.kind = 'message'),
         (select a.ids from allowed a where a.user_id = k.user_id and a.kind = 'task'),
         (select d.ids from denied d where d.user_id = k.user_id and d.kind = 'task'),
         (select a.ids from allowed a where a.user_id = k.user_id and a.kind = 'meet'),
         (select d.ids from denied d where d.user_id = k.user_id and d.kind = 'meet')
    from keys k
  on conflict (user_id) do update
     set keys = excluded.keys,
         see_allow = excluded.see_allow, see_deny = excluded.see_deny,
         message_allow = excluded.message_allow, message_deny = excluded.message_deny,
         task_allow = excluded.task_allow, task_deny = excluded.task_deny,
         meet_allow = excluded.meet_allow, meet_deny = excluded.meet_deny,
         updated_at = now()
   where (cur.keys, cur.see_allow, cur.see_deny, cur.message_allow, cur.message_deny,
          cur.task_allow, cur.task_deny, cur.meet_allow, cur.meet_deny)
         is distinct from
         (excluded.keys, excluded.see_allow, excluded.see_deny, excluded.message_allow,
          excluded.message_deny, excluded.task_allow, excluded.task_deny, excluded.meet_allow,
          excluded.meet_deny);
$$;

-- ---- 3. Проверки (зовут другие функции базы) --------------------------------

-- Одно правило: allow null — без ограничений. Встраивается в запрос (без
-- security definer и set).
create or replace function public.access_reach_pass(_allow uuid[], _deny uuid[], _keys uuid[])
returns boolean
language sql immutable as $$
  select (_allow is null or _allow && _keys) and (_deny is null or not (_deny && _keys))
$$;

-- Кого из людей нельзя. Виды: see, message, task, meet и watch — наблюдатель
-- задачи и участник проекта: тот, кому можно ставить задачи или писать.
create or replace function public.access_reach_blocked(p_viewer uuid, p_kind text, p_users uuid[])
returns uuid[]
language plpgsql stable security definer set search_path = public as $$
declare
  r public.access_reach_rights;
begin
  if p_kind is null or p_kind not in ('see', 'message', 'task', 'meet', 'watch') then
    raise exception 'reach_bad_kind' using errcode = '22023';
  end if;
  select * into r from public.access_reach_rights where user_id = p_viewer;
  if not found then
    return '{}';
  end if;
  if (case p_kind
       when 'see' then r.see_allow is null and r.see_deny is null
       when 'message' then r.message_allow is null and r.message_deny is null
       when 'meet' then r.meet_allow is null and r.meet_deny is null
       else r.task_allow is null and r.task_deny is null end) then
    return '{}';
  end if;
  return array(
    select distinct u.id
      from unnest(p_users) u(id)
      left join public.access_reach_rights t on t.user_id = u.id
      cross join lateral (select coalesce(t.keys, array[u.id]) as ids) k
     where u.id is not null and u.id <> p_viewer
       and not case p_kind
         when 'see' then public.access_reach_pass(r.see_allow, r.see_deny, k.ids)
         when 'message' then public.access_reach_pass(r.message_allow, r.message_deny, k.ids)
         when 'meet' then public.access_reach_pass(r.meet_allow, r.meet_deny, k.ids)
         when 'task' then public.access_reach_pass(r.task_allow, r.task_deny, k.ids)
         else public.access_reach_pass(r.task_allow, r.task_deny, k.ids)
              or (public.access_reach_pass(r.message_allow, r.message_deny, k.ids)
                  and public.access_reach_pass(null, r.task_deny, k.ids))
       end);
end;
$$;

create or replace function public.access_reach_ok(p_viewer uuid, p_kind text, p_user uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select cardinality(public.access_reach_blocked(p_viewer, p_kind, array[p_user])) = 0
$$;

-- Нельзя хоть одного — ошибка reach_message / reach_task / reach_meet, имена
-- — в detail. Ушедшие с портала не мешают: их пропускают сами функции.
create or replace function public.access_reach_require(p_viewer uuid, p_kind text, p_users uuid[])
returns void
language plpgsql stable security definer set search_path = public as $$
declare
  v_bad uuid[] := public.access_reach_blocked(p_viewer, p_kind, p_users);
  v_names text;
  v_n integer;
begin
  if cardinality(v_bad) = 0 then
    return;
  end if;
  select string_agg(public.chat_display_name(x.u), ', ' order by x.n) filter (where x.n <= 5), count(*)
    into v_names, v_n
    from (select u, row_number() over () as n from unnest(v_bad) u
           where public.is_portal_user(u)) x;
  if v_n = 0 then
    return;
  end if;
  raise exception '%', case p_kind when 'message' then 'reach_message' when 'meet' then 'reach_meet'
                                   when 'see' then 'reach_see' else 'reach_task' end
    using errcode = '42501',
          detail = v_names || case when v_n > 5 then ' и ещё ' || (v_n - 5) else '' end;
end;
$$;

-- Люди портала, которых человек не видит (карточка — только имя и аватарка).
-- Без ограничений — сразу пусто, справочник не читается.
create or replace function public.access_reach_hidden(p_viewer uuid)
returns uuid[]
language plpgsql stable security definer set search_path = public as $$
begin
  if not exists (select 1 from public.access_reach_rights r
                  where r.user_id = p_viewer and (r.see_allow is not null or r.see_deny is not null)) then
    return '{}';
  end if;
  return public.access_reach_blocked(p_viewer, 'see', array(select public.portal_people_ids()));
end;
$$;

-- Для политик: скрытые от вызывающего (initplan — один раз на запрос).
create or replace function public.auth_hidden_people_ids()
returns uuid[]
language sql stable security definer set search_path = public as $$
  select public.access_reach_hidden(auth.uid())
$$;

-- ---- 4. Настройка: роль и личные запреты --------------------------------------

create or replace function public.access_reach_json(p_role uuid, p_user uuid)
returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_object_agg(k.kind, case when p_user is not null then coalesce(t.list, '[]'::jsonb)
           else jsonb_build_object('mode', m.mode, 'targets', coalesce(t.list, '[]'::jsonb)) end)
    from unnest(array['see', 'message', 'task', 'meet']) k(kind)
    left join public.access_reach_modes m on m.role_id = p_role and m.kind = k.kind
    left join lateral (
      select jsonb_agg(jsonb_build_object(
               'type', case when x.target_role_id is not null then 'role'
                            when x.target_unit_id is not null then 'unit' else 'user' end,
               'id', coalesce(x.target_role_id, x.target_unit_id, x.target_user_id))
               order by x.target_role_id is null, x.target_unit_id is null,
                        coalesce(x.target_role_id, x.target_unit_id, x.target_user_id)) as list
        from public.access_reach_targets x
       where x.kind = k.kind and (x.role_id = p_role or x.user_id = p_user)) t on true
$$;

-- Записать разрешения роли ({вид: {mode, targets}}) или запреты человека
-- ({вид: [targets]}); target — {type: role | unit | user, id}. true — изменилось.
create or replace function public.access_reach_write(p_role uuid, p_user uuid, p jsonb)
returns boolean
language plpgsql security definer set search_path = public as $$
declare
  v_before jsonb := public.access_reach_json(p_role, p_user);
  v_kind text;
  v_mode text;
  v_list jsonb;
begin
  if p is null or jsonb_typeof(p) <> 'object' then
    raise exception 'reach_invalid' using errcode = '22023';
  end if;
  foreach v_kind in array array['see', 'message', 'task', 'meet'] loop
    continue when not p ? v_kind;
    if p_role is not null then
      v_mode := p->v_kind->>'mode';
      v_list := p->v_kind->'targets';
      if v_mode is not null and v_mode not in ('all', 'list') then
        raise exception 'reach_invalid' using errcode = '22023';
      end if;
      delete from public.access_reach_modes where role_id = p_role and kind = v_kind;
      if v_mode is not null then
        insert into public.access_reach_modes (role_id, kind, mode) values (p_role, v_kind, v_mode);
      end if;
    else
      v_mode := 'list';
      v_list := p->v_kind;
    end if;
    if v_mode is distinct from 'list' or v_list is null or jsonb_typeof(v_list) <> 'array' then
      v_list := '[]'::jsonb;
    end if;
    if jsonb_array_length(v_list) > 1000 then
      raise exception 'reach_too_many' using errcode = '22023';
    end if;
    delete from public.access_reach_targets t
     where t.kind = v_kind and (t.role_id = p_role or t.user_id = p_user)
       and not exists (select 1 from jsonb_array_elements(v_list) e
                        where (e->>'id')::uuid = coalesce(t.target_role_id, t.target_unit_id, t.target_user_id));
    insert into public.access_reach_targets
      (role_id, user_id, kind, target_role_id, target_unit_id, target_user_id, created_by)
    select p_role, p_user, v_kind, ro.id, un.id, pu.user_id, auth.uid()
      from (select distinct e->>'type' as type, (e->>'id')::uuid as id
              from jsonb_array_elements(v_list) e) x
      left join public.access_roles ro on x.type = 'role' and ro.id = x.id and ro.personal_user_id is null
      left join public.org_units un on x.type = 'unit' and un.id = x.id
      left join public.portal_users pu on x.type = 'user' and pu.user_id = x.id
                                      and pu.user_id is distinct from p_user
     where num_nonnulls(ro.id, un.id, pu.user_id) = 1
    on conflict do nothing;
  end loop;
  return v_before is distinct from public.access_reach_json(p_role, p_user);
end;
$$;

create or replace function public.access_role_reach_get(p_role uuid)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  me public.access_user_rights := public.access_actor();
begin
  if not (me.rights && array['users.manage', 'roles.manage', 'audit.view', 'structure.manage']) then
    raise exception 'access_forbidden' using errcode = '42501';
  end if;
  return public.access_reach_json(p_role, null);
end;
$$;

create or replace function public.access_user_reach_get(p_user uuid)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  me public.access_user_rights := public.access_actor();
  r public.access_reach_rights;
  v_people uuid[];
  v_total integer;
begin
  if not (me.rights && array['users.manage', 'roles.manage', 'audit.view', 'structure.manage']) then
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
$$;

-- Кому в итоге можно (с учётом ролей и запретов) — «Показать» в карточке.
create or replace function public.access_user_reach_people(p_user uuid, p_kind text)
returns uuid[]
language plpgsql stable security definer set search_path = public as $$
declare
  me public.access_user_rights := public.access_actor();
  v_people uuid[];
  v_bad uuid[];
begin
  if not (me.rights && array['users.manage', 'roles.manage', 'audit.view', 'structure.manage']) then
    raise exception 'access_forbidden' using errcode = '42501';
  end if;
  v_people := array(select x from public.portal_people_ids() x where x <> p_user);
  v_bad := public.access_reach_blocked(p_user, p_kind, v_people);
  return array(select x from unnest(v_people) x where x <> all (v_bad));
end;
$$;

create or replace function public.access_user_reach_save(p_user uuid, p_deny jsonb)
returns void
language plpgsql security definer set search_path = public as $$
declare
  me public.access_user_rights := public.access_actor();
  v_before jsonb := public.access_reach_json(null, p_user);
begin
  if not public.access_can_manage_user(me, p_user)
     or not exists (select 1 from public.portal_users where user_id = p_user) then
    raise exception 'access_forbidden' using errcode = '42501';
  end if;
  if public.access_reach_write(null, p_user, p_deny) then
    perform public.access_reach_compile(array[p_user]);
    perform public.access_log_add('user.deny', 'Личные запреты — ' || public.access_user_name(p_user),
      p_user, null, jsonb_build_object('before', v_before, 'after', public.access_reach_json(null, p_user)));
  end if;
end;
$$;

-- ---- 5. Личная переписка -------------------------------------------------------

-- Закрыта ли человеку личная переписка: писать собеседнику нельзя. Написал
-- собеседник сам — отвечать можно; личный запрет сильнее — и отвечать нельзя
-- (решение владельца 2026-12-24).
create or replace function public.chat_direct_closed(p_chat uuid, p_uid uuid)
returns boolean
language plpgsql stable security definer set search_path = public as $$
declare
  v_peer uuid;
  v_deny uuid[];
  v_keys uuid[];
begin
  select o.user_id into v_peer from public.chat_members o
   where o.chat_id = p_chat and o.user_id <> p_uid limit 1;
  if v_peer is null or public.access_reach_ok(p_uid, 'message', v_peer) then
    return false;
  end if;
  select r.message_deny into v_deny from public.access_reach_rights r where r.user_id = p_uid;
  select r.keys into v_keys from public.access_reach_rights r where r.user_id = v_peer;
  if not public.access_reach_pass(null, v_deny, coalesce(v_keys, array[v_peer])) then
    return true;
  end if;
  return not exists (select 1 from public.chat_messages m where m.chat_id = p_chat and m.author_id = v_peer);
end;
$$;

create or replace function public.chat_direct_state(p_chat uuid)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_uid uuid := public.chat_require_portal();
  v_kind text;
  v_peer uuid;
begin
  if public.chat_role(p_chat, v_uid) is null then
    raise exception 'chat_forbidden' using errcode = '42501';
  end if;
  select kind into v_kind from public.chat_chats where id = p_chat;
  if v_kind <> 'direct' then
    return jsonb_build_object('post', true, 'call', true);
  end if;
  select o.user_id into v_peer from public.chat_members o
   where o.chat_id = p_chat and o.user_id <> v_uid limit 1;
  return jsonb_build_object(
    'post', not public.chat_direct_closed(p_chat, v_uid),
    'call', v_peer is null or public.access_reach_ok(v_uid, 'message', v_peer));
end;
$$;

-- ---- 6. Справочник людей -------------------------------------------------------

drop function if exists public.company_people();
create function public.company_people()
returns table (user_id uuid, full_name text, avatar_url text, email text, phone text, user_type text,
               position_id uuid, position_name text, units jsonb, clubs jsonb, cities text[],
               last_seen_at timestamptz, visible boolean, can_message boolean, can_task boolean,
               can_watch boolean, can_meet boolean)
language plpgsql stable security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  me public.access_reach_rights;
begin
  if not public.is_portal_user(v_uid) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select * into me from public.access_reach_rights r where r.user_id = v_uid;
  return query
  with people as materialized (
    select x.id, x.id = v_uid as own, coalesce(t.keys, array[x.id]) as ids
      from (select distinct y.id from public.portal_people_ids() y(id)) x
      left join public.access_reach_rights t on t.user_id = x.id
  ),
  reach as materialized (
    select pp.id,
           pp.own or public.access_reach_pass(me.see_allow, me.see_deny, pp.ids) as see,
           pp.own or public.access_reach_pass(me.message_allow, me.message_deny, pp.ids) as msg,
           pp.own or public.access_reach_pass(me.task_allow, me.task_deny, pp.ids) as task,
           pp.own or public.access_reach_pass(null, me.task_deny, pp.ids) as task_free,
           pp.own or public.access_reach_pass(me.meet_allow, me.meet_deny, pp.ids) as meet
      from people pp
  ),
  clubs as (
    select c.user_id,
           jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'role', c.role, 'city', c.city)
                     order by c.name) as clubs,
           array_remove(array_agg(distinct c.city), null) as cities
      from (
        select distinct on (ur.user_id, s.id) ur.user_id, s.id, s.name, s.city, ur.role::text as role
          from public.user_roles ur
          join public.studios s on s.id = ur.studio_id
         where ur.role in ('owner', 'admin', 'trainer')
         order by ur.user_id, s.id,
                  case ur.role when 'owner' then 0 when 'admin' then 1 else 2 end
      ) c
     group by c.user_id
  ),
  owned as (
    select so.user_id, array_remove(array_agg(distinct s.city), null) as cities
      from public.studio_owners so join public.studios s on s.id = so.studio_id
     group by so.user_id
  ),
  units as (
    select m.user_id,
           jsonb_agg(jsonb_build_object('id', ou.id, 'name', ou.name, 'role', m.member_role)
                     order by m.member_role = 'member', ou.name) as units
      from public.org_unit_members m join public.org_units ou on ou.id = m.unit_id
     group by m.user_id
  )
  select u.id,
         -- Имени нет — почта, но не у того, кого человек не видит.
         coalesce(nullif(btrim(p.full_name), ''), case when pp.see then u.email::text else 'Сотрудник' end),
         p.avatar_url,
         case when not pp.see or u.email::text like '%@no-email.invalid' then null
              else coalesce(nullif(btrim(p.email), ''), u.email::text) end,
         case when pp.see then nullif(btrim(p.phone), '') end,
         case when pp.see then pu.user_type end,
         case when pp.see then pu.position_id end,
         case when pp.see then pos.name end,
         coalesce(un.units, '[]'::jsonb),
         coalesce(cl.clubs, '[]'::jsonb),
         case when pp.see then
           (select array(select distinct c from unnest(coalesce(cl.cities, '{}') || coalesce(ow.cities, '{}')) c
                          where c is not null and btrim(c) <> '' order by c))
           else '{}'::text[] end,
         case when pp.see then pr.last_seen_at end,
         pp.see, pp.msg, pp.task, pp.task or (pp.msg and pp.task_free), pp.meet
    from reach pp
    join auth.users u on u.id = pp.id
    left join public.profiles p on p.id = u.id
    left join public.portal_users pu on pu.user_id = u.id
    left join public.org_positions pos on pos.id = pu.position_id
    left join clubs cl on cl.user_id = u.id and pp.see
    left join owned ow on ow.user_id = u.id and pp.see
    left join units un on un.user_id = u.id and pp.see
    left join public.portal_presence pr on pr.user_id = u.id
   order by 2;
end;
$$;
revoke all on function public.company_people() from public, anon;
grant execute on function public.company_people() to authenticated;
comment on function public.company_people() is
  'Справочник людей портала. visible — видит ли вызывающий человека (нет — только имя и аватарка), can_* — можно ли писать, ставить задачи, добавить наблюдателем, звать на встречу.';

-- ---- 7. Действующие функции с новыми проверками --------------------------------
-- Ниже — прежние определения (db/schema/functions.sql) с одной правкой в каждом.

-- Пересчёт прав человека — вместе с «кому можно».
create or replace function public.access_compile(_user_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_pu public.portal_users;
  v_active boolean;
  v_rights text[];
  v_admin boolean;
  v_studios jsonb;
  v_rails text[];
  v_kb jsonb;
  v_acad_create boolean;
  v_acad_review boolean;
  v_manage_all boolean;
  v_manage uuid[];
  v_portal boolean;
  v_effective jsonb;
  v_old jsonb;
  v_all_network text[];
begin
  perform public.access_reach_compile(array[_user_id]);
  select * into v_pu from public.portal_users where user_id = _user_id;

  if not found then
    -- Убран из портала: снимаем всё, что выдавала модель.
    select effective into v_old from public.access_user_rights where user_id = _user_id;
    if not found then
      return;
    end if;
    delete from public.user_roles
     where user_id = _user_id and role::text in ('owner', 'admin', 'trainer');
    delete from public.admin_permissions where user_id = _user_id;
    delete from public.admin_studio_permissions where user_id = _user_id;
    delete from public.kb_grants
     where subject_type = 'user' and subject_id = _user_id and node_id is null;
    delete from public.acad_staff where user_id = _user_id;
    delete from public.access_user_rights where user_id = _user_id;
    insert into public.access_log (actor_id, action, target_user, summary, details)
    values (auth.uid(), 'effective', _user_id, 'Все права сняты',
            jsonb_build_object('before', v_old, 'after', null));
    return;
  end if;

  v_active := v_pu.status = 'active'
              and (v_pu.access_until is null or v_pu.access_until >= public.access_today());

  select coalesce(array_agg(key order by sort_order), '{}') into v_all_network
    from public.access_permissions
   where scope = 'network' and key not in ('kb.base', 'scripts');

  if to_regclass('pg_temp.access_compile_perms') is null then
    create temp table access_compile_perms (
      scope_type text, scope_ids uuid[], perm_key text, target_id uuid, level text, scope text
    ) on commit drop;
  else
    truncate access_compile_perms;
  end if;
  insert into access_compile_perms
  select a.scope_type, a.scope_ids, rp.perm_key, rp.target_id, rp.level, c.scope
    from public.access_applicable(_user_id) a
    join public.access_role_permissions rp on rp.role_id = a.role_id
    join public.access_permissions c on c.key = rp.perm_key
   where v_active;

  v_portal := v_active and exists (select 1 from public.access_applicable(_user_id));

  -- Сетевые права.
  select coalesce(array_agg(distinct perm_key), '{}') into v_rights
    from access_compile_perms
   where (scope = 'network' and perm_key not in ('kb.base', 'scripts'))
      or perm_key = 'users.manage';
  v_admin := 'portal.admin' = any (v_rights);
  if v_admin then
    v_rights := array(select distinct unnest(v_all_network || array['users.manage']));
  end if;

  -- Клубы: уровень доступа и разделы.
  with ps as (
    select s.sid, p.perm_key, p.level
      from access_compile_perms p
      cross join lateral unnest(public.access_scope_studios(p.scope_type, p.scope_ids)) s(sid)
     where p.scope = 'studio'
  ),
  tiers as (
    select sid, (array['trainer', 'admin', 'owner'])[max(public.access_tier_rank(level))] as tier
      from ps where perm_key = 'studio.tier' group by sid
  )
  select coalesce(jsonb_object_agg(t.sid::text, jsonb_build_object(
           'tier', t.tier,
           'sections', case
             when t.tier = 'owner'
               or exists (select 1 from ps x where x.sid = t.sid and x.perm_key = 'club.all')
               then null
             else coalesce((select jsonb_agg(distinct substr(x.perm_key, 6))
                              from ps x where x.sid = t.sid and x.perm_key like 'club.%'), '[]'::jsonb)
           end)), '{}'::jsonb)
    into v_studios
    from tiers t;

  -- users.manage: где управляет пользователями.
  v_manage_all := v_admin or exists (
    select 1 from access_compile_perms where perm_key = 'users.manage' and scope_type = 'all');
  select coalesce(array_agg(distinct s.sid), '{}') into v_manage
    from access_compile_perms p
    cross join lateral unnest(public.access_scope_studios(p.scope_type, p.scope_ids)) s(sid)
   where p.perm_key = 'users.manage';
  if v_admin then
    v_manage := public.access_scope_studios('all', '{}');
  end if;

  -- Базы знаний (null — все базы, в том числе будущие: новая база пересчитает).
  select coalesce(jsonb_object_agg(k.base_id::text, k.lvl), '{}'::jsonb) into v_kb
    from (
      select b.id as base_id, case when bool_or(p.level = 'edit') then 'edit' else 'view' end as lvl
        from access_compile_perms p
        join public.kb_bases b on p.target_id is null or p.target_id = b.id
       where p.perm_key = 'kb.base'
       group by b.id
    ) k;

  -- Разделы рейки (null — все).
  if v_admin then
    v_rails := null;
  else
    v_rails := array_remove(array[
      case when exists (
        select 1 from jsonb_each(v_studios) e
         where case when e.value->'sections' = 'null'::jsonb then true
                    else jsonb_array_length(e.value->'sections') > 0 end
      ) then 'club' end,
      case when 'staff.directory' = any (v_rights) then 'staff' end,
      case when 'app.content' = any (v_rights) then 'app' end,
      case when exists (select 1 from access_compile_perms where perm_key = 'scripts') then 'scripts' end,
      case when exists (select 1 from access_compile_perms where perm_key = 'scripts' and level = 'edit')
           then 'scripts-edit' end
    ], null);
    if v_rails @> array['club', 'staff', 'app', 'scripts', 'scripts-edit'] then
      v_rails := null;
    end if;
  end if;

  -- Администратору Академии строки acad_staff не нужны (у него всё).
  v_acad_create := 'academy.create' = any (v_rights) and not ('academy.admin' = any (v_rights));
  v_acad_review := 'academy.review' = any (v_rights) and not ('academy.admin' = any (v_rights));

  v_effective := jsonb_build_object(
    'active', v_active,
    'portal', v_portal,
    'rights', to_jsonb(v_rights),
    'rails', to_jsonb(v_rails),
    'studios', v_studios,
    'kb', v_kb,
    'academy', jsonb_build_object('create', v_acad_create, 'review', v_acad_review),
    'manage', jsonb_build_object('all', v_manage_all, 'studios', to_jsonb(v_manage))
  );

  -- Запись в таблицы, на которых стоят RLS и интерфейс — только разница.
  delete from public.user_roles ur
   where ur.user_id = _user_id
     and ur.role::text in ('owner', 'admin', 'trainer')
     and not exists (select 1 from jsonb_each(v_studios) e
                      where e.key::uuid = ur.studio_id and e.value->>'tier' = ur.role::text);
  insert into public.user_roles (user_id, studio_id, role)
  select _user_id, e.key::uuid, (e.value->>'tier')::public.app_role
    from jsonb_each(v_studios) e
   where not exists (select 1 from public.user_roles ur
                      where ur.user_id = _user_id and ur.studio_id = e.key::uuid
                        and ur.role::text = e.value->>'tier')
  on conflict do nothing;

  if v_rails is null then
    delete from public.admin_permissions where user_id = _user_id;
  else
    insert into public.admin_permissions (user_id, sections, updated_at)
    values (_user_id, v_rails, now())
    on conflict (user_id) do update set sections = excluded.sections, updated_at = now()
     where public.admin_permissions.sections is distinct from excluded.sections;
  end if;

  delete from public.admin_studio_permissions sp
   where sp.user_id = _user_id
     and not exists (select 1 from jsonb_each(v_studios) e
                      where e.key::uuid = sp.studio_id and e.value->'sections' <> 'null'::jsonb);
  insert into public.admin_studio_permissions (user_id, studio_id, sections, updated_at)
  select _user_id, e.key::uuid,
         array(select jsonb_array_elements_text(e.value->'sections') order by 1), now()
    from jsonb_each(v_studios) e
   where e.value->'sections' <> 'null'::jsonb
  on conflict (user_id, studio_id) do update set sections = excluded.sections, updated_at = now()
   where public.admin_studio_permissions.sections is distinct from excluded.sections;

  delete from public.kb_grants g
   where g.subject_type = 'user' and g.subject_id = _user_id and g.node_id is null
     and g.level is distinct from (v_kb->>(g.base_id::text));
  insert into public.kb_grants (base_id, subject_type, subject_id, level)
  select e.key::uuid, 'user', _user_id, e.value #>> '{}'
    from jsonb_each(v_kb) e
   where not exists (select 1 from public.kb_grants g
                      where g.subject_type = 'user' and g.subject_id = _user_id
                        and g.node_id is null and g.base_id = e.key::uuid);

  if v_acad_create or v_acad_review then
    insert into public.acad_staff (user_id, can_create, can_review, updated_at)
    values (_user_id, v_acad_create, v_acad_review, now())
    on conflict (user_id) do update
      set can_create = excluded.can_create, can_review = excluded.can_review, updated_at = now()
     where (public.acad_staff.can_create, public.acad_staff.can_review)
           is distinct from (excluded.can_create, excluded.can_review);
  else
    delete from public.acad_staff where user_id = _user_id;
  end if;

  select effective into v_old from public.access_user_rights where user_id = _user_id;
  insert into public.access_user_rights
    (user_id, portal, rights, manage_all, manage_studio_ids, effective, updated_at)
  values (_user_id, v_portal, v_rights, v_manage_all, v_manage, v_effective, now())
  on conflict (user_id) do update
    set portal = excluded.portal, rights = excluded.rights, manage_all = excluded.manage_all,
        manage_studio_ids = excluded.manage_studio_ids, effective = excluded.effective,
        updated_at = now()
   where public.access_user_rights.effective is distinct from excluded.effective;

  if v_old is distinct from v_effective then
    insert into public.access_log (actor_id, action, target_user, summary, details)
    values (auth.uid(), 'effective', _user_id, 'Права пересчитаны',
            jsonb_build_object('before', v_old, 'after', v_effective));
  end if;
end;
$function$;

-- `p.reach` — «кому можно» роли, той же транзакцией.
create or replace function public.access_role_save(p jsonb)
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

  perform public.access_log_add(
    case when v_id is null then 'role.create' else 'role.update' end,
    format(case when v_id is null then 'Создана роль «%s»' else 'Изменена роль «%s»' end, v_role.name),
    null, v_role.id,
    jsonb_build_object('before', v_old, 'after', (
      select coalesce(jsonb_agg(jsonb_build_object('perm_key', perm_key, 'target_id', target_id, 'level', level)
                                order by perm_key, target_id), '[]')
        from public.access_role_permissions where role_id = v_role.id)));
  -- «Кому можно»: роль суперадминистратора ограничений не знает.
  if p ? 'reach' and not v_role.locked then
    v_reach := public.access_reach_json(v_role.id, null);
    if public.access_reach_write(v_role.id, null, p->'reach') then
      perform public.access_reach_compile(public.access_role_user_ids(v_role.id));
      perform public.access_log_add('role.reach', format('Роль «%s»: кому можно', v_role.name), null, v_role.id,
        jsonb_build_object('before', v_reach, 'after', public.access_reach_json(v_role.id, null)));
    end if;
  end if;
  perform public.access_guard(v_before);
  return v_role.id;
end;
$function$;

-- Новая личная переписка — только с тем, кому можно писать; прежнюю открыть можно.
create or replace function public.chat_open_direct(p_user uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := public.chat_require_portal();
  v_key text;
  v_id uuid;
begin
  if p_user = v_uid then
    return public.chat_open_self();
  end if;
  if p_user is null or not public.is_portal_user(p_user) then
    raise exception 'chat_user_unknown' using errcode = '22023';
  end if;
  v_key := least(v_uid::text, p_user::text) || ':' || greatest(v_uid::text, p_user::text);
  select id into v_id from public.chat_chats where direct_key = v_key;
  if v_id is null then
    perform public.access_reach_require(v_uid, 'message', array[p_user]);
    insert into public.chat_chats (kind, direct_key, created_by)
    values ('direct', v_key, v_uid)
    on conflict (direct_key) do nothing
    returning id into v_id;
    if v_id is null then
      select id into v_id from public.chat_chats where direct_key = v_key;
    else
      insert into public.chat_members (chat_id, user_id, role)
      values (v_id, v_uid, 'member'), (v_id, p_user, 'member');
    end if;
  end if;
  return v_id;
end;
$function$;

create or replace function public.chat_create_group(p_title text, p_members uuid[], p_description text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := public.chat_require_portal();
  v_title text := btrim(coalesce(p_title, ''));
  v_id uuid;
  v_added uuid[];
begin
  if char_length(v_title) not between 1 and 100 then
    raise exception 'chat_title_invalid' using errcode = '22023';
  end if;
  perform public.access_reach_require(v_uid, 'message', p_members);
  insert into public.chat_chats (kind, title, description, created_by, settings)
  values ('group', v_title, nullif(btrim(coalesce(p_description, '')), ''), v_uid,
          '{"pin": "admins", "post": "all", "add": "admins"}'::jsonb)
  returning id into v_id;
  insert into public.chat_members (chat_id, user_id, role) values (v_id, v_uid, 'owner');
  insert into public.chat_members (chat_id, user_id, role)
  select v_id, u, 'member'
    from (select distinct unnest(coalesce(p_members, '{}'::uuid[])) u) x
   where u <> v_uid and public.is_portal_user(u)
   limit 1000;
  select coalesce(array_agg(user_id), '{}') into v_added
    from public.chat_members where chat_id = v_id and user_id <> v_uid;
  perform public.chat_system_message(v_id, v_uid,
    jsonb_build_object('type', 'created', 'title', v_title, 'users', to_jsonb(v_added)));
  perform public.chat_broadcast(v_id, jsonb_build_object('type', 'chat'));
  return v_id;
end;
$function$;

create or replace function public.chat_create_ex(p jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := public.chat_require_portal();
  v_title text := btrim(coalesce(p->>'title', ''));
  v_channel boolean := coalesce((p->>'channel')::boolean, false);
  v_sources jsonb;
  v_id uuid;
begin
  if char_length(v_title) not between 1 and 100 then
    raise exception 'chat_title_invalid' using errcode = '22023';
  end if;
  if v_channel and not public.chat_can_announce(v_uid) then
    raise exception 'chat_sources_forbidden' using errcode = '42501';
  end if;
  if jsonb_typeof(p->'members') = 'array' then
    perform public.access_reach_require(v_uid, 'message',
      array(select x::uuid from jsonb_array_elements_text(p->'members') x));
  end if;
  v_sources := public.chat_sources_parse(v_uid, p->'sources');
  insert into public.chat_chats (kind, title, description, created_by, settings)
  values ('group', v_title, left(nullif(btrim(coalesce(p->>'description', '')), ''), 1000), v_uid,
          case when v_channel
               then '{"pin": "admins", "post": "admins", "add": "admins", "channel": true}'::jsonb
               else '{"pin": "admins", "post": "all", "add": "admins"}'::jsonb end)
  returning id into v_id;
  insert into public.chat_members (chat_id, user_id, role) values (v_id, v_uid, 'owner');
  insert into public.chat_members (chat_id, user_id, role)
  select v_id, u, 'member'
    from (select distinct x::uuid as u
            from jsonb_array_elements_text(case when jsonb_typeof(p->'members') = 'array'
                                                then p->'members' else '[]' end) x) z
   where u <> v_uid and public.is_portal_user(u)
   limit 1000;
  perform public.chat_system_message(v_id, v_uid,
    jsonb_build_object('type', case when v_channel then 'channel_created' else 'created' end,
                       'title', v_title));
  perform public.chat_sources_write(v_id, v_uid, v_sources);
  perform public.chat_broadcast(v_id, jsonb_build_object('type', 'chat'));
  return v_id;
end;
$function$;

create or replace function public.chat_members_add(p_chat uuid, p_users uuid[])
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := public.chat_require_portal();
  v_role text := public.chat_role(p_chat, v_uid);
  c public.chat_chats;
  v_added uuid[];
begin
  select * into c from public.chat_chats where id = p_chat for update;
  if v_role is null then
    raise exception 'chat_forbidden' using errcode = '42501';
  end if;
  if c.kind <> 'group' or (v_role = 'member' and coalesce(c.settings->>'add', 'admins') <> 'all') then
    raise exception 'chat_admin_only' using errcode = '42501';
  end if;
  perform public.access_reach_require(v_uid, 'message',
    array(select u from unnest(p_users) u
           where not exists (select 1 from public.chat_members m where m.chat_id = p_chat and m.user_id = u)));
  with ins as (
    insert into public.chat_members (chat_id, user_id, role, joined_seq, last_read_seq)
    select p_chat, u, 'member', c.last_seq, c.last_seq
      from (select distinct unnest(coalesce(p_users, '{}'::uuid[])) u) x
     where public.is_portal_user(u)
    on conflict do nothing
    returning user_id
  )
  select coalesce(array_agg(user_id), '{}') into v_added from ins;
  if cardinality(v_added) > 0 then
    perform public.chat_system_message(p_chat, v_uid,
      jsonb_build_object('type', 'added', 'users', to_jsonb(v_added)));
    perform public.chat_broadcast(p_chat, jsonb_build_object('type', 'members'));
  end if;
  return cardinality(v_added);
end;
$function$;

create or replace function public.chat_can_post(p_chat uuid, p_uid uuid)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_role text := public.chat_role(p_chat, p_uid);
  c public.chat_chats;
begin
  if v_role is null then
    raise exception 'chat_forbidden' using errcode = '42501';
  end if;
  select * into c from public.chat_chats where id = p_chat;
  if c.kind = 'direct' and public.chat_direct_closed(p_chat, p_uid) then
    raise exception 'chat_peer_closed' using errcode = '42501';
  end if;
  if c.kind = 'group' and coalesce(c.settings->>'post', 'all') = 'admins' and v_role = 'member' then
    raise exception 'chat_post_admins_only' using errcode = '42501';
  end if;
end;
$function$;

-- Любое сообщение (и пересланное, опрос, отложенное, ответ из мессенджера).
create or replace function public.chat_messages_topic_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  t public.chat_chats;
  g public.chat_chats;
begin
  if new.kind <> 'text' then
    return new;
  end if;
  select * into t from public.chat_chats where id = new.chat_id;
  if t.kind = 'direct' and public.chat_direct_closed(new.chat_id, new.author_id) then
    raise exception 'chat_peer_closed' using errcode = '42501';
  end if;
  if t.kind is distinct from 'topic' then
    return new;
  end if;
  if public.chat_role(new.chat_id, new.author_id) in ('owner', 'admin') then
    return new;
  end if;
  select * into g from public.chat_chats where id = t.parent_id;
  if coalesce((t.settings->>'closed')::boolean, false) then
    raise exception 'chat_topic_closed' using errcode = '42501';
  end if;
  if coalesce(g.settings->>'post', 'all') = 'admins' then
    raise exception 'chat_post_admins_only' using errcode = '42501';
  end if;
  return new;
end;
$function$;

create or replace function public.chat_call_start(p_chat uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := public.chat_require_portal();
  ch public.chat_chats;
  c public.chat_calls;
  v_needs boolean := false;
begin
  if public.chat_role(p_chat, v_uid) is null then
    raise exception 'chat_forbidden' using errcode = '42501';
  end if;
  -- Одновременное нажатие у двоих — по очереди.
  select * into ch from public.chat_chats where id = p_chat for update;
  if ch.kind = 'self' then
    raise exception 'chat_call_self' using errcode = '22023';
  end if;
  if ch.kind = 'direct' and (select count(*) from public.chat_members where chat_id = p_chat) < 2 then
    raise exception 'chat_call_no_peer' using errcode = '22023';
  end if;

  select * into c from public.chat_calls where chat_id = p_chat and ended_at is null;
  if found and public.chat_call_settle(c.id) then
    c := null;
  end if;

  if c.id is null then
    -- Начать звонок — тому, кому можно писать; принять и вернуться — всегда.
    if ch.kind = 'direct' then
      perform public.access_reach_require(v_uid, 'message',
        array(select m.user_id from public.chat_members m where m.chat_id = p_chat));
    end if;
    insert into public.chat_calls (chat_id, started_by) values (p_chat, v_uid) returning * into c;
    insert into public.chat_call_members (call_id, user_id, state, joined_at, seen_at)
    values (c.id, v_uid, 'joined', now(), now());
    insert into public.chat_call_members (call_id, user_id, state)
    select c.id, m.user_id, 'ringing'
      from public.chat_members m
     where m.chat_id = p_chat and m.user_id <> v_uid and public.is_portal_user(m.user_id);
    perform public.chat_call_message(c.id);
    v_needs := true;
  else
    -- Уже идёт: присоединяемся (как «Принять»).
    insert into public.chat_call_members (call_id, user_id, state, joined_at, seen_at)
    values (c.id, v_uid, 'joined', now(), now())
    on conflict (call_id, user_id) do update
       set state = 'joined', joined_at = coalesce(chat_call_members.joined_at, now()),
           seen_at = now(), left_at = null, updated_at = now();
    if c.room_link is not null and v_uid is distinct from c.started_by then
      update public.chat_calls set answered_at = coalesce(answered_at, now()) where id = c.id;
    end if;
    perform public.chat_call_notify(c.id);
  end if;

  return jsonb_build_object(
    'call', public.chat_call_json(c.id, v_uid),
    'needs_room', v_needs,
    'link', (select room_link from public.chat_calls where id = c.id));
end;
$function$;

create or replace function public.task_create_as(p_uid uuid, p jsonb)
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
begin
  if v_uid is null or not public.is_portal_user(v_uid) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if v_project is not null then
    if public.task_project_role(v_project, v_uid) is null
       and not public.access_has_right(v_uid, 'tasks.admin') then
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
  perform public.access_reach_require(v_uid, 'task', v_assignees || v_co || array(
    select nullif(i->>'assignee_id', '')::uuid
      from jsonb_array_elements(case when jsonb_typeof(v_lists) = 'array' then v_lists else '[]' end) l
      cross join lateral jsonb_array_elements(
        case when jsonb_typeof(l->'items') = 'array' then l->'items' else '[]' end) i));
  perform public.access_reach_require(v_uid, 'watch', v_watch);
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
    if v_separate then
      perform public.task_put_members(v_task, v_uid, a, v_co, v_watch);
    else
      perform public.task_put_members(v_task, v_uid, a, v_assignees[2:] || v_co, v_watch);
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
              case m.role when 'assignee' then 'Вам поставили задачу' else 'Вы соисполнитель задачи' end,
              v_uid, 'mine')
       from public.task_members m
      where m.task_id = v_task and m.role in ('assignee', 'coassignee');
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

create or replace function public.task_set_members(p_task uuid, p_assignee uuid, p_coassignees uuid[], p_watchers uuid[])
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  r record;
  v_before jsonb;
  v_after jsonb;
  v_added jsonb;
  v_removed jsonb;
  x record;
begin
  select * into r from public.task_require(p_task, 'boss');
  select coalesce(jsonb_agg(jsonb_build_object('user_id', user_id, 'role', role)), '[]') into v_before
    from public.task_members where task_id = p_task and role <> 'creator';
  -- Проверяются только новые: кто уже в задаче, остаётся.
  perform public.access_reach_require(r.uid, 'task', array(
    select u from unnest(array[p_assignee] || coalesce(p_coassignees, '{}')) u
     where not exists (select 1 from public.task_members m
                        where m.task_id = p_task and m.user_id = u and m.role in ('assignee', 'coassignee'))));
  perform public.access_reach_require(r.uid, 'watch', array(
    select u from unnest(p_watchers) u
     where not exists (select 1 from public.task_members m where m.task_id = p_task and m.user_id = u)));
  delete from public.task_members where task_id = p_task and role <> 'creator';
  perform public.task_put_members(p_task, r.uid, p_assignee, p_coassignees, p_watchers);
  select coalesce(jsonb_agg(jsonb_build_object('user_id', user_id, 'role', role)), '[]') into v_after
    from public.task_members where task_id = p_task and role <> 'creator';
  select coalesce(jsonb_agg(e), '[]') into v_added
    from jsonb_array_elements(v_after) e where not v_before @> jsonb_build_array(e);
  select coalesce(jsonb_agg(e), '[]') into v_removed
    from jsonb_array_elements(v_before) e where not v_after @> jsonb_build_array(e);
  if v_added = '[]'::jsonb and v_removed = '[]'::jsonb then
    return;
  end if;
  perform public.task_event(p_task, r.uid, 'members',
    jsonb_build_object('added', v_added, 'removed', v_removed));
  for x in select (e->>'user_id')::uuid as u, e->>'role' as role from jsonb_array_elements(v_added) e loop
    if x.role in ('assignee', 'coassignee') then
      perform public.task_notify(p_task, x.u, 'task.assigned',
        case x.role when 'assignee' then 'Вам поставили задачу' else 'Вы соисполнитель задачи' end,
        r.uid, 'mine');
    end if;
  end loop;
  perform public.task_touch(p_task, r.uid);
  perform public.task_broadcast(p_task,
    array(select (e->>'user_id')::uuid from jsonb_array_elements(v_removed) e));
end;
$function$;

create or replace function public.task_delegate(p_task uuid, p_user uuid, p_reason text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  r record;
  v_old uuid;
begin
  select * into r from public.task_require(p_task, 'view');
  if not r.roles && array['creator', 'manager', 'assignee'] then
    raise exception 'task_forbidden' using errcode = '42501';
  end if;
  if p_user is null or not public.is_portal_user(p_user) then
    raise exception 'task_bad_assignee' using errcode = '22023';
  end if;
  select user_id into v_old from public.task_members where task_id = p_task and role = 'assignee';
  if v_old = p_user then
    return;
  end if;
  if not exists (select 1 from public.task_members
                  where task_id = p_task and user_id = p_user and role = 'coassignee') then
    perform public.access_reach_require(r.uid, 'task', array[p_user]);
  end if;
  delete from public.task_members where task_id = p_task and role = 'assignee';
  delete from public.task_members where task_id = p_task and user_id = p_user and role <> 'creator';
  insert into public.task_members (task_id, user_id, role, added_by) values (p_task, p_user, 'assignee', r.uid);
  if v_old is not null and not exists (select 1 from public.task_members
                                         where task_id = p_task and user_id = v_old) then
    insert into public.task_members (task_id, user_id, role, added_by) values (p_task, v_old, 'watcher', r.uid);
  end if;
  perform public.task_event(p_task, r.uid, 'delegated', jsonb_build_object('from', v_old, 'to', p_user), p_reason);
  perform public.task_notify(p_task, p_user, 'task.assigned', 'Вам передали задачу', r.uid, 'mine');
  perform public.task_touch(p_task, r.uid);
end;
$function$;

create or replace function public.task_check_item_save(p_checklist uuid, p_id uuid, p_text text, p_assignee uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  r record;
  v_task uuid;
  v_id uuid := p_id;
  v_text text := btrim(coalesce(p_text, ''));
  v_prev uuid;
begin
  select task_id into v_task from public.task_checklists where id = p_checklist;
  if v_task is null then
    raise exception 'task_not_found' using errcode = '42501';
  end if;
  select * into r from public.task_require(v_task, 'worker');
  if char_length(v_text) not between 1 and 1000 then
    raise exception 'task_item_invalid' using errcode = '22023';
  end if;
  if p_assignee is not null and not public.is_portal_user(p_assignee) then
    raise exception 'task_bad_assignee' using errcode = '22023';
  end if;
  if p_assignee is not null
     and not exists (select 1 from public.task_members
                      where task_id = v_task and user_id = p_assignee and role in ('assignee', 'coassignee'))
     and p_assignee is distinct from (select assignee_id from public.task_checklist_items where id = v_id) then
    perform public.access_reach_require(r.uid, 'task', array[p_assignee]);
  end if;
  if v_id is null then
    if (select count(*) from public.task_checklist_items where checklist_id = p_checklist) >= 200 then
      raise exception 'task_too_many_items' using errcode = '22023';
    end if;
    insert into public.task_checklist_items (checklist_id, task_id, text, sort_order, assignee_id)
    values (p_checklist, v_task, v_text,
            coalesce((select max(sort_order) + 1 from public.task_checklist_items
                       where checklist_id = p_checklist), 1), p_assignee)
    returning id into v_id;
  else
    select assignee_id into v_prev from public.task_checklist_items where id = v_id and checklist_id = p_checklist;
    update public.task_checklist_items set text = v_text, assignee_id = p_assignee
     where id = v_id and checklist_id = p_checklist;
  end if;
  if p_assignee is not null and p_assignee is distinct from v_prev then
    if not exists (select 1 from public.task_members
                    where task_id = v_task and user_id = p_assignee and role <> 'creator') then
      delete from public.task_members where task_id = v_task and user_id = p_assignee and role = 'watcher';
      insert into public.task_members (task_id, user_id, role, added_by)
      values (v_task, p_assignee, 'coassignee', r.uid) on conflict do nothing;
      perform public.task_event(v_task, r.uid, 'members',
        jsonb_build_object('added', jsonb_build_array(jsonb_build_object('user_id', p_assignee, 'role', 'coassignee')),
                           'removed', '[]'::jsonb));
    end if;
    perform public.task_notify(v_task, p_assignee, 'task.assigned', 'Вам пункт чек-листа: ' || left(v_text, 100),
                               r.uid, 'mine');
  end if;
  perform public.task_broadcast(v_task);
  return v_id;
end;
$function$;

create or replace function public.task_comment_notify_mentions(c task_comments, p_actor uuid, p_worker boolean, p_users uuid[])
 RETURNS uuid[]
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  t public.tasks;
  v_u uuid;
  v_added jsonb := '[]'::jsonb;
  v_sent uuid[] := '{}';
  v_author text := coalesce(nullif(btrim(public.chat_display_name(p_actor)), ''), 'Сотрудник');
begin
  select * into t from public.tasks where id = c.task_id;
  for v_u in select distinct u from unnest(p_users) u where u is distinct from p_actor loop
    continue when not public.is_portal_user(v_u);
    if cardinality(public.task_roles(c.task_id, v_u)) = 0 then
      continue when not p_worker or not public.access_reach_ok(p_actor, 'watch', v_u);
      insert into public.task_members (task_id, user_id, role) values (c.task_id, v_u, 'watcher')
      on conflict do nothing;
      v_added := v_added || jsonb_build_array(jsonb_build_object('user_id', v_u, 'role', 'watcher'));
    end if;
    continue when exists (select 1 from public.task_user_state s
                           where s.task_id = c.task_id and s.user_id = v_u and s.notify = 'none');
    -- Своя строка ленты: следующий комментарий её не перепишет.
    perform public.notif_send(v_u, 'task.comment', v_author || ' · ' || t.title,
      'Вас упомянули: ' || public.task_comment_preview(c.body),
      '/tasks/' || t.number || '?comment=' || c.id, p_actor, 'taskmention:' || c.id);
    v_sent := v_sent || v_u;
  end loop;
  if v_added <> '[]'::jsonb then
    perform public.task_event(c.task_id, p_actor, 'members',
      jsonb_build_object('added', v_added, 'removed', '[]'::jsonb));
    perform public.task_broadcast(c.task_id);
  end if;
  return v_sent;
end;
$function$;

create or replace function public.task_transfer_all(p_from uuid, p_to uuid, p_roles text[] DEFAULT ARRAY['assignee'::text])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := public.chat_require_portal();
  v_roles text[] := coalesce(p_roles, array['assignee']);
  v_reason constant text := 'Передача задач сотрудника';
  v_task uuid;
  v_touched uuid[] := '{}';
  v_work uuid[] := '{}';
  v_assignee integer := 0;
  v_creator integer := 0;
  v_co integer := 0;
  v_added jsonb;
  v_name text;
begin
  if not public.task_transfer_allowed(v_uid, p_from) then
    raise exception 'task_transfer_forbidden' using errcode = '42501';
  end if;
  if p_to is null or p_to = p_from or not public.is_portal_user(p_to) then
    raise exception 'task_bad_assignee' using errcode = '22023';
  end if;
  if cardinality(v_roles) = 0 or not v_roles <@ array['assignee', 'creator', 'coassignee'] then
    raise exception 'task_transfer_invalid' using errcode = '22023';
  end if;

  perform public.access_reach_require(v_uid, 'task', array[p_to]);

  if 'assignee' = any (v_roles) then
    for v_task in
      select t.id from public.task_members m join public.tasks t on t.id = m.task_id
       where m.user_id = p_from and m.role = 'assignee' and t.status not in ('done', 'cancelled')
       order by t.number for update of t
    loop
      delete from public.task_members where task_id = v_task and user_id = p_from and role = 'assignee';
      delete from public.task_members where task_id = v_task and user_id = p_to and role <> 'creator';
      insert into public.task_members (task_id, user_id, role, added_by)
      values (v_task, p_to, 'assignee', v_uid);
      perform public.task_event(v_task, v_uid, 'delegated',
        jsonb_build_object('from', p_from, 'to', p_to), v_reason);
      v_assignee := v_assignee + 1;
      v_touched := v_touched || v_task;
      v_work := v_work || v_task;
    end loop;
  end if;

  if 'coassignee' = any (v_roles) then
    for v_task in
      select t.id from public.task_members m join public.tasks t on t.id = m.task_id
       where m.user_id = p_from and m.role = 'coassignee' and t.status not in ('done', 'cancelled')
       order by t.number for update of t
    loop
      delete from public.task_members where task_id = v_task and user_id = p_from and role = 'coassignee';
      v_added := '[]'::jsonb;
      if not exists (select 1 from public.task_members
                      where task_id = v_task and user_id = p_to and role <> 'creator') then
        insert into public.task_members (task_id, user_id, role, added_by)
        values (v_task, p_to, 'coassignee', v_uid);
        v_added := jsonb_build_array(jsonb_build_object('user_id', p_to, 'role', 'coassignee'));
      end if;
      perform public.task_event(v_task, v_uid, 'members',
        jsonb_build_object('added', v_added,
          'removed', jsonb_build_array(jsonb_build_object('user_id', p_from, 'role', 'coassignee'))),
        v_reason);
      v_co := v_co + 1;
      v_touched := v_touched || v_task;
      v_work := v_work || v_task;
    end loop;
  end if;

  if 'creator' = any (v_roles) then
    for v_task in
      select t.id from public.task_members m join public.tasks t on t.id = m.task_id
       where m.user_id = p_from and m.role = 'creator' and t.status not in ('done', 'cancelled')
       order by t.number for update of t
    loop
      update public.task_members set user_id = p_to, added_by = v_uid, added_at = now()
       where task_id = v_task and user_id = p_from and role = 'creator';
      perform public.task_event(v_task, v_uid, 'creator',
        jsonb_build_object('from', p_from, 'to', p_to), v_reason);
      v_creator := v_creator + 1;
      v_touched := v_touched || v_task;
    end loop;
  end if;

  -- Его неотмеченные пункты чек-листов в переданных задачах — новому человеку.
  update public.task_checklist_items
     set assignee_id = p_to
   where task_id = any (v_work) and assignee_id = p_from and done_at is null;

  for v_task in select distinct x from unnest(v_touched) x loop
    perform public.task_touch(v_task, v_uid);
    perform public.task_broadcast(v_task, array[p_from]);
  end loop;

  if v_assignee + v_co + v_creator > 0 then
    select coalesce(nullif(btrim(pr.full_name), ''), 'сотрудника') into v_name
      from public.profiles pr where pr.id = p_from;
    perform public.notif_send(p_to, 'task.assigned', 'Вам передали задачи',
      'Задачи ' || coalesce(v_name, 'сотрудника') || ': исполнитель — ' || v_assignee
        || ', соисполнитель — ' || v_co || ', постановщик — ' || v_creator,
      case when v_assignee > 0 then '/tasks?role=do'
           when v_creator > 0 then '/tasks?role=assigned' else '/tasks?role=help' end,
      v_uid);
  end if;
  return jsonb_build_object('assignee', v_assignee, 'creator', v_creator, 'coassignee', v_co);
end;
$function$;

create or replace function public.task_project_members_add(p_project uuid, p_users uuid[], p_role text DEFAULT 'member'::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := public.chat_require_portal();
begin
  if not public.task_project_manages(p_project, v_uid) then
    raise exception 'project_forbidden' using errcode = '42501';
  end if;
  if p_role not in ('member', 'moderator') then
    raise exception 'project_bad_role' using errcode = '22023';
  end if;
  perform public.access_reach_require(v_uid, 'watch',
    array(select u from unnest(p_users) u
           where not exists (select 1 from public.task_project_members m
                              where m.project_id = p_project and m.user_id = u)));
  insert into public.task_project_members (project_id, user_id, role)
  select p_project, u, p_role from unnest(coalesce(p_users, '{}')) u
   where public.is_portal_user(u)
   limit 1000
  on conflict (project_id, user_id) do update set source = 'manual';
  perform public.task_project_chat_sync(p_project);
end;
$function$;

create or replace function public.task_project_save(p_id uuid, p jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := public.chat_require_portal();
  v_id uuid := p_id;
  v_title text := btrim(coalesce(p->>'title', ''));
  v_chat uuid;
  i integer := 0;
  s text;
begin
  if char_length(v_title) not between 1 and 120 then
    raise exception 'project_title_invalid' using errcode = '22023';
  end if;
  if v_id is null then
    insert into public.task_projects (title, description, color, kind, visibility, deadline_rule,
                                      requires_review, unit_id, unit_scope, with_subunits, created_by)
    values (v_title, nullif(btrim(coalesce(p->>'description', '')), ''), nullif(p->>'color', ''),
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

create or replace function public.cal_event_save(p_id uuid, p jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := public.chat_require_portal();
  v_new boolean := p_id is null;
  o public.cal_events;
  n public.cal_events;
  v_day_from date;
  v_day_to date;
  v_target uuid[];
  v_added uuid[] := '{}';
  v_removed uuid[] := '{}';
  v_time_changed boolean := false;
  v_place_changed boolean := false;
  v_u uuid;
  r record;
begin
  if p is null or jsonb_typeof(p) <> 'object' then
    raise exception 'cal_invalid' using errcode = '22023';
  end if;
  if v_new then
    n.id := gen_random_uuid();
    n.calendar_id := coalesce(nullif(p->>'calendar_id', '')::uuid, public.cal_personal_id(v_uid));
    n.tz := public.cal_user_tz(v_uid);
    n.all_day := false;
    n.exdates := '{}';
    n.video := false;
    n.reminders := '{15}';
    n.organizer_id := v_uid;
    n.created_by := v_uid;
    n.created_at := now();
    if coalesce(public.cal_level(n.calendar_id, v_uid), '') not in ('edit', 'manage') then
      raise exception 'cal_forbidden' using errcode = '42501';
    end if;
  else
    o := public.cal_require_event(p_id, 'edit', true);
    n := o;
    if p ? 'calendar_id' and nullif(p->>'calendar_id', '')::uuid is distinct from o.calendar_id then
      n.calendar_id := nullif(p->>'calendar_id', '')::uuid;
      if n.series_id is not null
         or coalesce(public.cal_level(n.calendar_id, v_uid), '') not in ('edit', 'manage') then
        raise exception 'cal_forbidden' using errcode = '42501';
      end if;
    end if;
  end if;

  if p ? 'title' then n.title := btrim(coalesce(p->>'title', '')); end if;
  if p ? 'description' then n.description := nullif(btrim(coalesce(p->>'description', '')), ''); end if;
  if p ? 'location' then n.location := nullif(btrim(coalesce(p->>'location', '')), ''); end if;
  if p ? 'all_day' then n.all_day := coalesce((p->>'all_day')::boolean, false); end if;
  if p ? 'tz' and nullif(p->>'tz', '') is not null then
    if not exists (select 1 from pg_timezone_names where name = p->>'tz') then
      raise exception 'cal_invalid' using errcode = '22023';
    end if;
    n.tz := p->>'tz';
  end if;
  if p ? 'starts_at' then n.starts_at := (p->>'starts_at')::timestamptz; end if;
  if p ? 'ends_at' then n.ends_at := (p->>'ends_at')::timestamptz; end if;
  if p ? 'rrule' then n.rrule := case when jsonb_typeof(p->'rrule') = 'object' then p->'rrule' end; end if;
  if p ? 'video' then n.video := coalesce((p->>'video')::boolean, false); end if;
  if p ? 'color' then
    n.color := nullif(p->>'color', '');
    if n.color is not null and not (n.color = any (public.cal_event_colors())) then
      raise exception 'cal_invalid' using errcode = '22023';
    end if;
  end if;
  -- Звонок выключили — комнату Kinescope удалит уборка звонков.
  if not n.video and n.call_room_id is not null then
    insert into public.chat_call_room_purge (call_id, room_id) values (n.id, n.call_room_id)
    on conflict do nothing;
    n.call_room_id := null;
    n.call_room_link := null;
  end if;
  if p ? 'reminders' then n.reminders := coalesce(public.cal_reminders_parse(p->'reminders'), '{}'); end if;

  if coalesce(n.title, '') = '' then
    raise exception 'cal_title_required' using errcode = '22023';
  end if;
  if n.starts_at is null then
    raise exception 'cal_invalid' using errcode = '22023';
  end if;
  n.ends_at := coalesce(n.ends_at, n.starts_at);
  if n.all_day then
    -- Весь день: с полуночи первого дня до полуночи после последнего.
    v_day_from := (n.starts_at at time zone n.tz)::date;
    v_day_to := greatest(((n.ends_at at time zone n.tz) - interval '1 minute')::date, v_day_from);
    n.starts_at := v_day_from::timestamp at time zone n.tz;
    n.ends_at := (v_day_to + 1)::timestamp at time zone n.tz;
  end if;
  if n.ends_at < n.starts_at then
    raise exception 'cal_end_before_start' using errcode = '22023';
  end if;
  if n.ends_at - n.starts_at > interval '366 days' then
    raise exception 'cal_invalid' using errcode = '22023';
  end if;
  if not public.cal_rrule_valid(n.rrule) or (n.series_id is not null and n.rrule is not null) then
    raise exception 'cal_rrule_invalid' using errcode = '22023';
  end if;
  if n.rrule is not null and nullif(n.rrule->>'until', '') is not null
     and (n.rrule->>'until')::date < (n.starts_at at time zone n.tz)::date then
    raise exception 'cal_rrule_invalid' using errcode = '22023';
  end if;

  if not v_new then
    v_time_changed := n.starts_at is distinct from o.starts_at or n.ends_at is distinct from o.ends_at
                      or n.all_day is distinct from o.all_day or n.tz is distinct from o.tz
                      or n.rrule is distinct from o.rrule;
    v_place_changed := n.location is distinct from o.location or n.video is distinct from o.video;
    if v_time_changed and o.rrule is not null then
      delete from public.cal_events where series_id = o.id;
      n.exdates := '{}';
    end if;
  end if;
  n.updated_at := now();

  if v_new then
    insert into public.cal_events select n.*;
  else
    update public.cal_events
       set calendar_id = n.calendar_id, title = n.title, description = n.description, location = n.location,
           all_day = n.all_day, starts_at = n.starts_at, ends_at = n.ends_at, tz = n.tz, rrule = n.rrule,
           exdates = n.exdates, video = n.video, reminders = n.reminders, updated_at = n.updated_at,
           color = n.color, call_room_id = n.call_room_id, call_room_link = n.call_room_link
     where id = n.id;
  end if;

  -- Участники: организатор всегда в списке.
  if v_new then
    insert into public.cal_attendees (event_id, user_id, response, responded_at)
    values (n.id, coalesce(n.organizer_id, v_uid), 'accepted', now())
    on conflict do nothing;
  end if;
  if p ? 'attendees' then
    if jsonb_typeof(p->'attendees') <> 'array' or jsonb_array_length(p->'attendees') > 200 then
      raise exception 'cal_invalid' using errcode = '22023';
    end if;
    v_target := array(
      select distinct x::uuid from jsonb_array_elements_text(p->'attendees') x
       where public.is_portal_user(x::uuid)
      union
      select n.organizer_id where n.organizer_id is not null);
    perform public.access_reach_require(v_uid, 'meet', array(
      select u from unnest(v_target) u
       where u is distinct from n.organizer_id
         and not exists (select 1 from public.cal_attendees a where a.event_id = n.id and a.user_id = u)));
    select coalesce(array_agg(a.user_id), '{}') into v_removed
      from public.cal_attendees a
     where a.event_id = n.id and not (a.user_id = any (v_target));
    delete from public.cal_attendees where event_id = n.id and user_id = any (v_removed);
    with ins as (
      insert into public.cal_attendees (event_id, user_id)
      select n.id, u from unnest(v_target) u
      on conflict do nothing
      returning user_id)
    select coalesce(array_agg(user_id), '{}') into v_added from ins;
  end if;

  -- Уведомления.
  for r in select a.user_id, a.response from public.cal_attendees a where a.event_id = n.id and a.user_id <> v_uid loop
    if r.user_id = any (v_added) then
      perform public.notif_send_ex(r.user_id, 'cal.invite', 'Приглашение: ' || n.title,
        public.cal_when_text(n.starts_at, n.ends_at, n.all_day, n.tz, r.user_id)
          || case when n.rrule is not null then ' · повторяется' else '' end
          || ' · ' || public.chat_display_name(v_uid),
        public.cal_url(n.id, case when n.series_id is not null then n.starts_at end),
        v_uid, 'cal:' || n.id::text, false, true);
    elsif (v_time_changed or v_place_changed) and r.response <> 'declined' then
      perform public.notif_send_ex(r.user_id, 'cal.change',
        case when v_time_changed then 'Встреча перенесена: ' else 'Встреча изменена: ' end || n.title,
        public.cal_when_text(n.starts_at, n.ends_at, n.all_day, n.tz, r.user_id)
          || coalesce(' · ' || n.location, ''),
        public.cal_url(n.id, case when n.series_id is not null then n.starts_at end),
        v_uid, 'cal:' || n.id::text, false, true);
    end if;
  end loop;
  foreach v_u in array v_removed loop
    continue when v_u = v_uid;
    perform public.notif_send_ex(v_u, 'cal.change', 'Вас убрали из встречи', n.title,
      null, v_uid, null, false, true);
  end loop;

  perform public.cal_broadcast(n.id, v_removed);
  return n.id;
end;
$function$;

create or replace function public.cal_calendar_save(p_id uuid, p jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := public.chat_require_portal();
  c public.cal_calendars;
  v_name text := btrim(coalesce(p->>'name', ''));
  v_color text := coalesce(nullif(p->>'color', ''), 'blue');
  v_desc text := nullif(btrim(coalesce(p->>'description', '')), '');
  v_company boolean := public.cal_can_company(v_uid);
  e jsonb;
  v_subject text;
  v_unit uuid;
  v_project uuid;
  v_user uuid;
  v_level text;
  v_kept boolean;
  v_old jsonb;
begin
  if v_name = '' then
    raise exception 'cal_name_required' using errcode = '22023';
  end if;
  if p_id is null then
    insert into public.cal_calendars (kind, owner_id, name, color, description)
    values ('shared', v_uid, v_name, v_color, v_desc)
    returning * into c;
  else
    select * into c from public.cal_calendars where id = p_id for update;
    if not found or coalesce(public.cal_level(p_id, v_uid), '') <> 'manage' then
      raise exception 'cal_forbidden' using errcode = '42501';
    end if;
    update public.cal_calendars
       set name = v_name, color = v_color, description = v_desc, updated_at = now()
     where id = p_id;
  end if;

  if c.kind = 'shared' and jsonb_typeof(p->'access') = 'array' then
    if jsonb_array_length(p->'access') > 50 then
      raise exception 'cal_access_invalid' using errcode = '22023';
    end if;
    select coalesce(jsonb_agg(jsonb_build_object('subject', a.subject, 'unit_id', a.unit_id,
                                                 'project_id', a.project_id, 'user_id', a.user_id)), '[]'::jsonb)
      into v_old
      from public.cal_calendar_access a where a.calendar_id = c.id;
    delete from public.cal_calendar_access where calendar_id = c.id;
    for e in select * from jsonb_array_elements(p->'access') loop
      v_subject := e->>'subject';
      v_level := coalesce(nullif(e->>'level', ''), 'view');
      v_unit := nullif(e->>'unit_id', '')::uuid;
      v_project := nullif(e->>'project_id', '')::uuid;
      v_user := nullif(e->>'user_id', '')::uuid;
      if v_level not in ('view', 'edit', 'manage') then
        raise exception 'cal_access_invalid' using errcode = '22023';
      end if;
      select exists (select 1 from jsonb_array_elements(v_old) o
                      where o->>'subject' = v_subject
                        and nullif(o->>'unit_id', '')::uuid is not distinct from v_unit
                        and nullif(o->>'project_id', '')::uuid is not distinct from v_project
                        and nullif(o->>'user_id', '')::uuid is not distinct from v_user) into v_kept;
      if v_subject = 'all' then
        if not v_company and not v_kept then
          raise exception 'cal_access_forbidden' using errcode = '42501';
        end if;
        v_unit := null; v_project := null; v_user := null;
      elsif v_subject = 'unit' then
        if v_unit is null or not exists (select 1 from public.org_units where id = v_unit) then
          raise exception 'cal_access_invalid' using errcode = '22023';
        end if;
        if not v_company and not v_kept and not exists (
             select 1 from public.org_unit_members m join public.org_units u on u.id = v_unit
              where m.user_id = v_uid and m.member_role in ('head', 'deputy')
                and (m.unit_id = u.id or m.unit_id = any (u.path))) then
          raise exception 'cal_access_forbidden' using errcode = '42501';
        end if;
        v_project := null; v_user := null;
      elsif v_subject = 'project' then
        if v_project is null or not exists (select 1 from public.task_projects where id = v_project) then
          raise exception 'cal_access_invalid' using errcode = '22023';
        end if;
        if not v_kept and not exists (select 1 from public.task_project_members
                                       where project_id = v_project and user_id = v_uid) then
          raise exception 'cal_access_forbidden' using errcode = '42501';
        end if;
        v_unit := null; v_user := null;
      elsif v_subject = 'user' then
        if v_user is null or not public.is_portal_user(v_user) then
          raise exception 'cal_access_invalid' using errcode = '22023';
        end if;
        if not v_kept then
          perform public.access_reach_require(v_uid, 'meet', array[v_user]);
        end if;
        v_unit := null; v_project := null;
      else
        raise exception 'cal_access_invalid' using errcode = '22023';
      end if;
      insert into public.cal_calendar_access
        (calendar_id, subject, unit_id, unit_scope, with_subunits, user_id, project_id, level)
      values (c.id, v_subject, v_unit,
              case when e->>'unit_scope' = 'heads' then 'heads' else 'all' end,
              coalesce((e->>'with_subunits')::boolean, true), v_user, v_project, v_level);
    end loop;
  end if;
  return c.id;
end;
$function$;

create or replace function public.cal_overlays(p_from timestamp with time zone, p_to timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := public.chat_require_portal();
  v_tz text := public.cal_user_tz(v_uid);
  v_d1 date := (p_from at time zone v_tz)::date;
  v_d2 date := (p_to at time zone v_tz)::date;
  v_people uuid[];
begin
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > interval '400 days' then
    raise exception 'cal_invalid' using errcode = '22023';
  end if;
  v_people := public.access_reach_hidden(v_uid);
  v_people := array(select x from unnest(public.cal_colleague_ids(v_uid)) x where x <> all (v_people));
  return jsonb_build_object(
    'tasks', coalesce((
      select jsonb_agg(jsonb_build_object('number', t.number, 'title', t.title, 'deadline', t.deadline,
                                          'status', t.status, 'urgent', t.urgent) order by t.deadline)
        from public.tasks t
       where t.deadline >= p_from and t.deadline < p_to and t.status not in ('done', 'cancelled')
         and exists (select 1 from public.task_members m
                      where m.task_id = t.id and m.user_id = v_uid and m.role in ('assignee', 'coassignee'))),
      '[]'::jsonb),
    'birthdays', coalesce((
      select jsonb_agg(jsonb_build_object('user_id', b.user_id, 'day', x.d) order by x.d)
        from public.people_birthdays b
        cross join lateral (select public.people_next_birthday(b.birth_date, v_d1) as d) x
       where b.user_id = any (v_people) and public.is_portal_user(b.user_id) and x.d <= v_d2), '[]'::jsonb),
    'absences', coalesce((
      select jsonb_agg(jsonb_build_object('user_id', a.user_id, 'kind', a.kind,
                                          'starts_on', a.starts_on, 'ends_on', a.ends_on) order by a.starts_on)
        from public.people_absences a
       where a.user_id = any (v_people) and a.ends_on >= v_d1 and a.starts_on <= v_d2
         and public.is_portal_user(a.user_id)), '[]'::jsonb));
end;
$function$;

create or replace function public.company_presence()
 RETURNS TABLE(user_id uuid, last_seen_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_hidden uuid[] := public.access_reach_hidden(auth.uid());
begin
  if not public.is_portal_user(auth.uid()) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return query
  select pr.user_id, pr.last_seen_at
    from public.portal_presence pr
   where pr.last_seen_at > now() - interval '10 minutes'
     and pr.user_id <> all (v_hidden)
     and pr.user_id in (select public.portal_people_ids());
end;
$function$;

create or replace function public.company_structure()
 RETURNS TABLE(id uuid, parent_id uuid, name text, description text, sort_order integer, members jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_hidden uuid[] := public.access_reach_hidden(auth.uid());
begin
  if not public.is_portal_user(auth.uid()) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return query
  select ou.id, ou.parent_id, ou.name, ou.description, ou.sort_order,
         coalesce((
           select jsonb_agg(jsonb_build_object('user_id', m.user_id, 'role', m.member_role)
                            order by case m.member_role when 'head' then 0 when 'deputy' then 1 else 2 end,
                                     p.full_name)
             from public.org_unit_members m
             left join public.profiles p on p.id = m.user_id
            where m.unit_id = ou.id and m.user_id <> all (v_hidden)
               and public.is_portal_user(m.user_id)
         ), '[]'::jsonb)
    from public.org_units ou
   order by ou.sort_order, ou.name;
end;
$function$;

create or replace function public.people_cards(p_ids uuid[])
 RETURNS TABLE(user_id uuid, full_name text, avatar_url text, position_name text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_hidden uuid[] := public.access_reach_blocked(auth.uid(), 'see', p_ids);
begin
  if not public.is_portal_user(auth.uid()) then
    raise exception 'forbidden';
  end if;
  if coalesce(array_length(p_ids, 1), 0) > 200 then
    raise exception 'too_many';
  end if;
  return query
  select u.id,
         coalesce(nullif(btrim(p.full_name), ''),
                  case when u.id = any (v_hidden) then 'Сотрудник' else u.email::text end),
         p.avatar_url,
         case when u.id <> all (v_hidden) then pos.name end
    from auth.users u
    left join public.profiles p on p.id = u.id
    left join public.portal_users pu on pu.user_id = u.id
    left join public.org_positions pos on pos.id = pu.position_id
   where u.id = any (p_ids);
end;
$function$;

create or replace function public.person_card(p_user uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  res jsonb;
  owned jsonb := '[]'::jsonb;
  v_uid uuid := auth.uid();
  v_can jsonb;
begin
  if not public.is_portal_user(auth.uid()) then
    raise exception 'forbidden';
  end if;
  if not exists (select 1 from auth.users where id = p_user) then
    return null;
  end if;
  v_can := jsonb_build_object(
    'can_message', public.access_reach_ok(v_uid, 'message', p_user),
    'can_task', public.access_reach_ok(v_uid, 'task', p_user));
  -- Не видит — имя и аватарка, больше ничего.
  if not public.access_reach_ok(v_uid, 'see', p_user) then
    select v_can || jsonb_build_object(
             'user_id', p_user, 'limited', true,
             'full_name', coalesce(nullif(btrim(p.full_name), ''), 'Сотрудник'),
             'avatar_url', p.avatar_url,
             'email', null, 'phone', null, 'position_name', null, 'user_type', null,
             'blocked', false, 'active', public.is_portal_user(p_user),
             'units', '[]'::jsonb, 'clubs', '[]'::jsonb, 'owned_clubs', '[]'::jsonb)
      into res
      from (select p_user as id) x left join public.profiles p on p.id = x.id;
    return res;
  end if;
  -- Собственники клубов — с 2026-10-27_zz_studio_owners.sql (в копии
  -- Base40 таблицы может не быть).
  if to_regclass('public.studio_owners') is not null then
    execute $q$
      select coalesce(jsonb_agg(s.name order by s.name), '[]'::jsonb)
        from public.studio_owners so join public.studios s on s.id = so.studio_id
       where so.user_id = $1
    $q$ into owned using p_user;
  end if;
  select v_can || jsonb_build_object(
           'limited', false,
           'user_id', u.id,
           'full_name', coalesce(nullif(btrim(p.full_name), ''), u.email::text),
           'avatar_url', p.avatar_url,
           'email', coalesce(nullif(btrim(p.email), ''), u.email::text),
           'phone', nullif(btrim(p.phone), ''),
           'position_name', pos.name,
           'user_type', pu.user_type,
           'blocked', coalesce(pu.status = 'blocked', false),
           'active', public.is_portal_user(u.id),
           'units', coalesce((
             select jsonb_agg(jsonb_build_object('name', ou.name, 'role', m.member_role)
                              order by m.member_role = 'member', ou.name)
               from public.org_unit_members m join public.org_units ou on ou.id = m.unit_id
              where m.user_id = u.id), '[]'::jsonb),
           'clubs', coalesce((
             select jsonb_agg(jsonb_build_object('name', c.name, 'role', c.role) order by c.name)
               from (select distinct on (s.id) s.id, s.name, ur.role::text as role
                       from public.user_roles ur join public.studios s on s.id = ur.studio_id
                      where ur.user_id = u.id and ur.role in ('owner', 'admin', 'trainer')
                      order by s.id, case ur.role when 'owner' then 0 when 'admin' then 1 else 2 end) c
           ), '[]'::jsonb),
           'owned_clubs', owned
         )
    into res
    from auth.users u
    left join public.profiles p on p.id = u.id
    left join public.portal_users pu on pu.user_id = u.id
    left join public.org_positions pos on pos.id = pu.position_id
   where u.id = p_user;
  return res;
end;
$function$;

create or replace function public.kb_mention_candidates(p_base uuid)
 RETURNS TABLE(user_id uuid, full_name text, avatar_url text, position_name text, has_access boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_hidden uuid[] := public.access_reach_hidden(auth.uid());
begin
  if coalesce(public.kb_base_level(auth.uid(), p_base), 'view') = 'view' then
    raise exception 'kb_forbidden';
  end if;
  return query
  with access as (
    select a as id from public.kb_admin_user_ids() a
    union
    select bp.user_id from public.kb_base_people(p_base) bp
  )
  select u.id,
         coalesce(nullif(btrim(p.full_name), ''), u.email::text),
         p.avatar_url,
         pos.name,
         exists (select 1 from access a where a.id = u.id)
    from auth.users u
    join (select public.portal_people_ids() as id) pp on pp.id = u.id
    left join public.profiles p on p.id = u.id
    left join public.portal_users pu on pu.user_id = u.id
    left join public.org_positions pos on pos.id = pu.position_id
   where u.id <> all (v_hidden)
   order by 5 desc, 2;
end;
$function$;

create or replace function public.people_absences_list(p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := public.chat_require_portal();
  v_hidden uuid[] := public.access_reach_hidden(v_uid);
begin
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 400 then
    raise exception 'people_absence_invalid' using errcode = '22023';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', a.id, 'user_id', a.user_id, 'kind', a.kind,
             'starts_on', a.starts_on, 'ends_on', a.ends_on,
             'note', case when public.people_can_edit(v_uid, a.user_id) then a.note end,
             'can_edit', public.people_can_edit(v_uid, a.user_id))
           order by a.starts_on, a.ends_on, a.user_id)
      from public.people_absences a
     where a.ends_on >= p_from and a.starts_on <= p_to
       and a.user_id <> all (v_hidden)
       and a.user_id in (select p from public.portal_people_ids() p)), '[]'::jsonb);
end;
$function$;

create or replace function public.people_birthdays_upcoming(p_days integer DEFAULT 30)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := public.chat_require_portal();
  v_hidden uuid[] := public.access_reach_hidden(v_uid);
  v_today date := public.people_today(v_uid);
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'user_id', x.user_id, 'date', x.next_date,
             'age', case when x.show_year then extract(year from age(x.next_date, x.birth_date))::int end)
           order by x.next_date, x.user_id)
      from (select b.user_id, b.birth_date, b.show_year,
                   public.people_next_birthday(b.birth_date, v_today) as next_date
              from public.people_birthdays b
             where b.user_id <> all (v_hidden)
               and b.user_id in (select p from public.portal_people_ids() p)) x
     where x.next_date <= v_today + least(greatest(coalesce(p_days, 30), 0), 366)), '[]'::jsonb);
end;
$function$;

create or replace function public.people_birthday_get(p_user uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := public.chat_require_portal();
  b public.people_birthdays;
  v_edit boolean := public.people_can_edit(v_uid, p_user);
begin
  select * into b from public.people_birthdays
   where user_id = p_user and (v_edit or public.access_reach_ok(v_uid, 'see', p_user));
  return jsonb_build_object(
    'day', case when b.user_id is not null then to_char(b.birth_date, 'MM-DD') end,
    'year', case when b.user_id is not null and (b.show_year or v_edit)
                 then extract(year from b.birth_date)::int end,
    'show_year', coalesce(b.show_year, false),
    'can_edit', v_edit);
end;
$function$;

create or replace function public.people_birthday_tick(p_now timestamp with time zone DEFAULT now())
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  r record;
  n integer := 0;
begin
  for r in
    select distinct c.user_id as recipient, b.user_id as hero, (p_now at time zone c.tz)::date as day
      from public.people_birthdays b
      join public.org_unit_members hm on hm.user_id = b.user_id
      join public.org_unit_members cm on cm.unit_id = hm.unit_id and cm.user_id <> b.user_id
      cross join lateral (
        select cm.user_id,
               coalesce((select s.timezone from public.portal_user_settings s where s.user_id = cm.user_id),
                        'Europe/Moscow') as tz) c
     where public.is_portal_user(b.user_id) and public.is_portal_user(c.user_id)
       and public.access_reach_ok(c.user_id, 'see', b.user_id)
       and (p_now at time zone c.tz)::time >= time '09:00'
       and public.people_next_birthday(b.birth_date, (p_now at time zone c.tz)::date)
           = (p_now at time zone c.tz)::date
       and not exists (select 1 from public.people_birthday_log l
                        where l.recipient_id = c.user_id and l.birthday_user_id = b.user_id
                          and l.year = extract(year from (p_now at time zone c.tz))::int)
     limit 2000
  loop
    insert into public.people_birthday_log (recipient_id, birthday_user_id, year)
    values (r.recipient, r.hero, extract(year from r.day)::int)
    on conflict do nothing;
    perform public.notif_send(r.recipient, 'company.birthday', 'Сегодня день рождения',
      public.chat_display_name(r.hero) || ' — поздравьте коллегу', '/company/birthdays', r.hero, null);
    n := n + 1;
  end loop;
  return n;
end;
$function$;

-- ---- 8. Контакты коллег напрямую из profiles ------------------------------------
-- Сотрудник клуба читает профили своего клуба (касса и т. п.) — кроме людей
-- портала, которых не видит: их имена отдают people_cards и company_people.

drop policy if exists "profiles self or trainer select" on public.profiles;
create policy "profiles self or trainer select" on public.profiles for select to authenticated
  using (
    id = (select auth.uid())
    or (studio_id = any ((select public.auth_staff_studio_ids())::uuid[])
        and id <> all ((select public.auth_hidden_people_ids())::uuid[]))
  );

-- ---- 9. Права на функции -------------------------------------------------------

do $$
declare
  f text;
begin
  foreach f in array array[
    'public.access_reach_compile(uuid[])',
    'public.access_reach_blocked(uuid, text, uuid[])',
    'public.access_reach_ok(uuid, text, uuid)',
    'public.access_reach_require(uuid, text, uuid[])',
    'public.access_reach_hidden(uuid)',
    'public.access_reach_json(uuid, uuid)',
    'public.access_reach_write(uuid, uuid, jsonb)',
    'public.chat_direct_closed(uuid, uuid)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
  foreach f in array array[
    'public.auth_hidden_people_ids()',
    'public.access_role_reach_get(uuid)',
    'public.access_user_reach_get(uuid)',
    'public.access_user_reach_people(uuid, text)',
    'public.access_user_reach_save(uuid, jsonb)',
    'public.chat_direct_state(uuid)'
  ] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

comment on function public.access_role_reach_get(uuid) is
  'Кому можно роли: {see|message|task|meet: {mode: all|list|null, targets: [{type: role|unit|user, id}]}}.';
comment on function public.access_user_reach_get(uuid) is
  'Личные запреты человека и итог: кого видит, кому пишет, ставит задачи, зовёт на встречи (числом людей).';
comment on function public.chat_direct_state(uuid) is
  'Можно ли вызывающему писать (post) и звонить (call) в этой переписке.';

-- ---- 10. Разово: ключи всех людей (ограничений пока нет ни у кого) --------------

select public.access_reach_compile(array(select user_id from public.portal_users));

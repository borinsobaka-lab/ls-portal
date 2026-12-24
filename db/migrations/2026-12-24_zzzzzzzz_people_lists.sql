-- ============================================================================
-- Свои списки людей (решение владельца 2026-12-24): в окне выбора человек
-- отмечает нескольких, сохраняет списком и потом использует его в задачах,
-- чатах, встречах. Список видит только тот, кто его создал. Список ничего не
-- разрешает: кому можно ставить задачи и писать, решают роли
-- (2026-12-24_zzzzzzz_people_reach.sql). Идемпотентно.
-- ============================================================================

create table if not exists public.people_lists (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists people_lists_owner_name_uidx
  on public.people_lists (owner_id, lower(name));

create table if not exists public.people_list_members (
  list_id uuid not null references public.people_lists (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  primary key (list_id, user_id)
);
create index if not exists people_list_members_user_idx on public.people_list_members (user_id);

alter table public.people_lists enable row level security;
alter table public.people_list_members enable row level security;
revoke all on public.people_lists, public.people_list_members from public, anon, authenticated;
grant all on public.people_lists, public.people_list_members to service_role;

create or replace function public.people_lists_get()
returns table (id uuid, name text, user_ids uuid[], updated_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
declare
  v_uid uuid := public.chat_require_portal();
begin
  return query
  select l.id, l.name,
         array(select m.user_id from public.people_list_members m
                where m.list_id = l.id and public.is_portal_user(m.user_id)
                order by m.user_id),
         l.updated_at
    from public.people_lists l
   where l.owner_id = v_uid
   order by lower(l.name);
end;
$$;

-- Новый список (p_id null) или правка своего: название и состав целиком.
create or replace function public.people_list_save(p_id uuid, p_name text, p_users uuid[])
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := public.chat_require_portal();
  v_id uuid := p_id;
  v_name text := regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g');
begin
  if char_length(v_name) not between 1 and 60 then
    raise exception 'people_list_name' using errcode = '22023';
  end if;
  if (select count(distinct u) from unnest(p_users) u) > 500 then
    raise exception 'people_list_too_long' using errcode = '22023';
  end if;
  if v_id is null and (select count(*) from public.people_lists where owner_id = v_uid) >= 100 then
    raise exception 'people_lists_limit' using errcode = '22023';
  end if;
  if exists (select 1 from public.people_lists l
              where l.owner_id = v_uid and lower(l.name) = lower(v_name) and l.id is distinct from p_id) then
    raise exception 'people_list_exists' using errcode = '23505';
  end if;
  if v_id is null then
    insert into public.people_lists (owner_id, name) values (v_uid, v_name) returning id into v_id;
  else
    update public.people_lists set name = v_name, updated_at = now() where id = v_id and owner_id = v_uid;
    if not found then
      raise exception 'people_list_not_found' using errcode = 'P0002';
    end if;
  end if;
  delete from public.people_list_members m
   where m.list_id = v_id and m.user_id <> all (coalesce(p_users, '{}'));
  insert into public.people_list_members (list_id, user_id)
  select v_id, u from (select distinct x as u from unnest(p_users) x) s where public.is_portal_user(u)
  on conflict do nothing;
  return v_id;
end;
$$;

create or replace function public.people_list_delete(p_id uuid)
returns void
language plpgsql security definer set search_path = public as $$
begin
  delete from public.people_lists where id = p_id and owner_id = public.chat_require_portal();
end;
$$;

do $$
declare
  f text;
begin
  foreach f in array array[
    'public.people_lists_get()', 'public.people_list_save(uuid, text, uuid[])', 'public.people_list_delete(uuid)'
  ] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

comment on table public.people_lists is 'Свои списки людей для окна выбора; видит только владелец.';
comment on function public.people_lists_get() is 'Свои списки людей: название и id (ушедших с портала нет).';
comment on function public.people_list_save(uuid, text, uuid[]) is 'Создать или изменить свой список людей (до 100 списков, до 500 человек).';

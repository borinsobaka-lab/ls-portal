-- ============================================================================
-- Раздел «Разработка» (решение владельца 2026-12-16).
--
-- Сообщения «Сообщить об ошибке» переезжают из «Управления» → «Сообщения об
-- ошибках» в новый раздел рейки «Разработка» — раздел фокус-групп: заявки на
-- доработки доской со статусами «Новое» → «В работе» → «Проверка» → «Готово».
-- Фокус-группа видит, что отработано; счётчик на рейке — только «Новое».
--
-- Доступ — новое право блока «Тестовые разделы» `preview.dev` «Разработка»
-- (сетевое; суперадминистратору — само; ролям фокус-групп владелец ставит
-- галочку в «Ролях», стартовые роли его не получают).
--   portal_bug_reports.status — new / in_progress / review / done
--     (прежние «Исправлено» — done; resolved_at ведётся вместе с done).
--   dev_board()                       — доска: portal.admin или preview.dev;
--   dev_board_set_status(id, status)  — перенос карточки: только portal.admin;
--   dev_focus_group()                 — кто в фокус-группе: люди портала с
--                                       preview.dev, кроме суперадминистраторов
--                                       (тем право достаётся само);
--   portal_bug_reports_open_count()   — «Новое» (portal.admin или preview.dev);
--   portal_bug_report_resolve         — пишет и статус (done / new);
--   bug_report_file_allowed           — вложения читает и preview.dev;
--   portal_bug_reports_shell_aiud     — событие счётчика и фокус-группе.
-- Актуальные определения перечисленного — здесь. Идемпотентно.
-- ============================================================================

insert into public.access_permissions (key, block, label, hint, scope, levels, target, sort_order) values
  ('preview.dev', 'preview', 'Разработка',
   'Раздел фокус-группы: заявки на доработки из «Сообщить об ошибке» и их статусы.',
   'network', '{on}', null, 599)
on conflict (key) do update
  set block = excluded.block, label = excluded.label, hint = excluded.hint, scope = excluded.scope,
      levels = excluded.levels, target = excluded.target, sort_order = excluded.sort_order;

-- Статус заявки -------------------------------------------------------------

alter table public.portal_bug_reports
  add column if not exists status text not null default 'new';

alter table public.portal_bug_reports
  drop constraint if exists portal_bug_reports_status_check;
alter table public.portal_bug_reports
  add constraint portal_bug_reports_status_check
  check (status in ('new', 'in_progress', 'review', 'done'));

alter table public.portal_bug_reports
  add column if not exists status_at timestamptz;

update public.portal_bug_reports
   set status = 'done', status_at = coalesce(status_at, resolved_at)
 where resolved_at is not null and status = 'new';

create index if not exists portal_bug_reports_status_idx
  on public.portal_bug_reports (status, created_at desc);

-- Доступ к разделу -----------------------------------------------------------

create or replace function public.dev_can_view(p_uid uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select p_uid is not null
     and (public.access_has_right(p_uid, 'portal.admin')
          or public.access_has_right(p_uid, 'preview.dev'))
$$;

revoke all on function public.dev_can_view(uuid) from public, anon, authenticated;

-- Доска: все незавершённые и последние 300 «Готово».
create or replace function public.dev_board()
returns table (
  id uuid,
  user_id uuid,
  author_name text,
  author_email text,
  page_path text,
  page_title text,
  message text,
  app_version text,
  user_agent text,
  viewport text,
  created_at timestamptz,
  status text,
  status_at timestamptz,
  resolved_at timestamptz,
  resolved_by_name text,
  attachments jsonb
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.dev_can_view(auth.uid()) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return query
    select r.id, r.user_id, r.author_name, r.author_email, r.page_path, r.page_title,
           r.message, r.app_version, r.user_agent, r.viewport, r.created_at,
           r.status, r.status_at, r.resolved_at, r.resolved_by_name, r.attachments
      from public.portal_bug_reports r
     where r.status <> 'done'
     union all
    select * from (
      select r.id, r.user_id, r.author_name, r.author_email, r.page_path, r.page_title,
             r.message, r.app_version, r.user_agent, r.viewport, r.created_at,
             r.status, r.status_at, r.resolved_at, r.resolved_by_name, r.attachments
        from public.portal_bug_reports r
       where r.status = 'done'
       order by coalesce(r.status_at, r.created_at) desc
       limit 300
    ) d;
end;
$$;

revoke all on function public.dev_board() from public, anon;
grant execute on function public.dev_board() to authenticated;

-- Перенос карточки — суперадминистратор.
create or replace function public.dev_board_set_status(p_id uuid, p_status text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if not public.access_has_right(v_uid, 'portal.admin') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_status is null or p_status not in ('new', 'in_progress', 'review', 'done') then
    raise exception 'dev_bad_status' using errcode = '22023';
  end if;
  update public.portal_bug_reports r
     set status = p_status,
         status_at = now(),
         resolved_at = case when p_status = 'done' then coalesce(r.resolved_at, now()) end,
         resolved_by = case when p_status = 'done' then coalesce(r.resolved_by, v_uid) end,
         resolved_by_name = case when p_status = 'done' then coalesce(r.resolved_by_name,
           (select nullif(btrim(p.full_name), '') from public.profiles p where p.id = v_uid)) end
   where r.id = p_id
     and r.status is distinct from p_status;
end;
$$;

revoke all on function public.dev_board_set_status(uuid, text) from public, anon;
grant execute on function public.dev_board_set_status(uuid, text) to authenticated;

-- Прежняя отметка «Исправлено» — тот же статус.
create or replace function public.portal_bug_report_resolve(p_id uuid, p_resolved boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.dev_board_set_status(p_id, case when p_resolved then 'done' else 'new' end);
end;
$$;

revoke all on function public.portal_bug_report_resolve(uuid, boolean) from public, anon;
grant execute on function public.portal_bug_report_resolve(uuid, boolean) to authenticated;

-- Фокус-группа: у кого есть право раздела, кроме суперадминистраторов.
create or replace function public.dev_focus_group()
returns table (user_id uuid, full_name text)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.dev_can_view(auth.uid()) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return query
    select r.user_id, nullif(btrim(p.full_name), '')
      from public.access_user_rights r
      left join public.profiles p on p.id = r.user_id
     where r.portal
       and 'preview.dev' = any (r.rights)
       and not ('portal.admin' = any (r.rights))
     order by nullif(btrim(p.full_name), '') nulls last, r.user_id;
end;
$$;

revoke all on function public.dev_focus_group() from public, anon;
grant execute on function public.dev_focus_group() to authenticated;

-- Счётчик «Новое» — суперадминистратору и фокус-группе.
create or replace function public.portal_bug_reports_open_count()
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select case when public.dev_can_view(auth.uid())
    then (select count(*)::int from public.portal_bug_reports where status = 'new')
    else 0 end
$$;

revoke all on function public.portal_bug_reports_open_count() from public, anon;
grant execute on function public.portal_bug_reports_open_count() to authenticated;

-- Вложения заявок читает и фокус-группа.
create or replace function public.bug_report_file_allowed(p_name text, p_write boolean default false)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null or not public.is_portal_user(v_uid) then
    return false;
  end if;
  if split_part(coalesce(p_name, ''), '/', 1) = v_uid::text then
    return true;
  end if;
  return not p_write and public.dev_can_view(v_uid);
end;
$$;

revoke all on function public.bug_report_file_allowed(text, boolean) from public, anon;
grant execute on function public.bug_report_file_allowed(text, boolean) to authenticated;

-- Событие счётчика — всем, кто видит раздел.
create or replace function public.portal_bug_reports_shell_aiud()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.portal_shell_broadcast(r.user_id, array['bugs'])
     from public.access_user_rights r
    where r.portal and r.rights && array['portal.admin', 'preview.dev'];
  return null;
end;
$$;

revoke all on function public.portal_bug_reports_shell_aiud() from public, anon, authenticated;

-- Суперадминистраторам — новое право сразу, не дожидаясь следующего пересчёта.
do $$
declare
  r record;
begin
  for r in select user_id from public.access_user_rights where 'portal.admin' = any (rights) loop
    perform public.access_compile(r.user_id);
  end loop;
end;
$$;

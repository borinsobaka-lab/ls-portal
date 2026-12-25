-- ============================================================================
-- «Разработка» → «Что тестировать»: комментарии под чек-листом (решение
-- владельца 2026-12-25) — фокус-группа пишет выводы и переписывается прямо в
-- блоке. Видны два последних, «Показать все» — вся переписка.
--
--   dev_test_comments — комментарий: чек-лист, автор, текст до 5000 знаков;
--     `client_id` — повтор отправки не задваивает. Таблица закрыта браузеру.
-- RPC (portal.admin или preview.dev — dev_can_view):
--   dev_test_comments_list(plan, before, limit) — страница, от старых к новым;
--   dev_test_comment_add(plan, body, client_id) — уведомление `dev.comment`
--     тем, кто уже писал под этим чек-листом (одной строкой на чек-лист);
--   dev_test_comment_edit(id, body)  — автор;
--   dev_test_comment_delete(id)      — автор или portal.admin.
-- Живое обновление — событие Realtime `shell`, часть `dev_tests`.
-- Актуальное определение dev_tests (+ comments_count, comments) — здесь.
--
-- Там же: в описаниях чек-листов впечатления просят писать в комментариях, а
-- не через «Сообщить об ошибке». Идемпотентно.
-- ============================================================================

create table if not exists public.dev_test_comments (
  id uuid primary key default gen_random_uuid(),
  plan_id uuid not null references public.dev_test_plans (id) on delete cascade,
  author_id uuid references auth.users (id) on delete set null,
  body text not null check (char_length(body) between 1 and 5000),
  client_id uuid,
  created_at timestamptz not null default now(),
  edited_at timestamptz
);

create index if not exists dev_test_comments_plan_idx
  on public.dev_test_comments (plan_id, created_at desc, id desc);
create unique index if not exists dev_test_comments_client_idx
  on public.dev_test_comments (author_id, client_id) where client_id is not null;

alter table public.dev_test_comments enable row level security;
revoke all on public.dev_test_comments from anon, authenticated;

create or replace function public.dev_test_comment_json(c public.dev_test_comments, p_uid uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'id', c.id, 'plan_id', c.plan_id, 'author_id', c.author_id, 'body', c.body,
    'created_at', c.created_at, 'edited_at', c.edited_at,
    'can_edit', c.author_id is not distinct from p_uid,
    'can_delete', c.author_id is not distinct from p_uid
                  or public.access_has_right(p_uid, 'portal.admin'))
$$;

revoke all on function public.dev_test_comment_json(public.dev_test_comments, uuid)
  from public, anon, authenticated;

-- Открытый «Что тестировать» у фокус-группы и суперадминистраторов — перечитать.
create or replace function public.dev_tests_broadcast()
returns void
language sql
security definer
set search_path = public
as $$
  select public.portal_shell_broadcast(r.user_id, array['dev_tests'])
    from public.access_user_rights r
   where r.portal and r.rights && array['portal.admin', 'preview.dev']
$$;

revoke all on function public.dev_tests_broadcast() from public, anon, authenticated;

create or replace function public.dev_tests()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if not public.dev_can_view(v_uid) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', p.id,
             'title', p.title,
             'description', p.description,
             'finished_at', (select f.finished_at from public.dev_test_finishes f
                              where f.plan_id = p.id and f.user_id = v_uid),
             'items', coalesce((
               select jsonb_agg(jsonb_build_object(
                        'id', i.id, 'title', i.title, 'details', i.details,
                        'checked', exists (select 1 from public.dev_test_checks c
                                            where c.item_id = i.id and c.user_id = v_uid))
                      order by i.sort_order, i.title)
                 from public.dev_test_items i where i.plan_id = p.id), '[]'::jsonb),
             -- Фокус-группа и все, кто отмечал или закончил.
             'people', coalesce((
               select jsonb_agg(jsonb_build_object(
                        'user_id', u.user_id,
                        'checked', (select count(*)::int from public.dev_test_checks c
                                      join public.dev_test_items i on i.id = c.item_id
                                     where i.plan_id = p.id and c.user_id = u.user_id),
                        'finished_at', (select f.finished_at from public.dev_test_finishes f
                                         where f.plan_id = p.id and f.user_id = u.user_id))
                      order by u.user_id)
                 from (
                   select r.user_id from public.access_user_rights r
                    where r.portal and 'preview.dev' = any (r.rights)
                      and not ('portal.admin' = any (r.rights))
                   union
                   select c.user_id from public.dev_test_checks c
                     join public.dev_test_items i on i.id = c.item_id
                    where i.plan_id = p.id
                   union
                   select f.user_id from public.dev_test_finishes f where f.plan_id = p.id
                 ) u
                where public.is_portal_user(u.user_id)), '[]'::jsonb),
             'comments_count', (select count(*)::int from public.dev_test_comments m
                                 where m.plan_id = p.id),
             -- Два последних — от старых к новым; все — dev_test_comments_list.
             'comments', coalesce((
               select jsonb_agg(public.dev_test_comment_json(x, v_uid) order by x.created_at, x.id)
                 from (select m.* from public.dev_test_comments m
                        where m.plan_id = p.id
                        order by m.created_at desc, m.id desc limit 2) x), '[]'::jsonb))
           order by p.sort_order, p.created_at)
      from public.dev_test_plans p
     where not p.archived), '[]'::jsonb);
end;
$$;

revoke all on function public.dev_tests() from public, anon;
grant execute on function public.dev_tests() to authenticated;

create or replace function public.dev_test_comments_list(
  p_plan uuid, p_before timestamptz default null, p_limit integer default 50)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 100);
begin
  if not public.dev_can_view(v_uid) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return (
    with page as (
      select m.id, m.created_at from public.dev_test_comments m
       where m.plan_id = p_plan and (p_before is null or m.created_at < p_before)
       order by m.created_at desc, m.id desc
       limit v_limit + 1),
    shown as (select id from page order by created_at desc, id desc limit v_limit)
    select jsonb_build_object(
      'items', coalesce((select jsonb_agg(public.dev_test_comment_json(m, v_uid)
                                          order by m.created_at, m.id)
                           from public.dev_test_comments m
                          where m.id in (select id from shown)), '[]'::jsonb),
      'has_more', (select count(*) > v_limit from page)));
end;
$$;

revoke all on function public.dev_test_comments_list(uuid, timestamptz, integer) from public, anon;
grant execute on function public.dev_test_comments_list(uuid, timestamptz, integer) to authenticated;
comment on function public.dev_test_comments_list(uuid, timestamptz, integer) is
  'Комментарии чек-листа «Что тестировать», от старых к новым; раньше — p_before. Фокус-группе и суперадминистратору.';

create or replace function public.dev_test_comment_add(
  p_plan uuid, p_body text, p_client_id uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_body text := btrim(coalesce(p_body, ''), E' \t\r\n');
  v_title text;
  v_author text;
  v_url text;
  c public.dev_test_comments;
begin
  if not public.dev_can_view(v_uid) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select p.title into v_title from public.dev_test_plans p where p.id = p_plan and not p.archived;
  if v_title is null then
    raise exception 'dev_test_not_found' using errcode = 'P0002';
  end if;
  if v_body = '' then
    raise exception 'dev_comment_empty' using errcode = '22023';
  end if;
  if char_length(v_body) > 5000 then
    raise exception 'dev_comment_too_long' using errcode = '22023';
  end if;
  insert into public.dev_test_comments (plan_id, author_id, body, client_id)
  values (p_plan, v_uid, v_body, p_client_id)
  on conflict (author_id, client_id) where client_id is not null do nothing
  returning * into c;
  if c.id is null then
    -- Повтор отправки: комментарий уже есть.
    select * into c from public.dev_test_comments
     where author_id = v_uid and client_id = p_client_id;
    return public.dev_test_comment_json(c, v_uid);
  end if;

  v_author := coalesce(nullif(btrim(public.chat_display_name(v_uid)), ''), 'Сотрудник');
  v_url := '/dev?plan=' || p_plan || '&comment=' || c.id;
  perform public.notif_send(u.author_id, 'dev.comment', v_author || ' · ' || v_title,
                            left(v_body, 300), v_url, v_uid, 'devtest:' || p_plan)
     from (select distinct m.author_id from public.dev_test_comments m
            where m.plan_id = p_plan and m.author_id <> v_uid) u
    where public.dev_can_view(u.author_id);
  perform public.dev_tests_broadcast();
  return public.dev_test_comment_json(c, v_uid);
end;
$$;

revoke all on function public.dev_test_comment_add(uuid, text, uuid) from public, anon;
grant execute on function public.dev_test_comment_add(uuid, text, uuid) to authenticated;

create or replace function public.dev_test_comment_edit(p_id uuid, p_body text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_body text := btrim(coalesce(p_body, ''), E' \t\r\n');
  c public.dev_test_comments;
begin
  if not public.dev_can_view(v_uid) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select * into c from public.dev_test_comments where id = p_id for update;
  if not found then
    raise exception 'dev_comment_not_found' using errcode = 'P0002';
  end if;
  if c.author_id is distinct from v_uid then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if v_body = '' then
    raise exception 'dev_comment_empty' using errcode = '22023';
  end if;
  if char_length(v_body) > 5000 then
    raise exception 'dev_comment_too_long' using errcode = '22023';
  end if;
  if v_body <> c.body then
    update public.dev_test_comments set body = v_body, edited_at = now()
     where id = p_id returning * into c;
    perform public.dev_tests_broadcast();
  end if;
  return public.dev_test_comment_json(c, v_uid);
end;
$$;

revoke all on function public.dev_test_comment_edit(uuid, text) from public, anon;
grant execute on function public.dev_test_comment_edit(uuid, text) to authenticated;

create or replace function public.dev_test_comment_delete(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  c public.dev_test_comments;
  v_url text;
begin
  if not public.dev_can_view(v_uid) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select * into c from public.dev_test_comments where id = p_id for update;
  if not found then
    return;
  end if;
  if c.author_id is distinct from v_uid and not public.access_has_right(v_uid, 'portal.admin') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  delete from public.dev_test_comments where id = p_id;
  -- Текст удалённого не остаётся в уведомлениях.
  v_url := '/dev?plan=' || c.plan_id || '&comment=' || c.id;
  perform public.notif_scrub_deleted(
    (select array_agg(distinct n.user_id) from public.notif_items n
      where n.kind = 'dev.comment' and n.url = v_url
        and n.user_id in (select r.user_id from public.access_user_rights r
                           where r.rights && array['portal.admin', 'preview.dev'])),
    v_url, 'Комментарий удалён');
  perform public.dev_tests_broadcast();
end;
$$;

revoke all on function public.dev_test_comment_delete(uuid) from public, anon;
grant execute on function public.dev_test_comment_delete(uuid) to authenticated;

update public.dev_test_plans
   set description = replace(description, 'напишите впечатления через «Сообщить об ошибке»',
                             'напишите впечатления в комментариях под этим блоком')
 where description like '%напишите впечатления через «Сообщить об ошибке»%';

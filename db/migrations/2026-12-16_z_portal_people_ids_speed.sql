-- Добавление пользователя в портал «висело» и падало по таймауту базы
-- (2026-12-16).
--
-- portal_people_ids() — люди портала (сотрудники клубов и люди с ролями
-- портала). Фильтр is_portal_user планировщик проталкивал внутрь union и
-- вызывал для КАЖДОЙ строки user_roles, а не для каждого человека: у
-- человека с ролью «во всех клубах» строка на каждый клуб — на 400 людях и
-- 60 клубах это 25 тысяч вызовов, ~0,8 с на один вызов функции.
--
-- Её же считает состав чатов «Вся компания» (chat_source_users) — а его
-- пересчитывают триггеры на каждый оператор, меняющий user_roles и
-- access_user_rights (chat_sources_resync_all). Создание пользователя
-- (access_user_save, access_assignment_save, org_member_set) делает таких
-- операторов несколько, и каждый вызов шёл 6+ секунд, дольше предела
-- запроса вошедшего пользователя (statement_timeout роли authenticated).
--
-- Теперь сначала список людей без повторов (materialized — фильтр внутрь не
-- проталкивается), потом проверка на каждого человека один раз. Ответ тот
-- же. Актуальное определение portal_people_ids — здесь.

create or replace function public.portal_people_ids()
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  with x as materialized (
    select ur.user_id as id from public.user_roles ur where ur.role in ('owner', 'admin', 'trainer')
    union
    select r.user_id from public.access_user_rights r where r.portal
  )
  select x.id from x where public.is_portal_user(x.id)
$$;
revoke all on function public.portal_people_ids() from public, anon, authenticated;

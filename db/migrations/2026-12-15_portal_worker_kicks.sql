-- Фоновые задачи в отдельном контейнере (2026-12-15, DEPLOY.md, шаг 19).
--
-- Сайт (контейнер с PUSH_WORKER=off) фоновых циклов не ведёт, но иногда
-- должен попросить «сделай сейчас»: «Отправить» у пуша, «1. Обработать» в
-- «Обработке 1С», новая заявка квиза. Просьба кладётся сюда, контейнер
-- фоновых задач забирает её раз в несколько секунд. Одна строка на ключ:
-- повторная просьба до того, как её забрали, ничего не добавляет.
-- Таблица закрыта браузеру, функции — только service_role.

create table if not exists public.portal_worker_kicks (
  key text primary key,
  requested_at timestamptz not null default now()
);

alter table public.portal_worker_kicks enable row level security;
revoke all on public.portal_worker_kicks from public, anon, authenticated;

create or replace function public.portal_worker_kick(p_key text)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.portal_worker_kicks (key)
  select left(btrim(p_key), 100)
  where btrim(coalesce(p_key, '')) <> ''
  on conflict (key) do update set requested_at = now();
$$;

-- Забрать просьбы (старше суток — никто не забрал, фоновых задач нет: не
-- выполнять задним числом).
create or replace function public.portal_worker_kicks_take()
returns setof text
language sql
security definer
set search_path = public
as $$
  with taken as (
    delete from public.portal_worker_kicks returning key, requested_at
  )
  select key from taken where requested_at > now() - interval '1 day' order by requested_at;
$$;

revoke all on function public.portal_worker_kick(text) from public, anon, authenticated;
revoke all on function public.portal_worker_kicks_take() from public, anon, authenticated;
grant execute on function public.portal_worker_kick(text) to service_role;
grant execute on function public.portal_worker_kicks_take() to service_role;

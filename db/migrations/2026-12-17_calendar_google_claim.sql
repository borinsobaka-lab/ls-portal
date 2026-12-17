-- Календарь ↔ Google: синхронизацию ведёт любой контейнер, где заданы
-- ключи Google (решение 2026-12-16 после первого подключения владельца: у
-- сайта с `PUSH_WORKER=off` цикла не было, а у контейнера фоновых задач
-- ключей Google — нет, и ничего не синхронизировалось).
--
-- Чтобы два контейнера не делали одно и то же (двойной календарь
-- «LadyFitPro», двойная выгрузка), подключение берётся в работу арендой:
-- `cal_google_claim` отдаёт тех, кому пора, и ставит им `sync_lease_until`
-- на 3 минуты (`for update skip locked` — второй контейнер их не возьмёт);
-- закончил — `sync_lease_until = null`. Только service_role.

alter table public.cal_google_accounts
  add column if not exists sync_lease_until timestamptz;

create or replace function public.cal_google_claim(p_limit integer default 20)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v jsonb;
begin
  with d as (
    select g.user_id,
           g.import_due_at <= now() as do_import,
           coalesce(g.export_retry_at, '-infinity') <= now()
             and (g.export_dirty_at is not null
                  or coalesce(g.export_checked_at, '-infinity') < now() - interval '30 minutes') as do_export,
           least(g.import_due_at, coalesce(g.export_dirty_at, 'infinity')) as due
      from public.cal_google_accounts g
     where g.status <> 'revoked'
       and coalesce(g.sync_lease_until, '-infinity') < now()
       and (g.import_due_at <= now()
            or (coalesce(g.export_retry_at, '-infinity') <= now()
                and (g.export_dirty_at is not null
                     or coalesce(g.export_checked_at, '-infinity') < now() - interval '30 minutes')))
     order by 4
     limit greatest(1, least(coalesce(p_limit, 20), 100))
     for update skip locked
  ), u as (
    update public.cal_google_accounts a
       set sync_lease_until = now() + interval '3 minutes'
      from d
     where a.user_id = d.user_id
    returning d.user_id, d.do_import, d.do_export, d.due
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'user_id', u.user_id, 'import', u.do_import, 'export', u.do_export) order by u.due), '[]'::jsonb)
    into v
    from u;
  return v;
end;
$$;

revoke all on function public.cal_google_claim(integer) from public, anon, authenticated;
grant execute on function public.cal_google_claim(integer) to service_role;

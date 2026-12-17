-- Перенесено из портала Base40 (db/migrations/2026-12-07_trainer_day_admins.sql) — функции клуба и
-- приложения для LadyFitPro (решение владельца 2026-12-17). Текст — как в Base40.

-- Тренер в приложении: администратор — в каждом рабочем дне «Моего
-- расписания» (решение владельца 2026-12-07). Вместо плашки «Администратор
-- сегодня» под студией (trainer_studio_admins_today, 2026-11-15; функция
-- остаётся, приложение её больше не зовёт) — под датой дня в «Моём
-- расписании» тренера: кто в этот день администратор в студии его занятий,
-- нажатие — Telegram администратора.
--
-- admin_shifts читают только сотрудники с разделом «Сотрудники», тренер в
-- приложении — клиент: RPC security definer. Отвечает только тренеру
-- (app_trainer_of) и только про дни и пакетные студии, где у него есть
-- неотменённое занятие (день — по Тбилиси, как у графика); чужие дни и
-- студии — нет. Не больше 60 дней за вызов. Не тренер — пусто.

create or replace function public.trainer_day_admins(p_days date[])
returns table (
  shift_date date,
  studio_id uuid,
  trainer_id uuid,
  full_name text,
  photo_url text,
  telegram text,
  translations jsonb
)
language sql
stable
security definer
set search_path = public
as $$
  with me as (
    select public.app_trainer_of(auth.uid()) as trainer_id
  ),
  days as (
    select distinct d
      from unnest(coalesce(p_days, '{}'::date[])) with ordinality as u(d, n)
     where n <= 60 and d is not null
  ),
  work as (
    select distinct (e.starts_at at time zone 'Asia/Tbilisi')::date as day, e.studio_id
      from me
      join public.schedule_entry_trainers et on et.trainer_id = me.trainer_id
      join public.schedule_entries e on e.id = et.entry_id and e.cancelled_at is null
     where me.trainer_id is not null
       and (e.starts_at at time zone 'Asia/Tbilisi')::date in (select d from days)
  )
  select s.shift_date, s.studio_id, t.id, t.full_name, t.photo_url,
         nullif(btrim(t.telegram), ''), t.translations
    from work w
    join public.admin_shifts s on s.studio_id = w.studio_id and s.shift_date = w.day
    join public.studios st on st.id = s.studio_id and st.format = 'packages'
    join public.trainers t on t.id = s.trainer_id
   order by s.shift_date, s.studio_id, t.full_name, t.id
$$;

revoke all on function public.trainer_day_admins(date[]) from public, anon;
grant execute on function public.trainer_day_admins(date[]) to authenticated, service_role;

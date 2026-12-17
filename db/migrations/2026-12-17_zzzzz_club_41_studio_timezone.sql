-- Часовой пояс клуба (решение владельца 2026-12-17, российская сеть).
--
-- В портале Base40 «сегодня», даты занятий, тихие часы пушей и сроки
-- считались по Тбилиси. В России клубы в разных поясах (Калининград —
-- Владивосток), поэтому у клуба — свой пояс `studios.timezone` (IANA, по
-- умолчанию Europe/Moscow; выбор — «Управление» → «Клубы»). Всё клубное
-- считается по поясу клуба:
--   studio_tz(клуб)     — пояс клуба (нет клуба — network_tz()),
--   studio_today(клуб)  — «сегодня» в клубе,
--   client_user_tz(uid) — пояс клуба первой карточки клиента (приложение,
--                         NPS-опросы — там, где клуба у события нет),
--   network_tz()        — пояс сети (Москва): периоды выплат, итоги без клуба.
-- Триггерные пуши: тихие часы (22:00–09:00), час ежедневных и «сегодня» —
-- по местному времени клуба получателя. Функции базы знаний, «Академии» и
-- доступов (общие для сети) — как были.

alter table public.studios
  add column if not exists timezone text not null default 'Europe/Moscow';

create or replace function public.studios_timezone_check()
 returns trigger
 language plpgsql
 set search_path to 'public'
as $$
begin
  if new.timezone is null
     or not exists (select 1 from pg_catalog.pg_timezone_names z where z.name = new.timezone) then
    raise exception 'Неизвестный часовой пояс клуба: %', coalesce(new.timezone, 'пусто')
      using errcode = '22023';
  end if;
  return new;
end;
$$;

drop trigger if exists studios_timezone_check_biu on public.studios;
create trigger studios_timezone_check_biu
  before insert or update of timezone on public.studios
  for each row execute function public.studios_timezone_check();

-- Колонку читают и приложение (anon), и портал — как остальные публичные.
grant select (timezone) on public.studios to anon, authenticated;
-- Правит владелец клуба в «Клубах» (политика «studios updatable by owners»).
grant update (timezone) on public.studios to authenticated;

create or replace function public.network_tz()
 returns text
 language sql
 immutable
as $$ select 'Europe/Moscow'::text $$;

comment on function public.network_tz() is
  'Часовой пояс сети (Москва): периоды выплат и итоги без клуба.';

create or replace function public.studio_tz(p_studio uuid)
 returns text
 language sql
 stable
as $$
  select coalesce((select s.timezone from public.studios s where s.id = p_studio),
                  public.network_tz())
$$;

comment on function public.studio_tz(uuid) is
  'Часовой пояс клуба (studios.timezone); нет клуба — пояс сети.';

create or replace function public.studio_today(p_studio uuid)
 returns date
 language sql
 stable
as $$ select (now() at time zone public.studio_tz(p_studio))::date $$;

comment on function public.studio_today(uuid) is
  '«Сегодня» в часовом поясе клуба.';

create or replace function public.client_user_tz(p_user uuid)
 returns text
 language sql
 stable
 security definer
 set search_path to 'public'
as $$
  select public.studio_tz((select c.studio_id from public.clients c
                            where c.user_id = p_user
                            order by c.created_at limit 1))
$$;

comment on function public.client_user_tz(uuid) is
  'Часовой пояс клуба первой карточки клиента (учётной записи приложения).';

revoke all on function public.client_user_tz(uuid) from public, anon, authenticated;
grant execute on function public.client_user_tz(uuid) to service_role;

-- Вью «Абонементов»: просрочка платежа и истёкший срок — по дню клуба продажи.
create or replace view public.client_packages_list
  with (security_invoker = true) as
SELECT s.id,
    s.studio_id,
    s.client_id,
    s.membership_id,
    s.admin_name,
    s.trainer_id,
    s.trainer_name,
    s.sold_at,
    s.total_amount,
    s.sale_kind,
    s.comment,
    s.membership_note,
    s.created_at,
    ((((((((((((((((COALESCE(cl.last_name, ''::text) || ' '::text) || COALESCE(cl.first_name, ''::text)) || ' '::text) || COALESCE(cl.full_name, ''::text)) || ' '::text) || COALESCE(cl.phone, ''::text)) || ' '::text) || COALESCE(cl.phone2, ''::text)) || ' '::text) || COALESCE(cl.email, ''::text)) || ' '::text) || COALESCE(m.name, ''::text)) || ' '::text) || COALESCE(s.trainer_name, ''::text)) || ' '::text) || COALESCE(s.admin_name, ''::text)) AS search_text,
        CASE
            WHEN (cl.id IS NULL) THEN NULL::json
            ELSE json_build_object('id', cl.id, 'full_name', cl.full_name, 'first_name', cl.first_name, 'last_name', cl.last_name, 'phone', cl.phone, 'email', cl.email)
        END AS clients,
        CASE
            WHEN (m.id IS NULL) THEN NULL::json
            ELSE json_build_object('id', m.id, 'name', m.name, 'kind', m.kind, 'visits_count', m.visits_count, 'personal_count', m.personal_count, 'diagnostics_count', m.diagnostics_count)
        END AS memberships,
    cm.status AS membership_status,
    cm.visits_left,
    cm.personal_left,
    cm.ends_at,
    pay.payments,
    pay.paid_amount,
    pay.next_due_date,
        CASE
            WHEN ((cm.status = 'refunded'::text) OR (pay.refunded_count > 0)) THEN 'refunded'::text
            WHEN (pay.unpaid_count = 0) THEN 'paid'::text
            WHEN (pay.next_due_date < ((now() AT TIME ZONE st.timezone))::date) THEN 'overdue'::text
            WHEN (pay.next_due_date <= (((now() AT TIME ZONE st.timezone))::date + 2)) THEN 'soon'::text
            ELSE 'pending'::text
        END AS payment_state,
    cm.started_at AS membership_started_at,
    COALESCE(cm.starts_on_first_visit, false) AS starts_on_first_visit,
    s.source,
    s.promo_code,
    cm.diagnostics_left,
        CASE
            WHEN (s.onec_ref IS NOT NULL) THEN 'import'::text
            WHEN (s.source = 'mobile'::text) THEN 'mobile'::text
            ELSE 'admin'::text
        END AS added_via,
    s.seller_id,
        CASE
            WHEN (m.kind = 'personal'::text) THEN cm.personal_left
            ELSE cm.visits_left
        END AS balance_left,
        CASE
            WHEN (cm.status IS NULL) THEN NULL::text
            WHEN ((cm.status = 'active'::text) AND COALESCE(cm.starts_on_first_visit, false) AND (cm.started_at IS NULL)) THEN 'awaiting'::text
            WHEN ((cm.status = 'active'::text) AND (cm.ends_at < ((now() AT TIME ZONE st.timezone))::date)) THEN 'expired'::text
            ELSE cm.status
        END AS membership_state,
    st.name AS studio_name,
    s.transferred_from_name,
    s.transferred_at
   FROM (((((sales s
     JOIN studios st ON (((st.id = s.studio_id) AND (st.format = 'packages'::text))))
     LEFT JOIN clients cl ON ((cl.id = s.client_id)))
     LEFT JOIN memberships m ON ((m.id = s.membership_id)))
     LEFT JOIN LATERAL ( SELECT c.status,
            c.visits_left,
            c.personal_left,
            c.ends_at,
            c.started_at,
            c.starts_on_first_visit,
            c.diagnostics_left
           FROM client_memberships c
          WHERE (c.sale_id = s.id)
          ORDER BY c.created_at DESC
         LIMIT 1) cm ON (true))
     CROSS JOIN LATERAL ( SELECT
                CASE
                    WHEN (count(i.id) = 0) THEN json_build_array(json_build_object('id', NULL::unknown, 'amount', s.total_amount, 'due_date', s.sold_at, 'paid', true, 'paid_at', s.sold_at, 'payment_method', s.payment_method, 'refunded', false))
                    ELSE json_agg(json_build_object('id', i.id, 'amount', i.amount, 'due_date', i.due_date, 'paid', i.paid, 'paid_at', i.paid_at, 'payment_method', i.payment_method, 'refunded', i.refunded) ORDER BY i.due_date, i.created_at)
                END AS payments,
                CASE
                    WHEN (count(i.id) = 0) THEN s.total_amount
                    ELSE COALESCE(sum(i.amount) FILTER (WHERE i.paid), (0)::numeric)
                END AS paid_amount,
            min(i.due_date) FILTER (WHERE ((NOT i.paid) AND (NOT i.refunded))) AS next_due_date,
            count(i.id) FILTER (WHERE ((NOT i.paid) AND (NOT i.refunded))) AS unpaid_count,
            count(i.id) FILTER (WHERE i.refunded) AS refunded_count
           FROM sale_installments i
          WHERE (i.sale_id = s.id)) pay);

-- Рабочий день: «сегодня» — в поясе клуба пункта.
drop policy if exists "workday_checks staff delete today" on public.workday_checks;
-- Прежняя workday_today() остаётся (день сети); пункты клуба — workday_today_in.
create or replace function public.workday_today()
 returns date
 language sql
 stable
 set search_path to 'public'
as $function$
  select (now() at time zone public.network_tz())::date
$function$;

create or replace function public.workday_today_in(p_studio uuid)
 returns date
 language sql
 stable
 set search_path to 'public'
as $function$
  select public.studio_today(p_studio)
$function$;

comment on function public.workday_today_in(uuid) is
  '«Сегодня» рабочего дня клуба — в его часовом поясе.';

create or replace function public.workday_checks_bi()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
begin
  select studio_id into new.studio_id from public.workday_items where id = new.item_id;
  if new.studio_id is null then
    raise exception 'workday_item_not_found' using errcode = '23503';
  end if;
  new.day := coalesce(new.day, public.workday_today_in(new.studio_id));
  if new.day <> public.workday_today_in(new.studio_id) then
    raise exception 'workday_not_today' using errcode = '23514';
  end if;
  new.checked_by := auth.uid();
  new.checked_at := now();
  new.checked_by_name := (select nullif(btrim(full_name), '') from public.profiles where id = auth.uid());
  return new;
end;
$function$;

create policy "workday_checks staff delete today" on public.workday_checks for delete to authenticated
  using (studio_id = any ((select public.auth_staff_studio_ids())::uuid[])
         and day = public.workday_today_in(studio_id));

-- Смена администратора «сегодня» — по дню клуба.
create or replace function public.workday_admins_today(p_studio uuid)
 RETURNS TABLE(trainer_id uuid, full_name text, photo_url text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not (p_studio = any (public.auth_staff_studio_ids())) then
    raise exception 'workday_forbidden' using errcode = '42501';
  end if;
  return query
    select t.id, t.full_name, t.photo_url
      from public.admin_shifts s
      join public.trainers t on t.id = s.trainer_id
     where s.studio_id = p_studio
       and s.shift_date = public.workday_today_in(p_studio)
     order by t.full_name, t.id;
end;
$function$;

create or replace function public.trainer_studio_admins_today(p_studio uuid)
 RETURNS TABLE(trainer_id uuid, full_name text, photo_url text, telegram text, translations jsonb)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select t.id, t.full_name, t.photo_url, nullif(btrim(t.telegram), ''), t.translations
    from public.admin_shifts s
    join public.trainers t on t.id = s.trainer_id
    join public.studios st on st.id = s.studio_id and st.format = 'packages'
   where s.studio_id = p_studio
     and s.shift_date = public.workday_today_in(p_studio)
     and public.app_trainer_of(auth.uid()) is not null
   order by t.full_name, t.id
$function$;

-- Пуши: пояс — новым последним параметром (у старых вызовов — Москва).
drop function if exists public.push_trigger_reminder_at(timestamp with time zone, integer);
drop function if exists public.push_trigger_when(timestamp with time zone, text, timestamp with time zone);

create or replace function public.push_trigger_reminder_at(p_starts timestamp with time zone, p_hours integer, p_tz text DEFAULT 'Europe/Moscow'::text)
 RETURNS timestamp with time zone
 LANGUAGE sql
 IMMUTABLE
AS $function$
  with x as (
    select ((p_starts - make_interval(hours => p_hours)) at time zone p_tz) as l
  )
  select case
           when extract(hour from l) >= 22 then
             (l::date + time '21:00') at time zone p_tz
           when extract(hour from l) < 9 then
             case
               when ((l::date + time '09:00') at time zone p_tz) <= p_starts - interval '30 minutes'
                 then (l::date + time '09:00') at time zone p_tz
               else ((l::date - 1) + time '21:00') at time zone p_tz
             end
           else l at time zone p_tz
         end
    from x
$function$;

create or replace function public.push_trigger_when(p_ts timestamp with time zone, p_lang text, p_now timestamp with time zone DEFAULT now(), p_tz text DEFAULT 'Europe/Moscow'::text)
 RETURNS text
 LANGUAGE sql
 STABLE
AS $function$
  with x as (
    select (p_ts at time zone p_tz) as l,
           (p_now at time zone p_tz)::date as today
  )
  select case
           when l::date = today then
             case p_lang when 'en' then 'today at ' when 'ka' then 'დღეს ' else 'сегодня в ' end
           when l::date = today + 1 then
             case p_lang when 'en' then 'tomorrow at ' when 'ka' then 'ხვალ ' else 'завтра в ' end
           else
             to_char(l, 'DD.MM')
             || case p_lang when 'en' then ' at ' when 'ka' then ', ' else ' в ' end
         end
         || to_char(l, 'HH24:MI')
         || case when p_lang = 'ka' then '-ზე' else '' end
    from x
$function$;

create or replace function public.push_trigger_vars(p_client uuid, p_studio uuid, p_entry uuid DEFAULT NULL::uuid, p_membership uuid DEFAULT NULL::uuid, p_date date DEFAULT NULL::date, p_extra jsonb DEFAULT '{}'::jsonb, p_now timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_tz text := public.studio_tz(p_studio);
  v_name text;
  v_studio record;
  v_entry record;
  v_trainer record;
  v_membership record;
  v_out jsonb := '{}'::jsonb;
  v jsonb;
  l text;
begin
  select coalesce(
           nullif(btrim(c.first_name), ''),
           nullif(split_part(btrim(c.full_name), ' ', 2), ''),
           nullif(btrim(c.full_name), ''),
           '')
    into v_name
    from public.clients c where c.id = p_client;

  select s.name, s.translations into v_studio from public.studios s where s.id = p_studio;

  if p_entry is not null then
    select e.starts_at, e.kind, e.title, w.name as workout_name, w.translations as workout_tr
      into v_entry
      from public.schedule_entries e
      left join public.workouts w on w.id = e.workout_id
     where e.id = p_entry;
    -- На замене — заменяющий (он и есть тренер занятия).
    select t.full_name, t.translations into v_trainer
      from public.trainers t
     where t.id = coalesce(
       (select su.trainer_id from public.schedule_entry_substitutions su
         where su.entry_id = p_entry order by su.created_at desc limit 1),
       (select et.trainer_id from public.schedule_entry_trainers et
          join public.trainers tt on tt.id = et.trainer_id
         where et.entry_id = p_entry order by tt.full_name limit 1)
     );
  end if;

  if p_membership is not null then
    select m.name, m.translations into v_membership from public.memberships m where m.id = p_membership;
  end if;

  foreach l in array array['ru', 'en', 'ka'] loop
    v := jsonb_build_object(
      'name', coalesce(v_name, ''),
      'club', public.push_tr(v_studio.translations, 'name', l, v_studio.name)
    );
    if p_entry is not null then
      v := v || jsonb_build_object(
        'class', case
                   when v_entry.kind = 'personal' then
                     case l when 'en' then 'Personal training' when 'ka' then 'პერსონალური ვარჯიში'
                            else 'Персональная тренировка' end
                   -- 2026-10-15_zz_diagnostics_client_requests.sql (идёт по имени позже).
                   when v_entry.kind = 'diagnostic' then
                     case l when 'en' then 'Body diagnostics' when 'ka' then 'სხეულის დიაგნოსტიკა'
                            else 'Диагностика тела' end
                   else public.push_tr(v_entry.workout_tr, 'name', l,
                                       coalesce(v_entry.workout_name, v_entry.title, ''))
                 end,
        'when', public.push_trigger_when(v_entry.starts_at, l, p_now, v_tz),
        'date', to_char(v_entry.starts_at at time zone v_tz, 'DD.MM'),
        'time', to_char(v_entry.starts_at at time zone v_tz, 'HH24:MI'),
        'trainer', public.push_tr(v_trainer.translations, 'full_name', l, v_trainer.full_name)
      );
    end if;
    if p_membership is not null then
      v := v || jsonb_build_object(
        'membership', public.push_tr(v_membership.translations, 'name', l, v_membership.name));
    end if;
    if p_date is not null then
      v := v || jsonb_build_object('date', to_char(p_date, 'DD.MM'));
    end if;
    v_out := v_out || jsonb_build_object(l, v || coalesce(p_extra, '{}'::jsonb));
  end loop;
  return v_out;
end;
$function$;

create or replace function public.push_triggers_run(p_now timestamp with time zone DEFAULT now())
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  t public.push_triggers;
  r record;
  v_sent integer := 0;
  -- День и час — местные, по часовому поясу клуба (lz.lt в выборках).
  -- Ночью (22:00–09:00 по клубу) не шлём необязательное — уйдёт утром,
  -- ежедневные — с send_hour по клубу.
  v_send_hour integer;
  v_n integer;
  v_since timestamptz;
begin
  -- Два сервера при выкатке: второй просто пропускает проход.
  if not pg_try_advisory_xact_lock(hashtext('push_triggers_run')) then
    return 0;
  end if;

  delete from public.push_trigger_log where created_at < p_now - interval '400 days';

  for t in
    select * from public.push_triggers pt
     where pt.enabled
       and exists (select 1 from public.studios s where s.format = pt.format)
     order by pt.format, pt.key
  loop
    v_send_hour := coalesce((t.params ->> 'send_hour')::integer, 11);

    case t.key

    -- Напоминание о занятии за N часов (ночное — утром или накануне вечером).
    -- Записавшимся позже момента напоминания не шлём: они только что записались.
    when 'class_reminder' then
      v_n := coalesce((t.params ->> 'hours')::integer, 3);
      for r in
        select distinct on (u.user_id, b.entry_id)
               u.user_id, u.client_id, e.studio_id, b.entry_id
          from public.schedule_bookings b
          join public.schedule_entries e on e.id = b.entry_id
          join public.studios s on s.id = e.studio_id and s.format = t.format
          left join public.clients c on c.id = b.client_id
          cross join lateral (
            select coalesce(b.user_id, c.user_id) as user_id,
                   coalesce(c.id, (select c2.id from public.clients c2
                                    where c2.user_id = b.user_id order by c2.created_at limit 1)) as client_id
          ) u
         where b.status = 'booked'
           and e.cancelled_at is null
           and coalesce(e.kind, 'group') in ('group', 'personal', 'diagnostic')
           and e.starts_at > p_now
           and e.starts_at <= p_now + make_interval(hours => v_n + 13)
           and public.push_trigger_reminder_at(e.starts_at, v_n, s.timezone) <= p_now
           and coalesce(b.booked_at, b.created_at) <= public.push_trigger_reminder_at(e.starts_at, v_n, s.timezone)
           and u.user_id is not null
           and not exists (
             select 1 from public.push_trigger_log lg
              where lg.trigger_key = t.key and lg.user_id = u.user_id and lg.ref = b.entry_id::text
           )
         order by u.user_id, b.entry_id
         limit 500
      loop
        if public.push_trigger_send(t, r.user_id, r.studio_id, r.entry_id::text,
             public.push_trigger_vars(r.client_id, r.studio_id, r.entry_id, null, null, '{}', p_now)) then
          v_sent := v_sent + 1;
        end if;
      end loop;

    -- Записал не сам клиент (администратор в админке).
    when 'booked_for_client' then
      v_since := greatest(t.active_since, p_now - interval '6 hours');
      for r in
        select distinct on (u.user_id, b.entry_id)
               u.user_id, u.client_id, e.studio_id, b.entry_id, x.ref
          from public.schedule_bookings b
          join public.schedule_entries e on e.id = b.entry_id
          join public.studios s on s.id = e.studio_id and s.format = t.format
          left join public.clients c on c.id = b.client_id
          cross join lateral (
            select coalesce(b.user_id, c.user_id) as user_id,
                   coalesce(c.id, (select c2.id from public.clients c2
                                    where c2.user_id = b.user_id order by c2.created_at limit 1)) as client_id
          ) u
          cross join lateral (
            select b.id::text || ':' || floor(extract(epoch from b.booked_at))::bigint::text as ref
          ) x
         where b.status = 'booked'
           and b.booked_at >= v_since
           and b.booked_at <= p_now
           and b.booked_by is not null
           and b.booked_by is distinct from u.user_id
           and e.cancelled_at is null
           and e.starts_at > p_now
           and u.user_id is not null
           and not exists (
             select 1 from public.push_trigger_log lg
              where lg.trigger_key = t.key and lg.user_id = u.user_id and lg.ref = x.ref
           )
         order by u.user_id, b.entry_id, b.booked_at desc
         limit 500
      loop
        if public.push_trigger_send(t, r.user_id, r.studio_id, r.ref,
             public.push_trigger_vars(r.client_id, r.studio_id, r.entry_id, null, null, '{}', p_now)) then
          v_sent := v_sent + 1;
        end if;
      end loop;

    -- Клуб отменил занятие: записи переведены в «Отменено» тем же
    -- cancel_schedule_entry (cancelled_at записи = cancelled_at занятия).
    when 'class_cancelled' then
      v_since := greatest(t.active_since, p_now - interval '24 hours');
      for r in
        select distinct on (u.user_id, b.entry_id)
               u.user_id, u.client_id, e.studio_id, b.entry_id, x.ref
          from public.schedule_entries e
          join public.studios s on s.id = e.studio_id and s.format = t.format
          join public.schedule_bookings b on b.entry_id = e.id
          left join public.clients c on c.id = b.client_id
          cross join lateral (
            select coalesce(b.user_id, c.user_id) as user_id,
                   coalesce(c.id, (select c2.id from public.clients c2
                                    where c2.user_id = b.user_id order by c2.created_at limit 1)) as client_id
          ) u
          cross join lateral (
            select b.entry_id::text || ':' || floor(extract(epoch from e.cancelled_at))::bigint::text as ref
          ) x
         where e.cancelled_at >= v_since
           and e.cancelled_at <= p_now
           and e.starts_at > p_now
           and b.status = 'cancelled'
           and b.cancelled_at = e.cancelled_at
           and u.user_id is not null
           and not exists (
             select 1 from public.push_trigger_log lg
              where lg.trigger_key = t.key and lg.user_id = u.user_id and lg.ref = x.ref
           )
         order by u.user_id, b.entry_id
         limit 500
      loop
        if public.push_trigger_send(t, r.user_id, r.studio_id, r.ref,
             public.push_trigger_vars(r.client_id, r.studio_id, r.entry_id, null, null, '{}', p_now)) then
          v_sent := v_sent + 1;
        end if;
      end loop;

    -- Замена тренера — тем, кто записался до замены.
    when 'trainer_substitution' then
      v_since := greatest(t.active_since, p_now - interval '24 hours');
      for r in
        select distinct on (u.user_id, b.entry_id)
               u.user_id, u.client_id, e.studio_id, b.entry_id, x.ref
          from public.schedule_entry_substitutions su
          join public.schedule_entries e on e.id = su.entry_id
          join public.studios s on s.id = e.studio_id and s.format = t.format
          join public.schedule_bookings b on b.entry_id = e.id
          left join public.clients c on c.id = b.client_id
          cross join lateral (
            select coalesce(b.user_id, c.user_id) as user_id,
                   coalesce(c.id, (select c2.id from public.clients c2
                                    where c2.user_id = b.user_id order by c2.created_at limit 1)) as client_id
          ) u
          cross join lateral (select b.entry_id::text || ':' || su.trainer_id::text as ref) x
         where su.created_at >= v_since
           and su.created_at <= p_now
           and e.cancelled_at is null
           and e.starts_at > p_now
           and b.status = 'booked'
           and coalesce(b.booked_at, b.created_at) < su.created_at
           and u.user_id is not null
           and not exists (
             select 1 from public.push_trigger_log lg
              where lg.trigger_key = t.key and lg.user_id = u.user_id and lg.ref = x.ref
           )
         order by u.user_id, b.entry_id, su.created_at desc
         limit 500
      loop
        if public.push_trigger_send(t, r.user_id, r.studio_id, r.ref,
             public.push_trigger_vars(r.client_id, r.studio_id, r.entry_id, null, null, '{}', p_now)) then
          v_sent := v_sent + 1;
        end if;
      end loop;

    -- Абонемент по продаже (в админке или в приложении) выдан.
    when 'membership_activated' then
      v_since := greatest(t.active_since, p_now - interval '24 hours');
      for r in
        select distinct on (c.user_id, cm.id)
               c.user_id, c.id as client_id, cm.studio_id, cm.id as cm_id, cm.membership_id
          from public.client_memberships cm
          join public.clients c on c.id = cm.client_id
          join public.studios s on s.id = cm.studio_id and s.format = t.format
         where cm.sale_id is not null
           and cm.created_at >= v_since
           and cm.created_at <= p_now
           and cm.status in ('active', 'pending')
           and c.user_id is not null
           and not exists (
             select 1 from public.push_trigger_log lg
              where lg.trigger_key = t.key and lg.user_id = c.user_id and lg.ref = cm.id::text
           )
         order by c.user_id, cm.id
         limit 500
      loop
        if public.push_trigger_send(t, r.user_id, r.studio_id, r.cm_id::text,
             public.push_trigger_vars(r.client_id, r.studio_id, null, r.membership_id, null, '{}', p_now)) then
          v_sent := v_sent + 1;
        end if;
      end loop;

    -- Срок абонемента кончается через N дней, продления нет (ни ждущего, ни
    -- автопродления). Пробный — не в счёт.
    when 'membership_expiring' then
      v_n := coalesce((t.params ->> 'days')::integer, 3);
      for r in
        select distinct on (c.user_id, cm.id)
               c.user_id, c.id as client_id, cm.studio_id, cm.id as cm_id, cm.membership_id, cm.ends_at,
               (lz.lt)::date as l_today
          from public.client_memberships cm
          join public.clients c on c.id = cm.client_id
          join public.studios s on s.id = cm.studio_id and s.format = t.format
          cross join lateral (select p_now at time zone s.timezone as lt) lz
          join public.memberships m on m.id = cm.membership_id
         where cm.status = 'active'
           and extract(hour from lz.lt) >= v_send_hour and extract(hour from lz.lt) < 22
           and cm.ends_at between (lz.lt)::date and (lz.lt)::date + v_n
           and not coalesce(cm.auto_renew, false)
           and coalesce(m.kind, 'package') <> 'trial'
           and c.user_id is not null
           and not exists (
             select 1 from public.client_memberships nx
              where nx.client_id = cm.client_id
                and nx.id <> cm.id
                and coalesce(nx.balance_kind, 'group') = coalesce(cm.balance_kind, 'group')
                and nx.status in ('pending', 'active', 'frozen')
                and (nx.status = 'pending' or nx.ends_at is null or nx.ends_at > cm.ends_at)
           )
           and not exists (
             select 1 from public.push_trigger_log lg
              where lg.trigger_key = t.key and lg.user_id = c.user_id and lg.ref = cm.id::text
           )
         order by c.user_id, cm.id
         limit 500
      loop
        if public.push_trigger_send(t, r.user_id, r.studio_id, r.cm_id::text,
             public.push_trigger_vars(r.client_id, r.studio_id, null, r.membership_id, r.ends_at,
               jsonb_build_object('days', (r.ends_at - r.l_today)::text), p_now)) then
          v_sent := v_sent + 1;
        end if;
      end loop;

    -- Срок абонемента вышел 1–3 дня назад, другого действующего нет.
    when 'membership_ended' then
      for r in
        select distinct on (c.user_id, cm.id)
               c.user_id, c.id as client_id, cm.studio_id, cm.id as cm_id, cm.membership_id, cm.ends_at
          from public.client_memberships cm
          join public.clients c on c.id = cm.client_id
          join public.studios s on s.id = cm.studio_id and s.format = t.format
          cross join lateral (select p_now at time zone s.timezone as lt) lz
          join public.memberships m on m.id = cm.membership_id
         where cm.status in ('active', 'expired')
           and extract(hour from lz.lt) >= v_send_hour and extract(hour from lz.lt) < 22
           and cm.ends_at between (lz.lt)::date - 3 and (lz.lt)::date - 1
           -- Закончился по сроку: отхоженный (остаток 0) — не «срок вышел».
           and coalesce(case when cm.balance_kind = 'personal' then cm.personal_left else cm.visits_left end, 1) > 0
           and cm.ends_at >= (t.active_since at time zone s.timezone)::date - 1
           and coalesce(m.kind, 'package') <> 'trial'
           and c.user_id is not null
           and not exists (
             select 1 from public.client_memberships nx
              where nx.client_id = cm.client_id
                and nx.id <> cm.id
                and coalesce(nx.balance_kind, 'group') = coalesce(cm.balance_kind, 'group')
                and nx.status in ('pending', 'active', 'frozen')
           )
           -- О закончившихся тренировках уже сказали.
           and not exists (
             select 1 from public.push_trigger_log lg
              where lg.trigger_key in (t.key, 'visits_exhausted')
                and lg.user_id = c.user_id and lg.ref = cm.id::text
           )
         order by c.user_id, cm.id
         limit 500
      loop
        if public.push_trigger_send(t, r.user_id, r.studio_id, r.cm_id::text,
             public.push_trigger_vars(r.client_id, r.studio_id, null, r.membership_id, r.ends_at, '{}', p_now)) then
          v_sent := v_sent + 1;
        end if;
      end loop;

    -- Пакетные: после списания осталось N тренировок или меньше (не ноль).
    when 'visits_low', 'visits_exhausted' then
      v_n := coalesce((t.params ->> 'left')::integer, 2);
      v_since := greatest(t.active_since, p_now - interval '3 days');
      for r in
        select distinct on (c.user_id, cm.id)
               c.user_id, c.id as client_id, cm.studio_id, cm.id as cm_id, cm.membership_id,
               case when cm.balance_kind = 'personal' then cm.personal_left else cm.visits_left end as balance
          from public.client_memberships cm
          join public.clients c on c.id = cm.client_id
          join public.studios s on s.id = cm.studio_id and s.format = t.format
          cross join lateral (select p_now at time zone s.timezone as lt) lz
          join public.memberships m on m.id = cm.membership_id
         -- Пробное и разовое посещение (2026-10-15_zz_packages_single_visit.sql) — не в счёт.
         where coalesce(m.kind, 'package') not in ('trial', 'single')
           and extract(hour from lz.lt) >= 9 and extract(hour from lz.lt) < 22
           and c.user_id is not null
           and case when t.key = 'visits_low'
                    then cm.status = 'active'
                         and (case when cm.balance_kind = 'personal' then cm.personal_left else cm.visits_left end)
                             between 1 and v_n
                         -- У абонемента переноса количества в номенклатуре нет.
                         and (m.kind = 'carryover'
                              or (case when cm.balance_kind = 'personal' then cm.personal_left else cm.visits_left end)
                                 < coalesce(case when cm.balance_kind = 'personal' then m.personal_count else m.visits_count end, 0))
                    else cm.status in ('active', 'expired')
                         and (case when cm.balance_kind = 'personal' then cm.personal_left else cm.visits_left end) = 0
               end
           -- Тренировка списана недавно (после включения триггера).
           and exists (
             select 1 from public.schedule_bookings b
               join public.schedule_entries e on e.id = b.entry_id
              where b.charged_membership_id = cm.id
                and b.status in ('attended', 'no_show')
                and coalesce(b.charged_balance, '') <> 'diagnostic'
                and e.starts_at >= v_since
                and e.starts_at <= p_now
           )
           -- Продление уже куплено.
           and not exists (
             select 1 from public.client_memberships nx
              where nx.client_id = cm.client_id
                and nx.id <> cm.id
                and coalesce(nx.balance_kind, 'group') = coalesce(cm.balance_kind, 'group')
                and nx.status in ('pending', 'active', 'frozen')
           )
           and not exists (
             select 1 from public.push_trigger_log lg
              where lg.trigger_key = t.key and lg.user_id = c.user_id and lg.ref = cm.id::text
           )
         order by c.user_id, cm.id
         limit 500
      loop
        if public.push_trigger_send(t, r.user_id, r.studio_id, r.cm_id::text,
             public.push_trigger_vars(r.client_id, r.studio_id, null, r.membership_id, null,
               jsonb_build_object('left', r.balance::text), p_now)) then
          v_sent := v_sent + 1;
        end if;
      end loop;

    -- Через N часов после пробной тренировки, если абонемент ещё не купили.
    -- Окно — 48 часов после момента отправки (ночь его не съедает).
    when 'trial_followup' then
      v_n := coalesce((t.params ->> 'hours')::integer, 3);
      v_since := greatest(t.active_since, p_now - make_interval(hours => v_n + 48));
      for r in
        select distinct on (u.user_id, cm.id)
               u.user_id, cm.client_id, e.studio_id, cm.id as cm_id
          from public.schedule_bookings b
          join public.client_memberships cm on cm.id = b.charged_membership_id
          join public.memberships m on m.id = cm.membership_id and m.kind = 'trial'
          join public.schedule_entries e on e.id = b.entry_id
          join public.studios s on s.id = e.studio_id and s.format = t.format
          cross join lateral (select p_now at time zone s.timezone as lt) lz
          join public.clients c on c.id = cm.client_id
          cross join lateral (select coalesce(b.user_id, c.user_id) as user_id) u
         where b.status = 'attended'
           and extract(hour from lz.lt) >= 9 and extract(hour from lz.lt) < 22
           and coalesce(e.ends_at, e.starts_at + interval '1 hour') >= v_since
           and coalesce(e.ends_at, e.starts_at + interval '1 hour') + make_interval(hours => v_n) <= p_now
           and u.user_id is not null
           and not exists (
             select 1 from public.client_memberships nx
               join public.memberships nm on nm.id = nx.membership_id
              where nx.client_id = cm.client_id
                and nx.id <> cm.id
                and coalesce(nm.kind, 'package') <> 'trial'
                and nx.created_at > cm.created_at
           )
           and not exists (
             select 1 from public.push_trigger_log lg
              where lg.trigger_key = t.key and lg.user_id = u.user_id and lg.ref = cm.id::text
           )
         order by u.user_id, cm.id
         limit 500
      loop
        if public.push_trigger_send(t, r.user_id, r.studio_id, r.cm_id::text,
             public.push_trigger_vars(r.client_id, r.studio_id, null, null, null, '{}', p_now)) then
          v_sent := v_sent + 1;
        end if;
      end loop;

    -- Через N часов после посещения — оценить тренера (раз на тренера, пока
    -- клиент его не оценил). Окно — как у пробной.
    when 'rate_trainer' then
      v_n := coalesce((t.params ->> 'hours')::integer, 2);
      v_since := greatest(t.active_since, p_now - make_interval(hours => v_n + 48));
      for r in
        select distinct on (u.user_id, tr.trainer_id)
               u.user_id, u.client_id, e.studio_id, b.entry_id, tr.trainer_id
          from public.schedule_bookings b
          join public.schedule_entries e on e.id = b.entry_id
          join public.studios s on s.id = e.studio_id and s.format = t.format
          cross join lateral (select p_now at time zone s.timezone as lt) lz
          left join public.clients c on c.id = b.client_id
          cross join lateral (
            select coalesce(b.user_id, c.user_id) as user_id,
                   coalesce(c.id, (select c2.id from public.clients c2
                                    where c2.user_id = b.user_id order by c2.created_at limit 1)) as client_id
          ) u
          cross join lateral (
            select coalesce(
              (select su.trainer_id from public.schedule_entry_substitutions su
                where su.entry_id = e.id order by su.created_at desc limit 1),
              (select et.trainer_id from public.schedule_entry_trainers et
                 join public.trainers tt on tt.id = et.trainer_id
                where et.entry_id = e.id order by tt.full_name limit 1)
            ) as trainer_id
          ) tr
          join public.trainers trn on trn.id = tr.trainer_id
         where b.status = 'attended'
           and extract(hour from lz.lt) >= 9 and extract(hour from lz.lt) < 22
           and coalesce(trn.role, 'trainer') in ('trainer', 'masseur')
           and coalesce(e.ends_at, e.starts_at + interval '1 hour') >= v_since
           and coalesce(e.ends_at, e.starts_at + interval '1 hour') + make_interval(hours => v_n) <= p_now
           and u.user_id is not null
           and not exists (
             select 1 from public.trainer_reviews rv
              where rv.trainer_id = tr.trainer_id and rv.user_id = u.user_id
           )
           and not exists (
             select 1 from public.push_trigger_log lg
              where lg.trigger_key = t.key and lg.user_id = u.user_id and lg.ref = tr.trainer_id::text
           )
         order by u.user_id, tr.trainer_id, e.starts_at desc
         limit 500
      loop
        if public.push_trigger_send(t, r.user_id, r.studio_id, r.trainer_id::text,
             public.push_trigger_vars(r.client_id, r.studio_id, r.entry_id, null, null, '{}', p_now)) then
          v_sent := v_sent + 1;
        end if;
      end loop;

    -- Платёж по рассрочке через N дней (0 — в день платежа) или просрочен
    -- на N дней (неделю после — не напоминаем).
    when 'installment_due', 'installment_overdue' then
      v_n := coalesce((t.params ->> 'days')::integer, 1);
      for r in
        select distinct on (c.user_id, i.id)
               c.user_id, c.id as client_id, sa.studio_id, i.id as installment_id,
               sa.membership_id, i.due_date, i.amount
          from public.sale_installments i
          join public.sales sa on sa.id = i.sale_id
          join public.clients c on c.id = sa.client_id
          join public.studios s on s.id = sa.studio_id and s.format = t.format
          cross join lateral (select p_now at time zone s.timezone as lt) lz
         where not i.paid
           and extract(hour from lz.lt) >= v_send_hour and extract(hour from lz.lt) < 22
           and not coalesce(i.refunded, false)
           and c.user_id is not null
           and case when t.key = 'installment_due'
                    then i.due_date between (lz.lt)::date and (lz.lt)::date + v_n
                    else i.due_date between (lz.lt)::date - v_n - 7 and (lz.lt)::date - greatest(v_n, 1)
               end
           and not exists (
             select 1 from public.push_trigger_log lg
              where lg.trigger_key = t.key and lg.user_id = c.user_id and lg.ref = i.id::text
           )
         order by c.user_id, i.id
         limit 500
      loop
        if public.push_trigger_send(t, r.user_id, r.studio_id, r.installment_id::text,
             public.push_trigger_vars(r.client_id, r.studio_id, null, r.membership_id, r.due_date,
               jsonb_build_object('amount', trim_scale(r.amount)::text), p_now)) then
          v_sent := v_sent + 1;
        end if;
      end loop;

    -- С действующим абонементом, но без посещений N дней (неделю после — не
    -- пишем) и без будущих записей — в клубах формата триггера. Диагностика
    -- тела — не тренировка.
    when 'no_visits' then
      v_n := coalesce((t.params ->> 'days')::integer, 14);
      for r in
        with live as (
          select distinct on (c.user_id)
                 c.user_id, c.id as client_id, c.studio_id, (lz.lt)::date as l_today
            from public.client_memberships cm
            join public.clients c on c.id = cm.client_id
            join public.studios s on s.id = c.studio_id and s.format = t.format
            cross join lateral (select p_now at time zone s.timezone as lt) lz
           where cm.status = 'active'
             and extract(hour from lz.lt) >= v_send_hour and extract(hour from lz.lt) < 22
             and c.user_id is not null
           order by c.user_id, c.created_at
        ),
        -- Последнее посещение. Записи раньше окна не нужны: если последнее
        -- посещение раньше окна, клиент и так не подходит.
        visits as (
          select coalesce(b.user_id, bc.user_id) as user_id,
                 max((e.starts_at at time zone es.timezone)::date) as visit_date
            from public.schedule_bookings b
            join public.schedule_entries e on e.id = b.entry_id
            join public.studios es on es.id = e.studio_id and es.format = t.format
            left join public.clients bc on bc.id = b.client_id
           where b.status = 'attended'
             and coalesce(e.kind, 'group') <> 'diagnostic'
             and e.starts_at >= p_now - make_interval(days => v_n + 9)
           group by 1
        )
        select live.user_id, live.client_id, live.studio_id, v.visit_date, live.l_today,
               v.visit_date::text || ':' || t.format as ref
          from live
          join visits v on v.user_id = live.user_id
         where v.visit_date between live.l_today - v_n - 7 and live.l_today - v_n
           -- Уже писали (прежний ref — без формата).
           and not exists (
             select 1 from public.push_trigger_log lg
              where lg.trigger_key = t.key and lg.user_id = live.user_id
                and lg.ref in (v.visit_date::text || ':' || t.format, v.visit_date::text)
           )
           and not exists (
             select 1 from public.schedule_bookings b
               join public.schedule_entries e on e.id = b.entry_id
               join public.studios es on es.id = e.studio_id and es.format = t.format
               left join public.clients bc on bc.id = b.client_id
              where b.status = 'booked'
                and e.starts_at > p_now
                and e.cancelled_at is null
                and coalesce(b.user_id, bc.user_id) = live.user_id
           )
         order by live.user_id
         limit 500
      loop
        if public.push_trigger_send(t, r.user_id, r.studio_id, r.ref,
             public.push_trigger_vars(r.client_id, r.studio_id, null, null, r.visit_date,
               jsonb_build_object('days', (r.l_today - r.visit_date)::text), p_now)) then
          v_sent := v_sent + 1;
        end if;
      end loop;

    -- День рождения: карточка клиента или анкета приложения. Раз в год в
    -- каждом приложении (прежний ref — год без формата).
    when 'birthday' then
      for r in
        select distinct on (c.user_id)
               c.user_id, c.id as client_id, c.studio_id,
               extract(year from lz.lt)::integer::text as l_year
          from public.clients c
          join public.studios s on s.id = c.studio_id and s.format = t.format
          cross join lateral (select p_now at time zone s.timezone as lt) lz
          left join public.member_profiles mp on mp.user_id = c.user_id
         where c.user_id is not null
           and extract(hour from lz.lt) >= v_send_hour and extract(hour from lz.lt) < 22
           and to_char(coalesce(c.birthday, mp.birth_date), 'MM-DD') = to_char(lz.lt, 'MM-DD')
           and not exists (
             select 1 from public.push_trigger_log lg
              where lg.trigger_key = t.key and lg.user_id = c.user_id
                and lg.ref in (extract(year from lz.lt)::integer::text || ':' || t.format,
                             extract(year from lz.lt)::integer::text)
           )
         order by c.user_id, c.created_at
         limit 500
      loop
        if public.push_trigger_send(t, r.user_id, r.studio_id, r.l_year || ':' || t.format,
             public.push_trigger_vars(r.client_id, r.studio_id, null, null, null, '{}', p_now)) then
          v_sent := v_sent + 1;
        end if;
      end loop;

    else
      null;
    end case;
  end loop;

  return v_sent;
end;
$function$;

create or replace function public.admin_my_shifts(p_days integer DEFAULT 60)
 RETURNS TABLE(shift_date date, studio_id uuid, colleagues jsonb)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select a.shift_date, a.studio_id,
         coalesce((
           select jsonb_agg(jsonb_build_object('full_name', t.full_name, 'photo_url', t.photo_url)
                            order by t.full_name)
             from public.admin_shifts o
             join public.trainers t on t.id = o.trainer_id
            where o.studio_id = a.studio_id and o.shift_date = a.shift_date
              and o.trainer_id <> a.trainer_id
         ), '[]'::jsonb)
    from public.admin_shifts a
    join public.studios st on st.id = a.studio_id and st.format = 'packages'
   where a.trainer_id = public.app_admin_of(auth.uid())
     and a.shift_date between public.studio_today(a.studio_id)
                          and public.studio_today(a.studio_id)
                              + least(greatest(coalesce(p_days, 60), 1), 92)
   order by a.shift_date, st.name
$function$;

create or replace function public.admin_payouts(p_shift integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_admin uuid := public.app_admin_of(auth.uid());
  v_base jsonb;
  v_from date;
  v_to date;
  v_rate numeric;
  v_percent numeric;
  v_shifts jsonb;
  v_ahead integer;
  v_payments jsonb;
begin
  if v_admin is null then
    return null;
  end if;

  v_base := public.staff_payouts_for(v_admin, p_shift);
  v_from := (v_base ->> 'period_from')::date;
  v_to := (v_base ->> 'period_to')::date;
  v_percent := (v_base ->> 'sales_percent')::numeric;

  select case when r.admin_shift_enabled then coalesce(r.admin_shift_rate, 0) end into v_rate
    from public.trainer_pay_rates r where r.trainer_id = v_admin;

  -- Смены периода в пакетных клубах: прошедшие и сегодняшняя — в начислении
  -- (как в payroll_lines_for), будущие — впереди.
  select coalesce(jsonb_agg(jsonb_build_object(
           'date', a.shift_date,
           'studio_id', a.studio_id,
           'done', a.shift_date <= public.studio_today(a.studio_id),
           'amount', case when a.shift_date <= public.studio_today(a.studio_id) then coalesce(v_rate, 0) end
         ) order by a.shift_date, st.name), '[]'::jsonb),
         count(*) filter (where a.shift_date > public.studio_today(a.studio_id))::integer
    into v_shifts, v_ahead
    from public.admin_shifts a
    join public.studios st on st.id = a.studio_id and st.format = 'packages'
   where a.trainer_id = v_admin and a.shift_date between v_from and v_to;

  v_payments := public.staff_sale_payments_json(v_admin, v_from, v_to, v_percent);

  return v_base || jsonb_build_object(
    'shift_rate', v_rate,
    'shifts', v_shifts,
    'upcoming_shifts', v_ahead,
    'forecast', (v_base ->> 'total')::numeric + v_ahead * coalesce(v_rate, 0),
    'sale_payments', v_payments
  );
end;
$function$;

create or replace function public.app_devices_client_seen()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  update public.clients c
     set app_last_seen_at = new.last_seen_at
    from public.studios s
   where c.user_id = new.user_id
     and s.id = c.studio_id
     and coalesce(s.format, 'subscription') = new.app_format
     and (c.app_last_seen_at is null
          or (c.app_last_seen_at < new.last_seen_at
              and (c.app_last_seen_at < new.last_seen_at - interval '15 minutes'
                   or (c.app_last_seen_at at time zone s.timezone)::date
                      <> (new.last_seen_at at time zone s.timezone)::date)));
  return null;
end;
$function$;

create or replace function public.app_ping(p_device_id text, p_app_format text, p_device jsonb DEFAULT '{}'::jsonb, p_screens jsonb DEFAULT '{}'::jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_now timestamptz := now();
  v_day date := (now() at time zone public.client_user_tz(auth.uid()))::date;
  v_device jsonb := case when jsonb_typeof(p_device) = 'object' then p_device else '{}'::jsonb end;
  v_prev timestamptz;
  v_new_session boolean;
  v_screens jsonb := '{}'::jsonb;
  v_key text;
  v_value jsonb;
  v_count numeric;
  v_bool_standalone boolean;
  v_bool_subscribed boolean;
  v_bool_dark boolean;
begin
  if v_uid is null then
    raise exception 'Нужен вход в приложение' using errcode = '42501';
  end if;
  if coalesce(p_device_id, '') !~ '^[A-Za-z0-9_-]{8,64}$' then
    raise exception 'Неверный id устройства' using errcode = '22023';
  end if;
  if p_app_format is null or p_app_format not in ('subscription', 'packages') then
    raise exception 'Неизвестное приложение' using errcode = '22023';
  end if;

  -- Просмотры разделов с прошлого раза: ключ — латиница, 1–1000 раз,
  -- не больше 30 разделов за раз (остальное отбрасывается).
  if jsonb_typeof(p_screens) = 'object' then
    for v_key, v_value in
      select key, value from jsonb_each(p_screens) order by key limit 30
    loop
      continue when v_key !~ '^[a-z][a-z0-9_-]{0,31}$' or jsonb_typeof(v_value) <> 'number';
      v_count := floor((v_value #>> '{}')::numeric);
      continue when v_count < 1;
      v_screens := v_screens || jsonb_build_object(v_key, least(v_count, 1000)::integer);
    end loop;
  end if;

  v_bool_standalone := case when jsonb_typeof(v_device -> 'standalone') = 'boolean'
                            then (v_device ->> 'standalone')::boolean end;
  v_bool_subscribed := case when jsonb_typeof(v_device -> 'push_subscribed') = 'boolean'
                            then (v_device ->> 'push_subscribed')::boolean end;
  v_bool_dark := case when jsonb_typeof(v_device -> 'dark_mode') = 'boolean'
                      then (v_device ->> 'dark_mode')::boolean end;

  select d.last_seen_at into v_prev
    from public.app_devices d
   where d.user_id = v_uid and d.device_id = p_device_id
   for update;
  -- Новое открытие — первый раз или после 30 минут без активности.
  v_new_session := v_prev is null or v_prev < v_now - interval '30 minutes';

  insert into public.app_devices as d (
    user_id, device_id, app_format, platform, os_name, os_version, device_model,
    browser, browser_version, app_version, standalone, push_permission,
    push_subscribed, locale, device_language, timezone, screen, dark_mode,
    user_agent, sessions_count, first_seen_at, last_seen_at
  ) values (
    v_uid,
    p_device_id,
    p_app_format,
    case when v_device ->> 'platform' in ('ios', 'android', 'other') then v_device ->> 'platform' end,
    public.app_device_text(v_device, 'os_name', 40),
    public.app_device_text(v_device, 'os_version', 40),
    public.app_device_text(v_device, 'device_model', 80),
    public.app_device_text(v_device, 'browser', 60),
    public.app_device_text(v_device, 'browser_version', 40),
    public.app_device_text(v_device, 'app_version', 20),
    v_bool_standalone,
    case when v_device ->> 'push_permission' in ('granted', 'denied', 'default', 'unsupported')
         then v_device ->> 'push_permission' end,
    v_bool_subscribed,
    case when v_device ->> 'locale' in ('en', 'ka', 'ru') then v_device ->> 'locale' end,
    public.app_device_text(v_device, 'device_language', 35),
    public.app_device_text(v_device, 'timezone', 60),
    public.app_device_text(v_device, 'screen', 40),
    v_bool_dark,
    public.app_device_text(v_device, 'user_agent', 400),
    1,
    v_now,
    v_now
  )
  on conflict (user_id, device_id) do update
    set app_format = excluded.app_format,
        platform = coalesce(excluded.platform, d.platform),
        os_name = coalesce(excluded.os_name, d.os_name),
        os_version = coalesce(excluded.os_version, d.os_version),
        device_model = coalesce(excluded.device_model, d.device_model),
        browser = coalesce(excluded.browser, d.browser),
        browser_version = coalesce(excluded.browser_version, d.browser_version),
        app_version = coalesce(excluded.app_version, d.app_version),
        standalone = coalesce(excluded.standalone, d.standalone),
        push_permission = coalesce(excluded.push_permission, d.push_permission),
        push_subscribed = coalesce(excluded.push_subscribed, d.push_subscribed),
        locale = coalesce(excluded.locale, d.locale),
        device_language = coalesce(excluded.device_language, d.device_language),
        timezone = coalesce(excluded.timezone, d.timezone),
        screen = coalesce(excluded.screen, d.screen),
        dark_mode = coalesce(excluded.dark_mode, d.dark_mode),
        user_agent = coalesce(excluded.user_agent, d.user_agent),
        sessions_count = d.sessions_count + case when v_new_session then 1 else 0 end,
        last_seen_at = v_now;

  -- День: первая активность за день — уже открытие (и в продолжение
  -- вчерашнего), дальше — каждое новое открытие; разделы складываются.
  insert into public.app_activity_days as a (user_id, day, app_format, sessions, screens, first_at, last_at)
  values (v_uid, v_day, p_app_format, 1, v_screens, v_now, v_now)
  on conflict (user_id, day, app_format) do update
    set sessions = a.sessions + case when v_new_session then 1 else 0 end,
        screens = (
          select coalesce(jsonb_object_agg(s.key, s.total), '{}'::jsonb)
            from (
              select key, sum(value::integer)::integer as total
                from (
                  select key, value from jsonb_each_text(a.screens)
                  union all
                  select key, value from jsonb_each_text(excluded.screens)
                ) both_sides
               group by key
            ) s
        ),
        last_at = v_now;

  -- Не больше 10 устройств на учётную запись, история — 400 дней.
  delete from public.app_devices
   where user_id = v_uid
     and id not in (
       select id from public.app_devices
        where user_id = v_uid
        order by last_seen_at desc
        limit 10
     );
  delete from public.app_activity_days
   where user_id = v_uid and day < v_day - 400;
end;
$function$;

create or replace function public.assistant_app_clients(p_studio_id uuid, p_order text DEFAULT 'registered'::text, p_since date DEFAULT NULL::date, p_limit integer DEFAULT 50)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_tz text := public.studio_tz(p_studio_id);
  v_scope uuid[] := public.assistant_client_scope(p_studio_id);
  v_format text;
  v_since30 date := (now() at time zone v_tz)::date - 30;
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 200);
begin
  if p_order not in ('registered', 'last_seen', 'membership_views') then
    raise exception 'Неизвестная сортировка: %', p_order using errcode = '22023';
  end if;
  select coalesce(format, 'subscription') into v_format from public.studios where id = p_studio_id;

  return coalesce((
    select jsonb_agg(to_jsonb(r) - 'sort_at' - 'sort_views'
                     order by case when p_order = 'membership_views' then r.sort_views end
                                desc nulls last,
                              r.sort_at desc nulls last, r.client_id)
      from (
        select
          c.id as client_id,
          c.studio_id,
          coalesce(nullif(trim(coalesce(c.last_name, '') || ' ' || coalesce(c.first_name, '')), ''),
                   c.full_name) as client_name,
          c.phone,
          cs.club_status,
          u.created_at as first_sign_in_at,
          u.last_sign_in_at,
          d.first_app_at,
          coalesce(c.app_last_seen_at, d.last_app_at) as last_app_at,
          coalesce(a.sessions_30d, 0) as sessions_30d,
          coalesce(a.membership_views_30d, 0) as membership_views_30d,
          coalesce(d.push_on, false) as push_on,
          case when p_order = 'registered' then u.created_at
               else coalesce(c.app_last_seen_at, d.last_app_at) end as sort_at,
          coalesce(a.membership_views_30d, 0) as sort_views
        from public.clients c
        join auth.users u on u.id = c.user_id
        left join public.clients_with_status cs on cs.id = c.id
        left join lateral (
          select min(dv.first_seen_at) as first_app_at,
                 max(dv.last_seen_at) as last_app_at,
                 bool_or(coalesce(dv.push_subscribed, false)) as push_on
            from public.app_devices dv
           where dv.user_id = c.user_id and dv.app_format = v_format
        ) d on true
        left join lateral (
          select sum(ad.sessions)::integer as sessions_30d,
                 sum(case when jsonb_typeof(ad.screens -> 'memberships') = 'number'
                          then (ad.screens ->> 'memberships')::numeric else 0 end)::integer
                   as membership_views_30d
            from public.app_activity_days ad
           where ad.user_id = c.user_id and ad.app_format = v_format and ad.day >= v_since30
        ) a on true
        where c.studio_id = any (v_scope)
          and (p_since is null
               or (p_order = 'registered' and u.created_at >= p_since::timestamp at time zone v_tz)
               or (p_order = 'last_seen'
                   and coalesce(c.app_last_seen_at, d.last_app_at) >= p_since::timestamp at time zone v_tz)
               or p_order = 'membership_views')
          and (p_order <> 'membership_views' or coalesce(a.membership_views_30d, 0) > 0)
          and (p_order <> 'last_seen' or coalesce(c.app_last_seen_at, d.last_app_at) is not null)
        order by
          case when p_order = 'membership_views' then coalesce(a.membership_views_30d, 0) end desc nulls last,
          case p_order
            when 'registered' then u.created_at
            when 'last_seen' then coalesce(c.app_last_seen_at, d.last_app_at)
            else coalesce(c.app_last_seen_at, d.last_app_at)
          end desc nulls last
        limit v_limit
      ) r
  ), '[]'::jsonb);
end;
$function$;

create or replace function public.assistant_birthdays(p_studio_id uuid, p_days integer DEFAULT 7)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_tz text := public.studio_tz(p_studio_id);
  v_scope uuid[] := public.assistant_client_scope(p_studio_id);
  v_days integer := least(greatest(coalesce(p_days, 7), 0), 60);
  v_today date := (now() at time zone v_tz)::date;
begin
  return coalesce((
    select jsonb_agg(to_jsonb(r) order by r.birthday_on, r.client_name)
      from (
        select
          c.id as client_id,
          coalesce(nullif(trim(coalesce(c.last_name, '') || ' ' || coalesce(c.first_name, '')), ''),
                   c.full_name) as client_name,
          c.phone,
          c.birthday,
          v_today + g.n as birthday_on,
          extract(year from age(v_today + g.n, c.birthday))::integer as turns,
          cs.club_status
        from generate_series(0, v_days) as g(n)
        join public.clients c
          on c.birthday is not null
         and to_char(c.birthday, 'MM-DD') = to_char(v_today + g.n, 'MM-DD')
        left join public.clients_with_status cs on cs.id = c.id
        where c.studio_id = any (v_scope)
        limit 300
      ) r
  ), '[]'::jsonb);
end;
$function$;

create or replace function public.assistant_inactive_members(p_studio_id uuid, p_days integer DEFAULT 14, p_limit integer DEFAULT 100)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_tz text := public.studio_tz(p_studio_id);
  v_scope uuid[] := public.assistant_client_scope(p_studio_id);
  v_days integer := least(greatest(coalesce(p_days, 14), 1), 365);
  v_limit integer := least(greatest(coalesce(p_limit, 100), 1), 300);
  v_today date := (now() at time zone v_tz)::date;
begin
  return coalesce((
    select jsonb_agg(to_jsonb(r) order by r.last_visit_at nulls first, r.client_id)
      from (
        select *
          from (
            -- Абонемент на клиента — ближайший к окончанию.
            select distinct on (c.id)
              c.id as client_id,
              coalesce(nullif(trim(coalesce(c.last_name, '') || ' ' || coalesce(c.first_name, '')), ''),
                       c.full_name) as client_name,
              c.phone,
              cm.id as client_membership_id,
              m.name as membership_name,
              m.kind as membership_kind,
              case
                when coalesce(cm.starts_on_first_visit, false) and cm.started_at is null
                  then 'awaiting'
                else cm.status
              end as membership_state,
              cm.started_at,
              cm.ends_at,
              cm.visits_left,
              cm.personal_left,
              v.last_visit_at,
              coalesce(v.visits_total, 0) as visits_total,
              case when v.last_visit_at is not null
                   then v_today - (v.last_visit_at at time zone v_tz)::date end
                as days_since_visit,
              exists (
                select 1 from public.schedule_bookings b
                  join public.schedule_entries e on e.id = b.entry_id
                 where b.client_id = c.id and b.status = 'booked' and e.starts_at > now()
              ) as has_upcoming_booking
            from public.client_memberships cm
            join public.clients c on c.id = cm.client_id
            left join public.memberships m on m.id = cm.membership_id
            left join lateral (
              select max(l.starts_at) as last_visit_at, count(*)::integer as visits_total
                from public.bookings_log l
               where l.status in ('attended', 'completed')
                 and (l.client_id = c.id
                      or (l.client_id is null and c.user_id is not null and l.user_id = c.user_id))
            ) v on true
            where c.studio_id = any (v_scope)
              and cm.studio_id = any (v_scope)
              and cm.status = 'active'
              and (cm.ends_at is null or cm.ends_at >= v_today)
              and (v.last_visit_at is null
                   or v.last_visit_at < now() - make_interval(days => v_days))
            order by c.id, cm.ends_at nulls last
          ) one_per_client
         order by last_visit_at nulls first, client_id
         limit v_limit
      ) r
  ), '[]'::jsonb);
end;
$function$;

create or replace function public.book_schedule_entry(p_entry_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_user uuid := auth.uid();
  v_entry public.schedule_entries%rowtype;
  v_capacity int;
  v_booking_id uuid;
  v_existing public.schedule_bookings%rowtype;
  v_found boolean;
  v_has_membership boolean;
  v_packages boolean;
begin
  if v_user is null then
    return jsonb_build_object('ok', false, 'reason', 'unauthorized');
  end if;

  select * into v_entry from public.schedule_entries where id = p_entry_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if v_entry.starts_at <= now() then
    return jsonb_build_object('ok', false, 'reason', 'past');
  end if;

  -- «Закрытая запись» клуба занятия (2026-11-11).
  if exists (
    select 1 from public.studios s
     where s.id = v_entry.studio_id and s.booking_closed
  ) then
    return jsonb_build_object('ok', false, 'reason', 'booking_closed');
  end if;

  -- null — без лимита (как admin_book_client и расписание админки).
  v_capacity := nullif(coalesce(
    v_entry.capacity,
    (select w.capacity from public.workouts w where w.id = v_entry.workout_id),
    0
  ), 0);

  select s.format = 'packages' into v_packages
    from public.studios s where s.id = v_entry.studio_id;
  v_packages := coalesce(v_packages, false);

  select exists (
    select 1
      from public.client_memberships cm
      join public.clients c on c.id = cm.client_id
     where c.user_id = v_user
       and public.studios_same_network(cm.studio_id, v_entry.studio_id)
       and cm.status = 'active'
       and (cm.ends_at is null or cm.ends_at >= public.studio_today(cm.studio_id))
       and (cm.visits_left is null or cm.visits_left > 0)
       -- Пакет персональных на групповую не списывается.
       and (not v_packages or cm.balance_kind = 'group')
  ) into v_has_membership;

  if v_packages then
    if not exists (
      select 1 from public.clients c
       where c.user_id = v_user
         and public.studios_same_network(c.studio_id, v_entry.studio_id)
    ) then
      return jsonb_build_object('ok', false, 'reason', 'no_client');
    end if;
  elsif not v_has_membership then
    return jsonb_build_object('ok', false, 'reason', 'no_membership');
  end if;

  select * into v_existing
  from public.schedule_bookings
  where entry_id = p_entry_id and user_id = v_user;
  v_found := found;

  -- Посещение и «Не посетил» уже отмечены сотрудником: повторная запись
  -- вернула бы списанную тренировку.
  if v_found and v_existing.status in ('booked', 'attended', 'no_show') then
    return jsonb_build_object('ok', false, 'reason', 'already_booked',
      'booking_id', v_existing.id, 'booked_count', v_entry.booked_count, 'capacity', v_capacity);
  end if;

  if v_found and v_existing.status = 'waitlist' then
    -- Место освободилось — из очереди в «Записан» (2026-11-17).
    if v_capacity is null or v_entry.booked_count < v_capacity then
      update public.schedule_bookings
         set status = 'booked', cancelled_at = null, created_at = now()
       where id = v_existing.id;
      update public.schedule_entries
         set booked_count = booked_count + 1,
             waitlist_count = greatest(0, waitlist_count - 1)
       where id = p_entry_id;
      return jsonb_build_object('ok', true, 'waitlisted', false, 'from_waitlist', true,
        'booking_id', v_existing.id, 'booked_count', v_entry.booked_count + 1, 'capacity', v_capacity,
        'has_membership', v_has_membership);
    end if;
    return jsonb_build_object('ok', false, 'reason', 'already_waitlisted', 'waitlisted', true,
      'booking_id', v_existing.id, 'booked_count', v_entry.booked_count, 'capacity', v_capacity);
  end if;

  if v_capacity is not null and v_entry.booked_count >= v_capacity then
    if v_found then
      update public.schedule_bookings
         set status = 'waitlist', cancelled_at = null, created_at = now()
       where id = v_existing.id
       returning id into v_booking_id;
    else
      insert into public.schedule_bookings (studio_id, entry_id, user_id, status)
      values (v_entry.studio_id, p_entry_id, v_user, 'waitlist')
      returning id into v_booking_id;
    end if;
    update public.schedule_entries
       set waitlist_count = waitlist_count + 1
     where id = p_entry_id;
    return jsonb_build_object('ok', true, 'waitlisted', true,
      'booking_id', v_booking_id, 'booked_count', v_entry.booked_count, 'capacity', v_capacity,
      'has_membership', v_has_membership);
  end if;

  if v_found then
    update public.schedule_bookings
       set status = 'booked', cancelled_at = null, created_at = now()
     where id = v_existing.id
     returning id into v_booking_id;
  else
    insert into public.schedule_bookings (studio_id, entry_id, user_id, status)
    values (v_entry.studio_id, p_entry_id, v_user, 'booked')
    returning id into v_booking_id;
  end if;
  update public.schedule_entries
     set booked_count = booked_count + 1
   where id = p_entry_id;
  return jsonb_build_object('ok', true, 'waitlisted', false,
    'booking_id', v_booking_id, 'booked_count', v_entry.booked_count + 1, 'capacity', v_capacity,
    'has_membership', v_has_membership);
end;
$function$;

create or replace function public.client_app_overview(p_client_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_user uuid;
  v_studio uuid;
  v_format text;
  v_cards uuid[];
  v_subs uuid[];
  v_since timestamptz := now() - interval '30 days';
  v_today date;
begin
  select c.user_id, c.studio_id, coalesce(st.format, 'subscription')
    into v_user, v_studio, v_format
    from public.clients c
    left join public.studios st on st.id = c.studio_id
   where c.id = p_client_id;
  if not found then
    raise exception 'Клиент не найден' using errcode = 'P0002';
  end if;
  if not public.is_network_staff(auth.uid(), v_studio) then
    raise exception 'Нет доступа к клиенту' using errcode = '42501';
  end if;
  v_today := public.studio_today(v_studio);
  if v_user is null then
    return jsonb_build_object('has_account', false, 'app_format', v_format);
  end if;

  -- Карточки этого человека в клубах, которые видит вызывающий (сеть).
  select coalesce(array_agg(c.id), '{}'::uuid[]) into v_cards
    from public.clients c
   where c.user_id = v_user and public.is_network_staff(auth.uid(), c.studio_id);

  -- Телефоны с подпиской на пуши в приложении формата клуба: доставки
  -- ищутся по ним (индекс push_deliveries_subscription_idx).
  select coalesce(array_agg(s.id), '{}'::uuid[]) into v_subs
    from public.push_subscriptions s
   where s.user_id = v_user and (s.app_format is null or s.app_format = v_format);

  return jsonb_build_object(
    'has_account', true,
    'app_format', v_format,
    -- Учётная запись общая с админкой: «последний вход» — в любое приложение.
    'is_staff', public.is_staff(v_user),
    'account', (
      select jsonb_build_object(
        'created_at', u.created_at,
        'last_sign_in_at', u.last_sign_in_at,
        'privacy_accepted_at', u.raw_user_meta_data ->> 'privacy_policy_accepted_at',
        'privacy_version', u.raw_user_meta_data ->> 'privacy_policy_version'
      )
        from auth.users u
       where u.id = v_user
    ),
    -- Самая новая версия, с которой открывали приложение за 30 дней, — чтобы
    -- показать, что у клиента устаревшая.
    'latest_app_version', (
      select d.app_version
        from public.app_devices d
       where d.app_version ~ '^\d{1,4}\.\d{1,4}$'
         and d.last_seen_at >= v_since
       order by split_part(d.app_version, '.', 1)::integer desc,
                split_part(d.app_version, '.', 2)::integer desc
       limit 1
    ),
    'devices', coalesce((
      select jsonb_agg(to_jsonb(d) - 'id' - 'user_id' order by d.last_seen_at desc)
        from public.app_devices d
       where d.user_id = v_user and d.app_format = v_format
    ), '[]'::jsonb),
    'activity', jsonb_build_object(
      'first_day', (
        select min(a.day) from public.app_activity_days a
         where a.user_id = v_user and a.app_format = v_format
      ),
      'days', coalesce((
        select jsonb_agg(jsonb_build_object('day', a.day, 'sessions', a.sessions) order by a.day)
          from public.app_activity_days a
         where a.user_id = v_user and a.app_format = v_format and a.day > v_today - 30
      ), '[]'::jsonb),
      'screens_30d', coalesce((
        select jsonb_object_agg(s.key, s.total)
          from (
            select e.key, sum(e.value::integer)::integer as total
              from public.app_activity_days a, jsonb_each_text(a.screens) e
             where a.user_id = v_user and a.app_format = v_format and a.day > v_today - 30
             group by e.key
          ) s
      ), '{}'::jsonb),
      'memberships_last_day', (
        select max(a.day) from public.app_activity_days a
         where a.user_id = v_user and a.app_format = v_format and a.screens ? 'memberships'
      )
    ),
    'push', jsonb_build_object(
      'subscriptions', cardinality(v_subs),
      'received_30d', (
        select count(*) from public.push_recipients r
          join public.push_notifications n on n.id = r.notification_id
         where r.user_id = v_user and r.created_at >= v_since
           and public.push_notification_in_format(n.studio_ids, v_format)
      ),
      'read_30d', (
        select count(*) from public.push_recipients r
          join public.push_notifications n on n.id = r.notification_id
         where r.user_id = v_user and r.created_at >= v_since and r.read_at is not null
           and public.push_notification_in_format(n.studio_ids, v_format)
      ),
      'last_received_at', (
        select max(r.created_at) from public.push_recipients r
          join public.push_notifications n on n.id = r.notification_id
         where r.user_id = v_user
           and public.push_notification_in_format(n.studio_ids, v_format)
      ),
      'sent_30d', (
        select count(*) from public.push_deliveries pd
         where pd.subscription_id = any(v_subs)
           and pd.user_id = v_user and pd.created_at >= v_since and pd.status = 'sent'
      ),
      'delivered_30d', (
        select count(*) from public.push_deliveries pd
         where pd.subscription_id = any(v_subs)
           and pd.user_id = v_user and pd.created_at >= v_since and pd.delivered_at is not null
      ),
      'clicked_30d', (
        select count(*) from public.push_deliveries pd
         where pd.subscription_id = any(v_subs)
           and pd.user_id = v_user and pd.created_at >= v_since and pd.clicked_at is not null
      )
    ),
    'actions', jsonb_build_object(
      -- Записи за 30 дней: сам в приложении или записал сотрудник
      -- («кто записал» база знает с 2026-10-15 — schedule_bookings.booked_by).
      'bookings_self_30d', (
        select count(*) from public.schedule_bookings b
         where b.booked_by = v_user and b.booked_at >= v_since
           and (b.user_id = v_user or b.client_id = any(v_cards))
      ),
      'bookings_staff_30d', (
        select count(*) from public.schedule_bookings b
         where b.booked_by is not null and b.booked_by <> v_user and b.booked_at >= v_since
           and (b.client_id = any(v_cards) or (b.client_id is null and b.user_id = v_user))
      ),
      'purchases_app', (
        select count(*) from public.sales s
         where s.client_id = any(v_cards) and s.source = 'mobile'
      ),
      'last_purchase_app_at', (
        select max(s.sold_at) from public.sales s
         where s.client_id = any(v_cards) and s.source = 'mobile'
      ),
      'trainer_reviews', (
        select count(*) from public.trainer_reviews tr where tr.user_id = v_user
      ),
      'requests', (
        select count(*) from public.client_requests cr where cr.client_id = any(v_cards)
      ),
      'nps_last', (
        select jsonb_build_object('score', nr.score, 'at', nr.created_at)
          from public.nps_responses nr
         where nr.user_id = v_user
         order by nr.created_at desc
         limit 1
      )
    )
  );
end;
$function$;

create or replace function public.client_memberships_after_delete()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_today date := public.studio_today(old.studio_id);
begin
  -- Вернуть прежний абонемент, который заменила удалённая продажа.
  if old.status in ('active', 'frozen') and not exists (
    select 1 from public.client_memberships
     where client_id = old.client_id and balance_kind = old.balance_kind
       and status in ('active', 'frozen')
  ) then
    update public.client_memberships
       set status = 'active'
     where id = (
       select id from public.client_memberships
        where client_id = old.client_id and balance_kind = old.balance_kind
          and status = 'replaced'
          and created_at <= old.created_at
          and (ends_at is null or ends_at >= v_today)
        order by created_at desc
        limit 1
     );
  end if;

  -- Пакетная студия: ждущее продление становится текущим и т.п. Для
  -- подписочной и для удалённого клиента — ничего не делает.
  perform public.packages_settle(old.client_id);

  -- 2. Прямое удаление абонемента — удалить и продажу.
  if pg_trigger_depth() = 1 and old.sale_id is not null then
    delete from public.sales where id = old.sale_id;
  end if;

  return old;
end;
$function$;

create or replace function public.my_studio_visit_stats()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid         uuid := auth.uid();
  v_client      uuid;
  v_studio      uuid;
  v_month_start timestamptz;
  v_tz          text;
  v_my_total    int;
  v_my_month    int;
  v_total_n     int;
  v_total_above int;
  v_month_n     int;
  v_month_below int;
  v_month_sum   int;
begin
  if v_uid is null then
    return null;
  end if;
  select c.id, c.studio_id into v_client, v_studio
    from public.clients c
   where c.user_id = v_uid
   order by c.created_at
   limit 1;
  if v_studio is null then
    return null;
  end if;
  v_tz := public.studio_tz(v_studio);
  v_month_start := date_trunc('month', now() at time zone v_tz) at time zone v_tz;

  with visits as (
    select coalesce(l.client_id::text, 'u:' || l.user_id::text) as person,
           (coalesce(l.client_id = v_client, false) or coalesce(l.user_id = v_uid, false)) as mine,
           l.starts_at
      from public.bookings_log l
     where l.studio_id = v_studio
       and l.status = 'attended'
       and l.starts_at <= now()
       and (l.client_id is not null or l.user_id is not null)
       -- Диагностика тела — не тренировка.
       and not exists (
         select 1 from public.schedule_entries e
          where e.id = l.entry_id and e.kind = 'diagnostic'
       )
  ),
  me as (
    select count(*)::int as total,
           count(*) filter (where starts_at >= v_month_start)::int as month
      from visits where mine
  ),
  others as (
    select person,
           count(*)::int as total,
           count(*) filter (where starts_at >= v_month_start)::int as month
      from visits where not mine
     group by person
  )
  select me.total, me.month,
         (select count(*) from others)::int,
         (select count(*) from others o where o.total > me.total)::int,
         (select count(*) from others o where o.month > 0)::int,
         (select count(*) from others o where o.month > 0 and o.month < me.month)::int,
         (select coalesce(sum(o.month), 0) from others o)::int
    into v_my_total, v_my_month, v_total_n, v_total_above, v_month_n, v_month_below, v_month_sum
    from me;

  return jsonb_build_object(
    -- Топ N %: место клиента среди всех, кто хоть раз был в студии.
    'total_top_pct', case when v_my_total > 0 and v_total_n + 1 >= 5
      then greatest(1, ceil(100.0 * (v_total_above + 1) / (v_total_n + 1)))::int end,
    'total_cohort', v_total_n + 1,
    -- Среднее за месяц — среди тех, кто в этом месяце уже занимался.
    'month_avg', case when v_month_n + (case when v_my_month > 0 then 1 else 0 end) >= 5
      then round((v_month_sum + v_my_month)::numeric
                 / (v_month_n + (case when v_my_month > 0 then 1 else 0 end)), 1) end,
    'month_better_pct', case when v_my_month > 0 and v_month_n >= 4
      then round(100.0 * v_month_below / v_month_n)::int end,
    'month_cohort', v_month_n + (case when v_my_month > 0 then 1 else 0 end)
  );
end;
$function$;

create or replace function public.nps_pending_survey(p_user uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
declare
  v_now timestamptz := now();
  v_tz text := public.client_user_tz(p_user);
  v_today date := (now() at time zone v_tz)::date;
  v_cards uuid[];
  v_since date;
  v_newcomer boolean;
  v_candidates jsonb := '[]'::jsonb;  -- в порядке приоритета
  v_cand jsonb;
  v_prompt public.nps_survey_prompts%rowtype;
  v_last_shown timestamptz;
  v_prev_count int;
  v_prev_end date;
  r record;
  v record;
begin
  if p_user is null then
    return null;
  end if;
  select coalesce(array_agg(c.id), '{}') into v_cards from public.clients c where c.user_id = p_user;
  if cardinality(v_cards) = 0 then
    return null;
  end if;

  -- Новичок: самая ранняя дата клиента в базе — регистрация, первый абонемент
  -- (и пробный), первое посещение — не раньше 120 дней назад.
  select least(
    (select min(c.registration_date) from public.clients c where c.id = any(v_cards)),
    (select min(least(cm.started_at, (cm.created_at at time zone v_tz)::date))
       from public.client_memberships cm where cm.client_id = any(v_cards)),
    (select min((se.starts_at at time zone v_tz)::date)
       from public.schedule_bookings b
       join public.schedule_entries se on se.id = b.entry_id
      where (b.user_id = p_user or b.client_id = any(v_cards))
        and b.status = 'attended')
  ) into v_since;
  v_newcomer := v_since is null or v_since >= v_today - 120;
  -- Перенесён из купленной студии (абонемент переноса) — клиент не новый
  -- (2026-12-17_zzzzz_club_14_packages_carryover_membership.sql).
  if v_newcomer and exists (
    select 1 from public.client_memberships cm
      join public.memberships m on m.id = cm.membership_id
     where cm.client_id = any(v_cards)
       and m.kind = 'carryover'
  ) then
    v_newcomer := false;
  end if;

  -- После возобновления: последний купленный абонемент (не пробный) за 120
  -- дней, перед которым клиент был без абонемента дольше 14 дней. Конец
  -- прежнего: дата окончания; действующий без даты — не кончился; заменённый
  -- без даты — до покупки, которая его заменила; закончившийся без даты — по
  -- последнему списанному посещению. Возвращённый или отменённый до начала
  -- срока абонементом не считается.
  for r in
    select cm.id, cm.client_id, cm.created_at,
           coalesce(s.sold_at, (cm.created_at at time zone v_tz)::date) as bought_on
      from public.client_memberships cm
      join public.memberships m on m.id = cm.membership_id
      left join public.sales s on s.id = cm.sale_id
     where cm.client_id = any(v_cards)
       and coalesce(m.kind, 'package') not in ('trial', 'single')
       and cm.status <> 'refunded'
       and cm.created_at > v_now - interval '120 days'
     order by cm.created_at desc
  loop
    select count(*),
           max(case
                 when p.ends_at is not null then p.ends_at
                 when p.status in ('active', 'frozen', 'pending') then 'infinity'::date
                 when p.status = 'replaced' then coalesce(
                   (select min((n.created_at at time zone v_tz)::date)
                      from public.client_memberships n
                     where n.client_id = p.client_id
                       and n.created_at > p.created_at
                       and coalesce(n.balance_kind, 'group') = coalesce(p.balance_kind, 'group')),
                   (p.created_at at time zone v_tz)::date)
                 else coalesce(
                   (select max((se.starts_at at time zone v_tz)::date)
                      from public.schedule_bookings b
                      join public.schedule_entries se on se.id = b.entry_id
                     where b.charged_membership_id = p.id),
                   p.started_at,
                   (p.created_at at time zone v_tz)::date)
               end)
      into v_prev_count, v_prev_end
      from public.client_memberships p
      join public.memberships pm on pm.id = p.membership_id
     where p.client_id = any(v_cards)
       and p.id <> r.id
       and p.created_at < r.created_at
       and coalesce(pm.kind, 'package') not in ('trial', 'single')
       and not (p.status in ('refunded', 'cancelled') and p.started_at is null);

    if v_prev_count > 0 and v_prev_end < r.bought_on - 14 then
      select se.ends_at into v
        from public.schedule_bookings b
        join public.schedule_entries se on se.id = b.entry_id
       where (b.user_id = p_user or b.client_id = any(v_cards))
         and b.status = 'attended'
         and se.kind in ('group', 'personal')
         and (se.starts_at at time zone v_tz)::date >= r.bought_on
       order by se.starts_at, b.created_at
       offset 1 limit 1;
      if found and v.ends_at <= v_now and v.ends_at > v_now - interval '21 days' then
        v_candidates := v_candidates || jsonb_build_object(
          'survey_type', 'after_return', 'occasion', r.id::text, 'client_id', r.client_id);
      end if;
      exit;
    end if;
  end loop;

  -- Первые занятия: 4-е посещение закончилось.
  if v_newcomer then
    select b.client_id, se.ends_at into v
      from public.schedule_bookings b
      join public.schedule_entries se on se.id = b.entry_id
     where (b.user_id = p_user or b.client_id = any(v_cards))
       and b.status = 'attended'
       and se.kind in ('group', 'personal')
     order by se.starts_at, b.created_at
     offset 3 limit 1;
    if found and v.ends_at <= v_now and v.ends_at > v_now - interval '14 days' then
      v_candidates := v_candidates || jsonb_build_object(
        'survey_type', 'first_lessons', 'occasion', 'once', 'client_id', v.client_id);
    end if;
  end if;

  -- Первый месяц: 30 дней с начала первого абонемента, клиент ещё с нами.
  if v_newcomer then
    select cm.client_id, cm.started_at into v
      from public.client_memberships cm
      join public.memberships m on m.id = cm.membership_id
     where cm.client_id = any(v_cards)
       and coalesce(m.kind, 'package') not in ('trial', 'single')
       and cm.started_at is not null
     order by cm.started_at, cm.created_at
     limit 1;
    if found
       and v_today between v.started_at + 30 and v.started_at + 30 + 20
       and exists (
         select 1
           from public.client_memberships cm
           join public.memberships m on m.id = cm.membership_id
          where cm.client_id = any(v_cards)
            and coalesce(m.kind, 'package') not in ('trial', 'single')
            and cm.status not in ('refunded', 'cancelled')
            and ((cm.status in ('active', 'frozen', 'pending')
                  and (cm.ends_at is null or cm.ends_at >= v_today))
                 or cm.ends_at >= v_today - 14)
       ) then
      v_candidates := v_candidates || jsonb_build_object(
        'survey_type', 'first_month', 'occasion', 'once', 'client_id', v.client_id);
    end if;
  end if;

  -- Перед продлением: до окончания действующего абонемента 10 дней или меньше;
  -- в пакетном клубе — и когда осталось 2 тренировки или меньше. Остаток
  -- подписочных абонементов не списывается — по нему не смотрим. Продление
  -- уже куплено (следующий абонемент того же вида ждёт в очереди или уже
  -- оформлен) — не спрашиваем: опрос нужен, чтобы отработать возражения до
  -- продажи (решение владельца 2026-10-15).
  select cm.id, cm.client_id into v
    from public.client_memberships cm
    join public.memberships m on m.id = cm.membership_id
    join public.studios st on st.id = cm.studio_id
   where cm.client_id = any(v_cards)
     and coalesce(m.kind, 'package') not in ('trial', 'single')
     and cm.status = 'active'
     and cm.started_at is not null
     and (cm.ends_at is null or cm.ends_at >= v_today)
     and ((cm.ends_at is not null and cm.ends_at - 10 <= v_today)
          or (st.format = 'packages'
              and (case when cm.balance_kind = 'personal' then cm.personal_left
                        else cm.visits_left end) <= 2))
     and not exists (
       select 1
         from public.client_memberships nx
         join public.memberships nm on nm.id = nx.membership_id
        where nx.client_id = any(v_cards)
          and nx.id <> cm.id
          and nx.created_at > cm.created_at
          and coalesce(nm.kind, 'package') not in ('trial', 'single')
          and coalesce(nx.balance_kind, 'group') = coalesce(cm.balance_kind, 'group')
          and nx.status in ('pending', 'active', 'frozen'))
   order by cm.ends_at nulls last, cm.created_at
   limit 1;
  if found then
    v_candidates := v_candidates || jsonb_build_object(
      'survey_type', 'before_renewal', 'occasion', v.id::text, 'client_id', v.client_id);
  end if;

  if jsonb_array_length(v_candidates) = 0 then
    return null;
  end if;

  -- Показанный и не законченный (закрыли приложение) — снова, пока актуален.
  for v_cand in select value from jsonb_array_elements(v_candidates) loop
    select * into v_prompt
      from public.nps_survey_prompts p
     where p.user_id = p_user
       and p.survey_type = v_cand->>'survey_type'
       and p.occasion = v_cand->>'occasion';
    if found and v_prompt.closed_at is null and v_prompt.answered_at is null then
      return v_cand;
    end if;
  end loop;

  -- Новый — не чаще раза в 14 дней.
  select max(p.shown_at) into v_last_shown from public.nps_survey_prompts p where p.user_id = p_user;
  if v_last_shown > v_now - interval '14 days' then
    return null;
  end if;

  for v_cand in select value from jsonb_array_elements(v_candidates) loop
    -- Уже показывали — закрыт или отвечен.
    continue when exists (
      select 1 from public.nps_survey_prompts p
       where p.user_id = p_user
         and p.survey_type = v_cand->>'survey_type'
         and p.occasion = v_cand->>'occasion');
    if v_cand->>'survey_type' = 'before_renewal' then
      continue when v_last_shown > v_now - interval '30 days';
      continue when exists (
        select 1 from public.nps_survey_prompts p
         where p.user_id = p_user
           and p.survey_type = 'before_renewal'
           and p.shown_at > v_now - interval '90 days');
    end if;
    return v_cand;
  end loop;

  return null;
end;
$function$;

create or replace function public.packages_restart_term(p_cm_id uuid, p_skip_booking uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_first date;
begin
  if not exists (
    select 1 from public.client_memberships where id = p_cm_id and starts_on_first_visit
  ) then
    return;
  end if;
  select min((se.starts_at at time zone public.studio_tz(se.studio_id))::date) into v_first
    from public.schedule_bookings b
    join public.schedule_entries se on se.id = b.entry_id
   where b.charged_membership_id = p_cm_id
     and b.id is distinct from p_skip_booking;
  update public.client_memberships cm
     set started_at = v_first,
         -- Сдвиг, а не пересчёт: дни заморозки и ручная правка конца срока
         -- сохраняются. Пересчёт от длительности — только у неначатого срока.
         ends_at = case when v_first is null or m.duration_days is null then null
                        when cm.ends_at is not null and cm.started_at is not null
                          then cm.ends_at + (v_first - cm.started_at)
                        else v_first + m.duration_days end
    from public.memberships m
   where cm.id = p_cm_id and m.id = cm.membership_id;
end;
$function$;

create or replace function public.packages_settle(p_client_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_today date := public.studio_today((select c.studio_id from public.clients c where c.id = p_client_id));
  v_balance text;
  v_live public.client_memberships%rowtype;
  v_old public.client_memberships%rowtype;
  v_has_live boolean;
  v_has_pending boolean;
begin
  if p_client_id is null or not exists (
    select 1 from public.clients c
      join public.studios st on st.id = c.studio_id and st.format = 'packages'
     where c.id = p_client_id
  ) then
    return;
  end if;
  -- Две отметки одного клиента одновременно не активируют два продления
  -- (второе падало на client_memberships_one_live_per_balance).
  perform 1 from public.clients where id = p_client_id for update;

  foreach v_balance in array array['group', 'personal'] loop
    select * into v_live from public.client_memberships
     where client_id = p_client_id and balance_kind = v_balance
       and status in ('active', 'frozen')
     limit 1;
    v_has_live := found;

    -- Вернули тренировку на исчерпанный прежний абонемент, а продление ещё
    -- не начато — прежний снова текущий, продление снова ждёт.
    if v_has_live and v_live.status = 'active' and v_live.starts_on_first_visit
       and v_live.started_at is null then
      select * into v_old from public.client_memberships
       where client_id = p_client_id and balance_kind = v_balance
         and status = 'expired'
         and id <> v_live.id
         and started_at is not null
         and (case when v_balance = 'personal' then personal_left > 0
                   else visits_left is null or visits_left > 0 end)
         and (ends_at is null or ends_at >= v_today)
       order by created_at desc
       limit 1;
      if found then
        update public.client_memberships set status = 'pending' where id = v_live.id;
        update public.client_memberships set status = 'active' where id = v_old.id;
        v_live := v_old;
        v_live.status := 'active';
      end if;
    end if;

    -- Текущий кончился (основной остаток или срок), а продление ждёт.
    if v_has_live and v_live.status = 'active'
       and ((v_balance = 'personal' and v_live.personal_left <= 0)
            or (v_balance = 'group' and v_live.visits_left is not null and v_live.visits_left <= 0)
            or (v_live.ends_at is not null and v_live.ends_at < v_today))
       and exists (
         select 1 from public.client_memberships
          where client_id = p_client_id and balance_kind = v_balance and status = 'pending'
       ) then
      update public.client_memberships set status = 'expired' where id = v_live.id;
      v_has_live := false;
    end if;

    -- Текущий отхожен целиком (и диагностики пройдены), продления нет —
    -- «Закончился».
    if v_has_live and v_live.status = 'active'
       and coalesce(v_live.diagnostics_left, 0) <= 0
       and (case when v_balance = 'personal' then coalesce(v_live.personal_left, 0) <= 0
                 else v_live.visits_left is not null and v_live.visits_left <= 0
                      and coalesce(v_live.personal_left, 0) <= 0 end) then
      update public.client_memberships set status = 'expired' where id = v_live.id;
      v_has_live := false;
    end if;

    v_has_pending := exists (
      select 1 from public.client_memberships
       where client_id = p_client_id and balance_kind = v_balance and status = 'pending'
    );

    -- Текущего нет, а на отхоженный вернули тренировку (или, без ждущего
    -- продления, диагностику) — он снова текущий.
    if not v_has_live then
      select * into v_old from public.client_memberships
       where client_id = p_client_id and balance_kind = v_balance
         and status = 'expired'
         and started_at is not null
         and (case when v_balance = 'personal' then personal_left > 0
                   else visits_left is null or visits_left > 0 end
              or (not v_has_pending and diagnostics_left > 0))
         and (ends_at is null or ends_at >= v_today)
       order by created_at desc
       limit 1;
      if found then
        update public.client_memberships set status = 'active' where id = v_old.id;
        v_has_live := true;
      end if;
    end if;

    -- Текущего нет — ждущий (самый ранний по продаже) становится текущим.
    if not v_has_live then
      update public.client_memberships
         set status = 'active'
       where id = (
         select id from public.client_memberships
          where client_id = p_client_id and balance_kind = v_balance and status = 'pending'
          order by created_at
          limit 1
       );
    end if;
  end loop;
end;
$function$;

create or replace function public.payroll_lesson_rows(_from date, _to date, _trainers uuid[])
 RETURNS TABLE(trainer_id uuid, entry_id uuid, starts_at timestamp with time zone, ends_at timestamp with time zone, work_date date, studio_id uuid, kind text, title text, workout_id uuid, people integer, amount numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select st.trainer_id, e.id, e.starts_at, e.ends_at,
         (e.starts_at at time zone s.timezone)::date,
         e.studio_id, e.kind::text,
         case when e.kind = 'other' then e.title end,
         e.workout_id,
         att.n,
         (case e.kind
            when 'group' then
              -- Тренер на прогрессивной ставке — по его схеме тренировки
              -- (в любом клубе сети), иначе — ставка «Групповая тренировка».
              case when r.pay_format = 'progressive' and sch.id is not null then
                     public.pay_scheme_amount(sch.min_amount, sch.min_up_to, sch.per_person,
                                              sch.bonuses, att.n)
                   when r.group_training_enabled then coalesce(r.group_training_rate, 0)
                   else 0 end
            when 'personal' then
              case when r.personal_training_enabled then coalesce(r.personal_training_rate, 0) else 0 end
            else coalesce(e.pay_rate, 0)
          end)::numeric
    from public.schedule_entries e
    join public.studios s on s.id = e.studio_id and s.format = 'packages'
    join public.schedule_entry_trainers st on st.entry_id = e.id
    left join public.trainer_pay_rates r on r.trainer_id = st.trainer_id
    left join lateral (
      select sc.*
        from public.trainer_pay_schemes sc
       where sc.trainer_id = st.trainer_id
         and (sc.is_default or sc.id = (
               select w.scheme_id from public.trainer_pay_scheme_workouts w
                where w.trainer_id = st.trainer_id and w.workout_id = e.workout_id))
       order by sc.is_default
       limit 1
    ) sch on e.kind = 'group'
    cross join lateral (
      select count(*)::integer as n from public.schedule_bookings b
       where b.entry_id = e.id and b.status = 'attended'
    ) att
   where st.trainer_id = any (coalesce(_trainers, '{}'::uuid[]))
     -- Проведено — когда закончилось по времени.
     and coalesce(e.ends_at, e.starts_at) <= now()
     and e.cancelled_at is null
     -- Диагностика в зарплату не идёт (решение владельца 2026-10-15).
     and e.kind <> 'diagnostic'
     and (e.starts_at at time zone s.timezone)::date between _from and _to
$function$;

create or replace function public.payroll_lines_for(_from date, _to date, _trainers uuid[])
 RETURNS TABLE(trainer_id uuid, work_date date, studio_id uuid, studio_name text, kind text, title text, units integer, amount numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
declare
  _today date := (now() at time zone public.network_tz())::date;
begin
  if _from is null or _to is null or _to < _from or _to - _from > 62 then
    raise exception 'Неверный период: %–%', _from, _to;
  end if;

  return query
  with pk as (
    select s.id, s.name from public.studios s where s.format = 'packages'
  ),
  visible as (
    select distinct x as trainer_id from unnest(coalesce(_trainers, '{}'::uuid[])) x
  ),
  -- Проведённые занятия — payroll_lesson_rows (правила оплаты занятия там).
  lessons as (
    select l.trainer_id, l.work_date as d, l.studio_id, l.kind, l.title, l.amount as rate
      from public.payroll_lesson_rows(_from, _to, _trainers) l
  ),
  shifts as (
    select a.trainer_id, a.shift_date as d, a.studio_id,
           case when r.admin_shift_enabled then coalesce(r.admin_shift_rate, 0) else 0 end as rate
      from public.admin_shifts a
      join pk on pk.id = a.studio_id
      join visible v on v.trainer_id = a.trainer_id
      left join public.trainer_pay_rates r on r.trainer_id = a.trainer_id
     where a.shift_date between _from and least(_to, public.studio_today(a.studio_id))
  ),
  -- Продажи: поступившие платежи по продажам, дающим бонус
  -- (payroll_sale_payment_rows — правила там).
  sold as (
    select r.trainer_id, r.paid_on as d, r.studio_id, r.amount as total_amount
      from public.payroll_sale_payment_rows(_from, _to) r
      join visible v on v.trainer_id = r.trainer_id
  ),
  -- Бонус тренеру пробного (тренер на прогрессивной ставке с
  -- trial_sale_bonus): первое пробное клиента и его первая покупка
  -- абонемента в тот же день или позже.
  trial_visits as (
    select distinct on (cm.client_id)
           cm.client_id, e.id as entry_id, e.studio_id,
           (e.starts_at at time zone public.studio_tz(e.studio_id))::date as d
      from public.schedule_bookings b
      join public.client_memberships cm on cm.id = b.charged_membership_id
      join public.memberships m on m.id = cm.membership_id and m.kind = 'trial'
      join public.schedule_entries e on e.id = b.entry_id
     where b.status = 'attended'
     order by cm.client_id, e.starts_at
  ),
  trial_sales as (
    select tv.entry_id, tv.studio_id, bought.sold_at
      from trial_visits tv
      join lateral (
        select s.sold_at
          from public.sales s
          join public.memberships sm on sm.id = s.membership_id
          left join public.client_memberships scm on scm.sale_id = s.id
         where s.client_id = tv.client_id
           and coalesce(sm.kind, 'package') not in ('trial', 'single', 'carryover')
           and s.sold_at >= tv.d
           and (scm.id is null or scm.status not in ('refunded', 'cancelled'))
         order by s.sold_at, s.created_at
         limit 1
      ) bought on true
     where bought.sold_at between _from and _to
  ),
  trial_bonus as (
    select st.trainer_id, ts.sold_at as d, ts.studio_id, r.trial_sale_bonus as bonus
      from trial_sales ts
      join public.schedule_entry_trainers st on st.entry_id = ts.entry_id
      join visible v on v.trainer_id = st.trainer_id
      join public.trainer_pay_rates r
        on r.trainer_id = st.trainer_id
       and r.pay_format = 'progressive'
       and r.trial_sale_bonus is not null
  ),
  all_lines as (
    select x.trainer_id, x.d, x.studio_id, x.kind, x.title, 1 as n, x.rate as amount from lessons x
    union all
    select x.trainer_id, x.d, x.studio_id, 'shift', null, 1, x.rate from shifts x
    union all
    select x.trainer_id, x.d, x.studio_id, 'sale', null, 1, x.total_amount from sold x
    union all
    select x.trainer_id, x.d, x.studio_id, 'trial_bonus', null, 1, x.bonus from trial_bonus x
  )
  select l.trainer_id, l.d, l.studio_id, pk.name, l.kind, l.title,
         count(*)::integer, sum(l.amount)
    from all_lines l
    join pk on pk.id = l.studio_id
   group by l.trainer_id, l.d, l.studio_id, pk.name, l.kind, l.title
   order by l.d, pk.name;
end;
$function$;

create or replace function public.refunds_packages_apply()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_sale public.sales%rowtype;
  v_cm public.client_memberships%rowtype;
  v_balance text;
  v_bookings uuid[];
begin
  if new.sale_id is null then
    return new;
  end if;
  select * into v_sale from public.sales where id = new.sale_id;
  if not found or not exists (
    select 1 from public.studios st where st.id = v_sale.studio_id and st.format = 'packages'
  ) then
    return new;
  end if;

  -- Невнесённые платежи больше не ждём.
  update public.sale_installments
     set refunded = true
   where sale_id = v_sale.id and not paid and not refunded;

  -- Абонемент по продаже — «Возврат» (повторный возврат по той же продаже
  -- ничего не меняет: абонемент уже refunded).
  select * into v_cm from public.client_memberships
   where sale_id = v_sale.id and status in ('active', 'frozen', 'pending')
   order by created_at desc
   limit 1
   for update;
  if not found then
    return new;
  end if;
  v_balance := coalesce(v_cm.balance_kind, 'group');
  update public.client_memberships set status = 'refunded' where id = v_cm.id;

  -- Записи клиента, по которым ещё не отмечено посещение, — удаляются, если
  -- другого абонемента того же вида нет (иначе запись спишется с него).
  -- Групповой абонемент — групповые занятия, персональный — персональные.
  if v_cm.client_id is not null and not exists (
    select 1 from public.client_memberships cm
     where cm.client_id = v_cm.client_id
       and cm.id <> v_cm.id
       and cm.balance_kind = v_balance
       and cm.status in ('active', 'frozen', 'pending')
       and (cm.ends_at is null or cm.ends_at >= public.studio_today(cm.studio_id))
  ) then
    select coalesce(array_agg(b.id), '{}') into v_bookings
      from public.schedule_bookings b
      join public.schedule_entries se on se.id = b.entry_id
     where b.client_id = v_cm.client_id
       and b.status in ('booked', 'waitlist')
       and se.kind = case when v_balance = 'personal' then 'personal' else 'group' end;
    if array_length(v_bookings, 1) > 0 then
      delete from public.bookings_log where booking_id = any(v_bookings);
      -- Места и лист ожидания освобождает schedule_bookings_refund_ad.
      delete from public.schedule_bookings where id = any(v_bookings);
    end if;
  end if;

  perform public.packages_settle(v_cm.client_id);
  return new;
end;
$function$;

create or replace function public.sale_installments_paid_at()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
begin
  if not new.paid then
    new.paid_at := null;
  elsif new.paid_at is null then
    new.paid_at := public.studio_today((select s.studio_id from public.sales s where s.id = new.sale_id));
  end if;
  return new;
end
$function$;

create or replace function public.sales_client_insert_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if auth.uid() is null or public.is_trainer(auth.uid(), new.studio_id) then
    return new;
  end if;
  if exists (
    select 1 from public.studios s
     where s.id = new.studio_id and s.format = 'packages'
  ) then
    raise exception 'Покупка в приложении недоступна — абонемент оформляет администратор клуба';
  end if;
  if not exists (
    select 1 from public.memberships m
     where m.id = new.membership_id
       and public.catalog_shared(m.studio_id, new.studio_id)
       and m.is_active
       and m.kind is distinct from 'single'
  ) then
    raise exception 'Абонемент недоступен для покупки';
  end if;
  new.seller_id := null;
  new.trainer_id := null;
  new.trainer_name := null;
  new.sale_kind := null;
  new.membership_note := null;
  new.sold_at := public.studio_today(new.studio_id);
  return new;
end;
$function$;

create or replace function public.schedule_bookings_charge_balance()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_kind text;
  v_starts timestamptz;
  v_date date;
  v_cm uuid;
  v_first_visit boolean;
  v_started date;
  v_was boolean := false;
  v_is boolean;
begin
  -- Причина пропуска живёт только вместе со статусом no_show: иначе запись,
  -- вернувшаяся в «записан», при массовой отметке пропусков (без причины)
  -- списалась бы по старой неуважительной причине.
  if new.status is distinct from 'no_show' then
    new.no_show_excused := null;
    new.no_show_comment := null;
  end if;

  v_is := new.status = 'attended' or (new.status = 'no_show' and new.no_show_excused is false);
  if tg_op = 'UPDATE' then
    v_was := old.status = 'attended' or (old.status = 'no_show' and old.no_show_excused is false);
  end if;

  -- Списание сняли — тренировка (диагностика) возвращается на тот же абонемент.
  if v_was and not v_is then
    if old.charged_membership_id is not null then
      if old.charged_balance = 'personal' then
        update public.client_memberships set personal_left = personal_left + 1
         where id = old.charged_membership_id;
      elsif old.charged_balance = 'diagnostic' then
        update public.client_memberships set diagnostics_left = diagnostics_left + 1
         where id = old.charged_membership_id;
      else
        update public.client_memberships set visits_left = visits_left + 1
         where id = old.charged_membership_id and visits_left is not null;
      end if;
      perform public.packages_restart_term(old.charged_membership_id, old.id);
      perform public.packages_settle(old.client_id);
    end if;
    new.charged_membership_id := null;
    new.charged_balance := null;
    return new;
  end if;

  if not v_is
     or v_was
     or new.charged_membership_id is not null
     or new.client_id is null
     or not exists (
       select 1 from public.studios s where s.id = new.studio_id and s.format = 'packages'
     ) then
    return new;
  end if;

  select se.kind, se.starts_at into v_kind, v_starts
    from public.schedule_entries se where se.id = new.entry_id;
  v_date := coalesce((v_starts at time zone public.studio_tz(new.studio_id))::date,
                     (now() at time zone public.studio_tz(new.studio_id))::date);

  -- Срок продления, по которому ещё не ходили, не кончается (ends_at null);
  -- у начатого — обычная проверка конца срока.
  if v_kind = 'group' then
    select cm.id, cm.starts_on_first_visit, cm.started_at
      into v_cm, v_first_visit, v_started
      from public.client_memberships cm
     where cm.client_id = new.client_id
       and (cm.status = 'active'
            -- Продление — только если текущего того же вида нет: иначе
            -- ждущее списывалось и начинало срок, пока ходят по текущему.
            or (cm.status = 'pending' and not exists (
                  select 1 from public.client_memberships live
                   where live.client_id = cm.client_id
                     and live.balance_kind = cm.balance_kind
                     and live.status in ('active', 'frozen'))))
       and cm.visits_left > 0
       and (cm.ends_at is null or cm.ends_at >= v_date)
     order by (cm.status = 'active') desc, cm.ends_at nulls last, cm.created_at
     limit 1
     for update;
    if v_cm is not null then
      update public.client_memberships set visits_left = visits_left - 1 where id = v_cm;
      new.charged_membership_id := v_cm;
      new.charged_balance := 'visits';
    end if;
  elsif v_kind = 'personal' then
    select cm.id, cm.starts_on_first_visit, cm.started_at
      into v_cm, v_first_visit, v_started
      from public.client_memberships cm
     where cm.client_id = new.client_id
       and (cm.status = 'active'
            or (cm.status = 'pending' and not exists (
                  select 1 from public.client_memberships live
                   where live.client_id = cm.client_id
                     and live.balance_kind = cm.balance_kind
                     and live.status in ('active', 'frozen'))))
       and cm.personal_left > 0
       and (cm.ends_at is null or cm.ends_at >= v_date)
     order by (cm.status = 'active') desc, cm.ends_at nulls last, cm.created_at
     limit 1
     for update;
    if v_cm is not null then
      update public.client_memberships set personal_left = personal_left - 1 where id = v_cm;
      new.charged_membership_id := v_cm;
      new.charged_balance := 'personal';
    end if;
  elsif v_kind = 'diagnostic' then
    -- Диагностики — у абонемента любого вида баланса; сначала действующий,
    -- раньше кончающийся.
    select cm.id, cm.starts_on_first_visit, cm.started_at
      into v_cm, v_first_visit, v_started
      from public.client_memberships cm
     where cm.client_id = new.client_id
       and (cm.status = 'active'
            or (cm.status = 'pending' and not exists (
                  select 1 from public.client_memberships live
                   where live.client_id = cm.client_id
                     and live.balance_kind = cm.balance_kind
                     and live.status in ('active', 'frozen'))))
       and cm.diagnostics_left > 0
       and (cm.ends_at is null or cm.ends_at >= v_date)
     order by (cm.status = 'active') desc, cm.ends_at nulls last, cm.created_at
     limit 1
     for update;
    if v_cm is not null then
      update public.client_memberships set diagnostics_left = diagnostics_left - 1 where id = v_cm;
      new.charged_membership_id := v_cm;
      new.charged_balance := 'diagnostic';
    end if;
  end if;

  -- Решение владельца 2026-10-13: посещение без абонемента не отмечают —
  -- сначала продажа, с которой оно спишется.
  if v_cm is null and new.status = 'attended' and v_kind in ('group', 'personal') then
    raise exception 'У клиента нет абонемента с остатком тренировок — сначала оформите продажу абонемента'
      using errcode = 'P0001', hint = 'no_membership';
  end if;
  if v_cm is null and new.status = 'attended' and v_kind = 'diagnostic' then
    raise exception 'У клиента нет абонемента с диагностиками — сначала оформите продажу абонемента'
      using errcode = 'P0001', hint = 'no_diagnostics';
  end if;

  if v_cm is not null then
    -- Первое списание по абонементу «с первого посещения» (или более раннее,
    -- чем уже учтённое) — срок от даты этого занятия.
    if v_first_visit and (v_started is null or v_date < v_started) then
      update public.client_memberships cm
         set started_at = v_date,
             ends_at = case when m.duration_days is null then null
                            when cm.ends_at is not null and cm.started_at is not null
                              then cm.ends_at + (v_date - cm.started_at)
                            else v_date + m.duration_days end
        from public.memberships m
       where cm.id = v_cm and m.id = cm.membership_id;
    end if;
    perform public.packages_settle(new.client_id);
  end if;

  return new;
end;
$function$;

create or replace function public.staff_payouts_for(p_trainer uuid, p_shift integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_trainer uuid := p_trainer;
  v_shift integer := least(greatest(coalesce(p_shift, 0), -24), 0);
  v_format text;
  v_from date;
  v_to date;
  v_pay date;
  v_lessons jsonb;
  v_lessons_total numeric;
  v_lessons_count integer;
  v_shifts numeric;
  v_sales numeric;
  v_trial numeric;
  v_trial_count integer;
  v_adjustments jsonb;
  v_adjust_total numeric;
  v_upcoming integer;
  v_paid jsonb;
  v_sales_bonus numeric;
  v_extras jsonb;
  v_percent numeric;
begin
  if v_trainer is null then
    return null;
  end if;

  v_format := public.payroll_pay_format(v_trainer);
  select coalesce(r.sales_percent, 5) into v_percent
    from public.trainer_pay_rates r where r.trainer_id = v_trainer;
  v_percent := coalesce(v_percent, 5);

  select p.period_from, p.period_to, p.pay_on into v_from, v_to, v_pay
    from public.trainer_payout_period(v_format, v_shift) p;

  select coalesce(jsonb_agg(jsonb_build_object(
           'entry_id', l.entry_id,
           'starts_at', l.starts_at,
           'ends_at', l.ends_at,
           'kind', l.kind,
           'title', l.title,
           'studio_id', l.studio_id,
           'workout', case when w.id is null then null else jsonb_build_object(
             'id', w.id, 'name', w.name, 'color', w.color, 'translations', w.translations) end,
           'people', l.people,
           'unmarked', (select count(*)::integer from public.schedule_bookings b
                         where b.entry_id = l.entry_id and b.status = 'booked'),
           'amount', l.amount
         ) order by l.starts_at desc, l.entry_id), '[]'::jsonb),
         coalesce(sum(l.amount), 0), count(*)::integer
    into v_lessons, v_lessons_total, v_lessons_count
    from public.payroll_lesson_rows(v_from, v_to, array[v_trainer]) l
    left join public.workouts w on w.id = l.workout_id;

  select coalesce(sum(x.amount) filter (where x.kind = 'shift'), 0),
         coalesce(sum(x.amount) filter (where x.kind = 'sale'), 0),
         coalesce(sum(x.amount) filter (where x.kind = 'trial_bonus'), 0),
         coalesce(sum(x.units) filter (where x.kind = 'trial_bonus'), 0)::integer
    into v_shifts, v_sales, v_trial, v_trial_count
    from public.payroll_lines_for(v_from, v_to, array[v_trainer]) x;
  -- Процент сотрудника от поступивших платежей (по умолчанию 5 %) — как в
  -- «Зарплатах» админки.
  v_sales_bonus := round(v_sales * v_percent / 100, 2);

  -- То же по дням: смены, платежи по продажам (бонус — 5 % от суммы дня),
  -- абонементы после пробного. Занятия дня — в lessons.
  select coalesce(jsonb_agg(jsonb_build_object(
           'date', d.work_date, 'kind', d.kind, 'units', d.units, 'amount', d.amount,
           'bonus', case when d.kind = 'sale' then round(d.amount * v_percent / 100, 2) else d.amount end
         ) order by d.work_date, d.kind), '[]'::jsonb)
    into v_extras
    from (
      select x.work_date, x.kind, sum(x.units)::integer as units, sum(x.amount) as amount
        from public.payroll_lines_for(v_from, v_to, array[v_trainer]) x
       where x.kind in ('shift', 'sale', 'trial_bonus')
       group by x.work_date, x.kind
    ) d;

  select coalesce(jsonb_agg(jsonb_build_object(
           'kind', a.kind, 'amount', a.amount, 'reason', a.reason, 'adjusted_on', a.adjusted_on
         ) order by a.adjusted_on, a.created_at), '[]'::jsonb),
         coalesce(sum(case when a.kind = 'deduction' then -a.amount else a.amount end), 0)
    into v_adjustments, v_adjust_total
    from public.payroll_adjustments a
   where a.trainer_id = v_trainer and a.adjusted_on between v_from and v_to;

  -- Сколько занятий ещё впереди до конца периода (диагностики не оплачиваются).
  select count(*)::integer into v_upcoming
    from public.schedule_entries e
    join public.studios s on s.id = e.studio_id and s.format = 'packages'
    join public.schedule_entry_trainers et on et.entry_id = e.id
   where et.trainer_id = v_trainer
     and e.cancelled_at is null
     and e.kind <> 'diagnostic'
     and coalesce(e.ends_at, e.starts_at) > now()
     and (e.starts_at at time zone s.timezone)::date between v_from and v_to;

  select jsonb_build_object('amount', p.amount, 'paid_at', p.paid_at) into v_paid
    from public.payroll_payouts p
   where p.trainer_id = v_trainer and p.period_start = v_from and p.period_end = v_to;

  return jsonb_build_object(
    'format', v_format,
    'sales_percent', v_percent,
    'shift', v_shift,
    'period_from', v_from,
    'period_to', v_to,
    'pay_on', v_pay,
    'today', (now() at time zone public.network_tz())::date,
    'lessons', v_lessons,
    'lessons_count', v_lessons_count,
    'lessons_total', v_lessons_total,
    'shifts_total', v_shifts,
    'sales_total', v_sales,
    'sales_bonus', v_sales_bonus,
    'trial_bonus', v_trial,
    'trial_count', v_trial_count,
    'adjustments', v_adjustments,
    'extras', v_extras,
    'adjustments_total', v_adjust_total,
    'total', v_lessons_total + v_shifts + v_sales_bonus + v_trial + v_adjust_total,
    'upcoming_count', v_upcoming,
    'paid', v_paid
  );
end;
$function$;

create or replace function public.trainer_day_admins(p_days date[])
 RETURNS TABLE(shift_date date, studio_id uuid, trainer_id uuid, full_name text, photo_url text, telegram text, translations jsonb)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with me as (
    select public.app_trainer_of(auth.uid()) as trainer_id
  ),
  days as (
    select distinct d
      from unnest(coalesce(p_days, '{}'::date[])) with ordinality as u(d, n)
     where n <= 60 and d is not null
  ),
  work as (
    select distinct (e.starts_at at time zone public.studio_tz(e.studio_id))::date as day, e.studio_id
      from me
      join public.schedule_entry_trainers et on et.trainer_id = me.trainer_id
      join public.schedule_entries e on e.id = et.entry_id and e.cancelled_at is null
     where me.trainer_id is not null
       and (e.starts_at at time zone public.studio_tz(e.studio_id))::date in (select d from days)
  )
  select s.shift_date, s.studio_id, t.id, t.full_name, t.photo_url,
         nullif(btrim(t.telegram), ''), t.translations
    from work w
    join public.admin_shifts s on s.studio_id = w.studio_id and s.shift_date = w.day
    join public.studios st on st.id = s.studio_id and st.format = 'packages'
    join public.trainers t on t.id = s.trainer_id
   order by s.shift_date, s.studio_id, t.full_name, t.id
$function$;

create or replace function public.trainer_diagnostic_form(p_entry uuid, p_client uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_entry public.schedule_entries;
  v_client public.clients;
  v_mine public.body_diagnostics;
  v_prev public.body_diagnostics;
  v_birth date;
  v_studio text;
begin
  perform public.trainer_check_entry(p_entry);
  select * into v_entry from public.schedule_entries where id = p_entry;
  if v_entry.kind is distinct from 'diagnostic' or not public.body_diag_booked(p_entry, p_client) then
    raise exception 'not_a_diagnostic' using errcode = '22023';
  end if;
  select * into v_client from public.clients where id = p_client;
  select * into v_mine from public.body_diagnostics where entry_id = p_entry and client_id = p_client;
  select * into v_prev from public.body_diagnostics
   where client_id = p_client and (v_mine.id is null or id <> v_mine.id)
     and diagnostic_date <= (v_entry.starts_at at time zone public.studio_tz(v_entry.studio_id))::date
   order by diagnostic_date desc, created_at desc
   limit 1;
  select mp.birth_date into v_birth
    from public.member_profiles mp
   where v_client.user_id is not null and mp.user_id = v_client.user_id;
  select s.name into v_studio from public.studios s where s.id = v_entry.studio_id;

  return jsonb_build_object(
    'entry', jsonb_build_object(
      'id', v_entry.id,
      'studio_id', v_entry.studio_id,
      'studio_name', v_studio,
      'starts_at', v_entry.starts_at,
      'ends_at', v_entry.ends_at,
      'date', (v_entry.starts_at at time zone public.studio_tz(v_entry.studio_id))::date,
      'editable', v_entry.cancelled_at is null and now() <= v_entry.ends_at + interval '14 days'),
    'client', jsonb_build_object(
      'id', v_client.id,
      'name', coalesce(nullif(btrim(concat_ws(' ', v_client.first_name, v_client.last_name)), ''), v_client.full_name),
      'phone', v_client.phone,
      'birth_date', coalesce(v_birth, v_client.birthday::date)),
    'diagnostic', case when v_mine.id is null then null else public.body_diag_json(v_mine) end,
    'previous', case when v_prev.id is null then null else public.body_diag_json(v_prev) end);
end;
$function$;

create or replace function public.trainer_payout_period(p_format text, p_shift integer DEFAULT 0)
 RETURNS TABLE(period_from date, period_to date, pay_on date)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
declare
  v_today date := (now() at time zone public.network_tz())::date;
  v_day integer := extract(day from v_today)::integer;
  v_month date := date_trunc('month', v_today)::date;
  v_half integer;   -- 0 — первый период месяца, 1 — второй
  v_idx integer;    -- периоды подряд: месяц × 2 + половина
begin
  if p_format = 'progressive' then
    -- 26–10 (выплата 11-го) и 11–25 (26-го); с 26-го идёт период следующего месяца.
    if v_day >= 26 then
      v_month := (v_month + interval '1 month')::date;
      v_half := 0;
    else
      v_half := case when v_day <= 10 then 0 else 1 end;
    end if;
  else
    v_half := case when v_day <= 19 then 0 else 1 end;
  end if;

  v_idx := (extract(year from v_month)::integer * 12 + extract(month from v_month)::integer - 1) * 2
           + v_half + coalesce(p_shift, 0);
  v_month := make_date(v_idx / 24, (v_idx / 2) % 12 + 1, 1);
  v_half := v_idx % 2;

  if p_format = 'progressive' then
    if v_half = 0 then
      return query select (v_month - interval '1 month')::date + 25, v_month + 9, v_month + 10;
    else
      return query select v_month + 10, v_month + 24, v_month + 25;
    end if;
  elsif v_half = 0 then
    return query select v_month, v_month + 18, v_month + 19;
  else
    return query select v_month + 19, (v_month + interval '1 month')::date - 1,
                        (v_month + interval '1 month')::date;
  end if;
end;
$function$;

create or replace function public.trainer_save_diagnostic(p_entry uuid, p_client uuid, p_data jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_trainer uuid := public.trainer_check_entry(p_entry);
  v_entry public.schedule_entries;
  v_trainer_name text;
  v_id uuid;
  v_photos text[];
  v_skip boolean := coalesce((p_data ->> 'measure_skipped')::boolean, false);
  v_none boolean := coalesce((p_data ->> 'no_restrictions')::boolean, false);
  v_bend text := nullif(btrim(p_data ->> 'forward_bend'), '');
  p jsonb := coalesce(p_data, '{}'::jsonb);
begin
  select * into v_entry from public.schedule_entries where id = p_entry;
  if v_entry.kind is distinct from 'diagnostic' or not public.body_diag_booked(p_entry, p_client) then
    raise exception 'not_a_diagnostic' using errcode = '22023';
  end if;
  if v_entry.cancelled_at is not null or now() > v_entry.ends_at + interval '14 days' then
    raise exception 'diagnostic_closed' using errcode = '22023';
  end if;

  -- Обязательные поля — как в форме.
  if p ->> 'activity_level' is null then
    raise exception 'diagnostic_required:activity' using errcode = '22023';
  end if;
  if not v_none and jsonb_array_length(coalesce(p -> 'restrictions', '[]')) = 0
     and coalesce(btrim(p ->> 'restrictions_other'), '') = '' then
    raise exception 'diagnostic_required:restrictions' using errcode = '22023';
  end if;
  if jsonb_array_length(coalesce(p -> 'goals', '[]')) = 0 then
    raise exception 'diagnostic_required:goals' using errcode = '22023';
  end if;
  if coalesce(btrim(p ->> 'priority_today'), '') = '' then
    raise exception 'diagnostic_required:priority' using errcode = '22023';
  end if;
  if coalesce(p ->> 'balance_test', '') = '' then
    raise exception 'diagnostic_required:balance' using errcode = '22023';
  end if;
  if p ->> 'stage' is null then
    raise exception 'diagnostic_required:stage' using errcode = '22023';
  end if;
  if coalesce(btrim(p ->> 'rec_trainings'), '') = '' then
    raise exception 'diagnostic_required:rec_trainings' using errcode = '22023';
  end if;
  if jsonb_array_length(coalesce(p -> 'rec_directions', '[]')) = 0
     and coalesce(btrim(p ->> 'rec_focus'), '') = '' then
    raise exception 'diagnostic_required:rec_focus' using errcode = '22023';
  end if;

  -- Фото — только из папки этого клиента.
  select coalesce(array_agg(x), '{}') into v_photos
    from jsonb_array_elements_text(coalesce(p -> 'photo_paths', '[]')) x;
  if exists (select 1 from unnest(v_photos) x where x not like p_client::text || '/%' or x like '%..%') then
    raise exception 'diagnostic_bad_photo' using errcode = '22023';
  end if;

  select full_name into v_trainer_name from public.trainers where id = v_trainer;

  insert into public.body_diagnostics as d (
    client_id, entry_id, studio_id, trainer_id, trainer_name, diagnostic_date,
    birth_date, activity_level, emotional_level, emotional_comment, directions,
    no_restrictions, restrictions, restrictions_other, goals, priority_today,
    measure_skipped, chest_cm, waist_cm, hips_cm, weight_kg,
    balance_test, balance_comment, forward_bend, forward_bend_cm, forward_bend_comment,
    split_right_cm, split_left_cm, split_middle_cm, photo_paths,
    stage, rec_trainings, rec_directions, rec_focus, created_by)
  values (
    p_client, p_entry, v_entry.studio_id, v_trainer, v_trainer_name,
    (v_entry.starts_at at time zone public.studio_tz(v_entry.studio_id))::date,
    nullif(p ->> 'birth_date', '')::date,
    (p ->> 'activity_level')::smallint,
    nullif(p ->> 'emotional_level', '')::smallint,
    nullif(btrim(p ->> 'emotional_comment'), ''),
    array(select jsonb_array_elements_text(coalesce(p -> 'directions', '[]'))),
    v_none,
    case when v_none then '{}'::text[]
         else array(select jsonb_array_elements_text(coalesce(p -> 'restrictions', '[]'))) end,
    case when v_none then null else nullif(btrim(p ->> 'restrictions_other'), '') end,
    array(select jsonb_array_elements_text(coalesce(p -> 'goals', '[]'))),
    btrim(p ->> 'priority_today'),
    v_skip,
    case when v_skip then null else nullif(p ->> 'chest_cm', '')::numeric end,
    case when v_skip then null else nullif(p ->> 'waist_cm', '')::numeric end,
    case when v_skip then null else nullif(p ->> 'hips_cm', '')::numeric end,
    case when v_skip then null else nullif(p ->> 'weight_kg', '')::numeric end,
    p ->> 'balance_test',
    nullif(btrim(p ->> 'balance_comment'), ''),
    v_bend,
    case when v_bend = 'До пола не достаёт' then nullif(p ->> 'forward_bend_cm', '')::numeric end,
    nullif(btrim(p ->> 'forward_bend_comment'), ''),
    nullif(p ->> 'split_right_cm', '')::numeric,
    nullif(p ->> 'split_left_cm', '')::numeric,
    nullif(p ->> 'split_middle_cm', '')::numeric,
    v_photos,
    (p ->> 'stage')::smallint,
    btrim(p ->> 'rec_trainings'),
    array(select jsonb_array_elements_text(coalesce(p -> 'rec_directions', '[]'))),
    nullif(btrim(p ->> 'rec_focus'), ''),
    auth.uid())
  on conflict (entry_id, client_id) where entry_id is not null do update set
    trainer_id = excluded.trainer_id,
    trainer_name = excluded.trainer_name,
    diagnostic_date = excluded.diagnostic_date,
    birth_date = excluded.birth_date,
    activity_level = excluded.activity_level,
    emotional_level = excluded.emotional_level,
    emotional_comment = excluded.emotional_comment,
    directions = excluded.directions,
    no_restrictions = excluded.no_restrictions,
    restrictions = excluded.restrictions,
    restrictions_other = excluded.restrictions_other,
    goals = excluded.goals,
    priority_today = excluded.priority_today,
    measure_skipped = excluded.measure_skipped,
    chest_cm = excluded.chest_cm,
    waist_cm = excluded.waist_cm,
    hips_cm = excluded.hips_cm,
    weight_kg = excluded.weight_kg,
    balance_test = excluded.balance_test,
    balance_comment = excluded.balance_comment,
    forward_bend = excluded.forward_bend,
    forward_bend_cm = excluded.forward_bend_cm,
    forward_bend_comment = excluded.forward_bend_comment,
    split_right_cm = excluded.split_right_cm,
    split_left_cm = excluded.split_left_cm,
    split_middle_cm = excluded.split_middle_cm,
    photo_paths = excluded.photo_paths,
    stage = excluded.stage,
    rec_trainings = excluded.rec_trainings,
    rec_directions = excluded.rec_directions,
    rec_focus = excluded.rec_focus,
    updated_at = now()
  returning d.id into v_id;
  return v_id;
end;
$function$;

create or replace function public.transfer_client_membership(p_sale_id uuid, p_client_id uuid)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_sale public.sales%rowtype;
  v_cm public.client_memberships%rowtype;
  v_from public.clients%rowtype;
  v_to public.clients%rowtype;
  v_live record;
  v_status text;
begin
  select * into v_sale from public.sales where id = p_sale_id for update;
  if not found then
    raise exception 'Абонемент не найден';
  end if;
  if not public.is_trainer(auth.uid(), v_sale.studio_id) then
    raise exception 'Переоформить абонемент может только сотрудник клуба, где его продали'
      using errcode = '42501';
  end if;
  if not exists (select 1 from public.studios
                  where id = v_sale.studio_id and format = 'packages') then
    raise exception 'Переоформить можно только абонемент клуба с пакетами тренировок';
  end if;

  select * into v_to from public.clients where id = p_client_id;
  if not found or not public.studios_same_network(v_sale.studio_id, v_to.studio_id) then
    raise exception 'Клиент не найден в базе клубов';
  end if;
  if v_to.id = v_sale.client_id then
    raise exception 'Абонемент уже оформлен на этого клиента';
  end if;

  -- Обе карточки — под блокировкой в одном порядке (её же берёт
  -- packages_settle): параллельная продажа или отметка посещения не
  -- проскочит между проверкой и переносом.
  perform 1 from public.clients
   where id in (v_sale.client_id, v_to.id)
   order by id
     for update;
  select * into v_from from public.clients where id = v_sale.client_id;

  select * into v_cm from public.client_memberships
   where sale_id = v_sale.id
   order by created_at desc
   limit 1
     for update;
  if not found then
    raise exception 'По этой продаже нет абонемента — переоформлять нечего';
  end if;
  -- Действующий с прошедшим сроком «Абонементы» показывают истёкшим
  -- (client_packages_list.membership_state) — передавать нечего.
  if v_cm.status not in ('active', 'frozen', 'pending')
     or (v_cm.status = 'active' and v_cm.ends_at < public.studio_today(v_cm.studio_id)) then
    raise exception 'Переоформить можно только действующий, замороженный или ожидающий абонемент';
  end if;

  if exists (select 1 from public.sale_installments i
              where i.sale_id = v_sale.id and (not i.paid or i.refunded)) then
    raise exception 'Абонемент не оплачен полностью — переоформить можно только после того, как внесены все платежи';
  end if;

  if v_cm.status in ('active', 'frozen') then
    select cm.status, cm.ends_at, m.name
      into v_live
      from public.client_memberships cm
      left join public.memberships m on m.id = cm.membership_id
     where cm.client_id = v_to.id
       and cm.balance_kind = v_cm.balance_kind
       and cm.status in ('active', 'frozen')
     limit 1;
    if found then
      raise exception 'У клиента уже есть % абонемент «%»%: два живых абонемента одного вида у клиента быть не может',
        case when v_live.status = 'frozen' then 'замороженный' else 'действующий' end,
        coalesce(v_live.name, '—'),
        case when v_live.ends_at is not null
             then ' до ' || to_char(v_live.ends_at, 'DD.MM.YYYY') else '' end
        using errcode = '23505';
    end if;
  end if;

  update public.sales
     set client_id = v_to.id,
         transferred_from_client_id = v_from.id,
         transferred_from_name = nullif(btrim(
           coalesce(nullif(btrim(concat_ws(' ', v_from.last_name, v_from.first_name)), ''),
                    v_from.full_name, '')), ''),
         transferred_at = now(),
         transferred_by = auth.uid()
   where id = v_sale.id;
  update public.client_memberships set client_id = v_to.id where sale_id = v_sale.id;

  perform public.packages_settle(v_from.id);
  perform public.packages_settle(v_to.id);

  select status into v_status from public.client_memberships where id = v_cm.id;
  return json_build_object(
    'from_client_id', v_from.id,
    'to_client_id', v_to.id,
    'status', v_status
  );
end;
$function$;

revoke all on function public.push_trigger_vars(uuid, uuid, uuid, uuid, date, jsonb, timestamp with time zone)
  from public, anon, authenticated;

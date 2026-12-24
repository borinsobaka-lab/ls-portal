-- Скорость портала: списки клуба (2026-12-24, рефакторинг).
--
-- Права и цифры прежние, меняется цена запросов. Замеры — на локальной базе
-- (45 000 продаж, 12 клубов), цифры — в CLAUDE.md.
--
-- 1. JIT выключен: на коротких запросах портала Postgres дольше компилировал,
--    чем читал данные (журнал записей — 2,4 с вместо 0,2 с).
-- 2. «Абонементы» (client_packages_list): платежи и абонемент — подзапросами
--    колонок, а не LATERAL в from: считаются только у строк страницы, а не у
--    всех продаж сети; подсчёт числа строк их не считает вовсе.
-- 3. Политики RLS: права вызывающего — один раз на запрос (initplan), а не
--    is_trainer() на каждую строку.
-- 4. «Абонементы», NPS — один вызов на все клубы: packages_settle_studios
--    (true — что-то поменялось, список надо перечитать), nps_prompt_stats_for.
-- 5. «Заявки», «Обратная связь», NPS — постранично на сервере: вью
--    client_requests_list, feedback_list, nps_responses_list (с колонками для
--    сортировки) и сводка ответов nps_response_stats.

-- ---- 1. JIT -------------------------------------------------------------------

-- База — новым подключениям; роли — тем, под кем ходит PostgREST. Права на
-- чужую роль может не быть: тогда хватает остального.
do $$
declare
  v_role text;
begin
  -- Любой отказ — не помеха: Supabase защищает свои роли и отвечает
  -- не только insufficient_privilege, но и reserved_name.
  begin
    execute format('alter database %I set jit = off', current_database());
  exception when others then
    raise notice 'jit: база % — %', current_database(), sqlerrm;
  end;
  foreach v_role in array array['authenticator', 'authenticated', 'anon', 'service_role'] loop
    continue when not exists (select 1 from pg_roles where rolname = v_role);
    begin
      execute format('alter role %I set jit = off', v_role);
    exception when others then
      raise notice 'jit: роль % — %', v_role, sqlerrm;
    end;
  end loop;
end $$;

-- ---- 2. «Абонементы» ------------------------------------------------------------

create or replace view public.client_packages_list
with (security_invoker = true) as
select s.id,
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
       coalesce(cl.last_name, '') || ' ' || coalesce(cl.first_name, '') || ' '
         || coalesce(cl.full_name, '') || ' ' || coalesce(cl.phone, '') || ' '
         || coalesce(cl.phone2, '') || ' ' || coalesce(cl.email, '') || ' '
         || coalesce(m.name, '') || ' ' || coalesce(s.trainer_name, '') || ' '
         || coalesce(s.admin_name, '') as search_text,
       case when cl.id is null then null
            else json_build_object('id', cl.id, 'full_name', cl.full_name,
                   'first_name', cl.first_name, 'last_name', cl.last_name,
                   'phone', cl.phone, 'email', cl.email) end as clients,
       case when m.id is null then null
            else json_build_object('id', m.id, 'name', m.name, 'kind', m.kind,
                   'visits_count', m.visits_count, 'personal_count', m.personal_count,
                   'diagnostics_count', m.diagnostics_count) end as memberships,
       (select c.status from public.client_memberships c
         where c.sale_id = s.id order by c.created_at desc limit 1) as membership_status,
       (select c.visits_left from public.client_memberships c
         where c.sale_id = s.id order by c.created_at desc limit 1) as visits_left,
       (select c.personal_left from public.client_memberships c
         where c.sale_id = s.id order by c.created_at desc limit 1) as personal_left,
       (select c.ends_at from public.client_memberships c
         where c.sale_id = s.id order by c.created_at desc limit 1) as ends_at,
       (select case when count(i.id) = 0
                    then json_build_array(json_build_object('id', null, 'amount', s.total_amount,
                           'due_date', s.sold_at, 'paid', true, 'paid_at', s.sold_at,
                           'payment_method', s.payment_method, 'refunded', false))
                    else json_agg(json_build_object('id', i.id, 'amount', i.amount,
                           'due_date', i.due_date, 'paid', i.paid, 'paid_at', i.paid_at,
                           'payment_method', i.payment_method, 'refunded', i.refunded)
                           order by i.due_date, i.created_at) end
          from public.sale_installments i where i.sale_id = s.id) as payments,
       (select case when count(i.id) = 0 then s.total_amount
                    else coalesce(sum(i.amount) filter (where i.paid), 0) end
          from public.sale_installments i where i.sale_id = s.id) as paid_amount,
       (select min(i.due_date) from public.sale_installments i
         where i.sale_id = s.id and not i.paid and not i.refunded) as next_due_date,
       (select case
                 when p.refunded_count > 0
                      or (select c.status from public.client_memberships c
                           where c.sale_id = s.id order by c.created_at desc limit 1) = 'refunded'
                   then 'refunded'
                 when p.unpaid_count = 0 then 'paid'
                 when p.next_due < (now() at time zone st.timezone)::date then 'overdue'
                 when p.next_due <= (now() at time zone st.timezone)::date + 2 then 'soon'
                 else 'pending' end
          from (select min(i.due_date) filter (where not i.paid and not i.refunded) as next_due,
                       count(i.id) filter (where not i.paid and not i.refunded) as unpaid_count,
                       count(i.id) filter (where i.refunded) as refunded_count
                  from public.sale_installments i where i.sale_id = s.id) p) as payment_state,
       (select c.started_at from public.client_memberships c
         where c.sale_id = s.id order by c.created_at desc limit 1) as membership_started_at,
       coalesce((select c.starts_on_first_visit from public.client_memberships c
         where c.sale_id = s.id order by c.created_at desc limit 1), false) as starts_on_first_visit,
       s.source,
       s.promo_code,
       (select c.diagnostics_left from public.client_memberships c
         where c.sale_id = s.id order by c.created_at desc limit 1) as diagnostics_left,
       case when s.onec_ref is not null then 'import'
            when s.source = 'mobile' then 'mobile'
            else 'admin' end as added_via,
       s.seller_id,
       (select case when m.kind = 'personal' then c.personal_left else c.visits_left end
          from public.client_memberships c
         where c.sale_id = s.id order by c.created_at desc limit 1) as balance_left,
       (select case
                 when c.status = 'active' and coalesce(c.starts_on_first_visit, false)
                      and c.started_at is null then 'awaiting'
                 when c.status = 'active'
                      and c.ends_at < (now() at time zone st.timezone)::date then 'expired'
                 else c.status end
          from public.client_memberships c
         where c.sale_id = s.id order by c.created_at desc limit 1) as membership_state,
       st.name as studio_name,
       s.transferred_from_name,
       s.transferred_at
  from public.sales s
  join public.studios st on st.id = s.studio_id and st.format = 'packages'
  left join public.clients cl on cl.id = s.client_id
  left join public.memberships m on m.id = s.membership_id;

-- Порядок «новые сверху» по всем клубам сети (раздел показывает их вместе).
create index if not exists sales_sold_created_idx
  on public.sales (sold_at desc, created_at desc, id);

-- ---- 3. Политики: права — один раз на запрос ---------------------------------------

drop policy if exists "admin_shifts staff" on public.admin_shifts;
create policy "admin_shifts staff" on public.admin_shifts for all to authenticated
  using (studio_id = any ((select public.auth_staff_studio_ids())::uuid[])
         and (select public.has_admin_section(auth.uid(), 'staff')))
  with check (studio_id = any ((select public.auth_staff_studio_ids())::uuid[])
         and (select public.has_admin_section(auth.uid(), 'staff')));

drop policy if exists "cash_operations studio select" on public.cash_operations;
create policy "cash_operations studio select" on public.cash_operations for select to authenticated
  using (studio_id = any ((select public.auth_staff_studio_ids())::uuid[]));
drop policy if exists "cash_operations trainer write" on public.cash_operations;
create policy "cash_operations trainer write" on public.cash_operations for all to authenticated
  using (studio_id = any ((select public.auth_staff_studio_ids())::uuid[]))
  with check (studio_id = any ((select public.auth_staff_studio_ids())::uuid[]));

drop policy if exists "client_requests own select" on public.client_requests;
create policy "client_requests own select" on public.client_requests for select to authenticated
  using (user_id = (select auth.uid()));
drop policy if exists "client_requests staff" on public.client_requests;
create policy "client_requests staff" on public.client_requests for all to authenticated
  using (studio_id = any ((select public.auth_staff_studio_ids())::uuid[]))
  with check (studio_id = any ((select public.auth_staff_studio_ids())::uuid[]));

drop policy if exists "client_trainer_comments own or staff select" on public.client_trainer_comments;
create policy "client_trainer_comments own or staff select" on public.client_trainer_comments
  for select to authenticated
  using (user_id = (select auth.uid()) or (select public.is_staff(auth.uid())));
drop policy if exists "client_trainer_comments staff delete" on public.client_trainer_comments;
create policy "client_trainer_comments staff delete" on public.client_trainer_comments
  for delete to authenticated using ((select public.is_staff(auth.uid())));
drop policy if exists "client_trainer_comments staff update" on public.client_trainer_comments;
create policy "client_trainer_comments staff update" on public.client_trainer_comments
  for update to authenticated using ((select public.is_staff(auth.uid())))
  with check ((select public.is_staff(auth.uid())));

drop policy if exists "client_weights own" on public.client_weights;
create policy "client_weights own" on public.client_weights for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
drop policy if exists "client_weights staff read" on public.client_weights;
create policy "client_weights staff read" on public.client_weights for select to authenticated
  using (exists (select 1 from public.clients c
                  where c.user_id = client_weights.user_id
                    and c.studio_id = any ((select public.auth_staff_studio_ids())::uuid[])));

drop policy if exists "membership_freezes studio rw" on public.membership_freezes;
create policy "membership_freezes studio rw" on public.membership_freezes for all to authenticated
  using (studio_id = any ((select public.auth_staff_studio_ids())::uuid[]))
  with check (studio_id = any ((select public.auth_staff_studio_ids())::uuid[]));

drop policy if exists "other_sales studio rw" on public.other_sales;
create policy "other_sales studio rw" on public.other_sales for all to authenticated
  using (studio_id = any ((select public.auth_staff_studio_ids())::uuid[]))
  with check (studio_id = any ((select public.auth_staff_studio_ids())::uuid[]));

drop policy if exists "profiles self or trainer select" on public.profiles;
create policy "profiles self or trainer select" on public.profiles for select to authenticated
  using (id = (select auth.uid())
         or studio_id = any ((select public.auth_staff_studio_ids())::uuid[]));
drop policy if exists "profiles self or trainer update" on public.profiles;
create policy "profiles self or trainer update" on public.profiles for update to authenticated
  using (id = (select auth.uid())
         or studio_id = any ((select public.auth_staff_studio_ids())::uuid[]));

drop policy if exists "promo_codes studio read" on public.promo_codes;
create policy "promo_codes studio read" on public.promo_codes for select to authenticated
  using (studio_id = any ((select public.auth_staff_studio_ids())::uuid[]));
drop policy if exists "promo_codes studio write" on public.promo_codes;
create policy "promo_codes studio write" on public.promo_codes for all to authenticated
  using (studio_id = any ((select public.auth_staff_studio_ids())::uuid[]))
  with check (studio_id = any ((select public.auth_staff_studio_ids())::uuid[]));

drop policy if exists "refunds studio rw" on public.refunds;
create policy "refunds studio rw" on public.refunds for all to authenticated
  using (studio_id = any ((select public.auth_staff_studio_ids())::uuid[]))
  with check (studio_id = any ((select public.auth_staff_studio_ids())::uuid[]));

drop policy if exists "sale_items studio read" on public.sale_items;
create policy "sale_items studio read" on public.sale_items for select to authenticated
  using (studio_id = any ((select public.auth_staff_studio_ids())::uuid[]));
drop policy if exists "sale_items staff write" on public.sale_items;
create policy "sale_items staff write" on public.sale_items for all to authenticated
  using (studio_id = any ((select public.auth_staff_studio_ids())::uuid[]))
  with check (studio_id = any ((select public.auth_staff_studio_ids())::uuid[]));

drop policy if exists "trainer_reviews own select" on public.trainer_reviews;
create policy "trainer_reviews own select" on public.trainer_reviews for select to authenticated
  using (user_id = (select auth.uid())
         or (select public.has_admin_section(auth.uid(), 'staff')));

drop policy if exists "user_roles self or trainer select" on public.user_roles;
create policy "user_roles self or trainer select" on public.user_roles for select to authenticated
  using (user_id = (select auth.uid())
         or studio_id = any ((select public.auth_staff_studio_ids())::uuid[]));

-- ---- 4. Один вызов на все клубы --------------------------------------------------------

create or replace function public.packages_settle_studios(p_studio_ids uuid[])
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  -- Чужие клубы молча пропускаются: права — как у packages_settle_studio.
  v_studios uuid[] := array(
    select unnest(coalesce(p_studio_ids, '{}'))
    intersect
    select unnest(public.auth_staff_studio_ids()));
  v_clients uuid[];
  v_client uuid;
  v_before text;
  v_after text;
begin
  v_clients := array(
    select distinct cm.client_id from public.client_memberships cm
     where cm.studio_id = any (v_studios) and cm.status = 'pending');
  if cardinality(v_clients) = 0 then
    return false;
  end if;
  select string_agg(cm.id::text || cm.status, ',' order by cm.id) into v_before
    from public.client_memberships cm where cm.client_id = any (v_clients);
  -- Порядок клиентов — постоянный: два одновременных вызова не ждут друг друга.
  for v_client in select unnest(v_clients) order by 1 loop
    perform public.packages_settle(v_client);
  end loop;
  select string_agg(cm.id::text || cm.status, ',' order by cm.id) into v_after
    from public.client_memberships cm where cm.client_id = any (v_clients);
  return v_before is distinct from v_after;
end;
$$;
revoke all on function public.packages_settle_studios(uuid[]) from public, anon;
grant execute on function public.packages_settle_studios(uuid[]) to authenticated;
comment on function public.packages_settle_studios(uuid[]) is
  'Очередь продлений клубов вызывающего (packages_settle по ждущим); true — статусы абонементов поменялись.';

create or replace function public.nps_prompt_stats_for(p_studio_ids uuid[])
returns table (survey_type text, shown bigint, answered bigint, closed bigint)
language sql
stable
set search_path = public
as $$
  select p.survey_type, count(*), count(p.answered_at), count(p.closed_at)
    from public.nps_survey_prompts p
   where p.studio_id = any (p_studio_ids)
   group by p.survey_type
$$;
revoke all on function public.nps_prompt_stats_for(uuid[]) from public, anon;
grant execute on function public.nps_prompt_stats_for(uuid[]) to authenticated;
comment on function public.nps_prompt_stats_for(uuid[]) is
  'Показы NPS-опросов в приложении по типам, вместе по клубам (что видно вызывающему по RLS).';

-- ---- 5. Списки постранично ----------------------------------------------------------------

create or replace view public.client_requests_list
with (security_invoker = true) as
select r.id, r.studio_id, r.client_id, r.kind, r.goals, r.goal_other, r.comment,
       r.created_at, r.processed_at, r.processed_by_name,
       case when c.id is null then null
            else json_build_object('id', c.id, 'first_name', c.first_name,
                   'last_name', c.last_name, 'full_name', c.full_name,
                   'phone', c.phone, 'email', c.email, 'crm_link', c.crm_link) end as client,
       -- Только для сортировки.
       c.last_name as client_last_name, c.first_name as client_first_name,
       c.full_name as client_full_name,
       (r.processed_at is not null) as is_done,
       st.name as studio_name
  from public.client_requests r
  left join public.clients c on c.id = r.client_id
  left join public.studios st on st.id = r.studio_id;

create or replace view public.feedback_list
with (security_invoker = true) as
select f.*,
       -- Только для сортировки: оценка от «Плохо» к «Хорошо», тема — по подписи.
       case f.mood when 'negative' then 0 when 'neutral' then 1 when 'positive' then 2 end
         as mood_rank,
       case f.topic when 'other' then 1 when 'idea' then 2 when 'app' then 3 when 'staff' then 4
                    when 'thanks' then 5 when 'training' then 6 when 'cleanliness' then 7
                    else 8 end as topic_rank,
       st.name as studio_name
  from public.feedback f
  left join public.studios st on st.id = f.studio_id;

create or replace view public.nps_responses_list
with (security_invoker = true) as
select n.id, n.studio_id, n.score, n.client_name, n.comment, n.survey_type, n.handled,
       n.created_at, n.client_id, n.read_at, n.read_by_name,
       (n.read_at is not null) as is_read,
       -- 0 — критик (0–6), 1 — пассивный (7–8), 2 — промоутер (9–10).
       case when n.score >= 9 then 2 when n.score >= 7 then 1 else 0 end as category,
       case n.survey_type when 'general' then 1 when 'first_lessons' then 2
                          when 'first_month' then 3 when 'before_renewal' then 4
                          when 'after_return' then 5 else 6 end as survey_rank,
       st.name as studio_name
  from public.nps_responses n
  left join public.studios st on st.id = n.studio_id;

revoke all on public.client_requests_list, public.feedback_list, public.nps_responses_list
  from public, anon, authenticated;
grant select on public.client_requests_list, public.feedback_list, public.nps_responses_list
  to authenticated;

create or replace function public.nps_response_stats(p_studio_ids uuid[], p_tz text)
returns jsonb
language sql
stable
set search_path = public
as $$
  with tz as (
    select case when public.portal_tz_valid(p_tz) then p_tz else public.network_tz() end as name
  ), rows as (
    select n.studio_id, n.survey_type,
           case when n.created_at >= (date_trunc('month', now() at time zone tz.name)
                                      - interval '5 months') at time zone tz.name
                then to_char(n.created_at at time zone tz.name, 'YYYY-MM') end as month,
           count(*) filter (where n.score >= 9) as promoters,
           count(*) filter (where n.score >= 7 and n.score < 9) as passives,
           count(*) filter (where n.score < 7) as detractors,
           count(*) filter (where n.read_at is null) as unread
      from public.nps_responses n cross join tz
     where n.studio_id is null or n.studio_id = any (coalesce(p_studio_ids, '{}'))
     group by 1, 2, 3
  )
  select coalesce(jsonb_agg(to_jsonb(rows)), '[]'::jsonb) from rows
$$;
revoke all on function public.nps_response_stats(uuid[], text) from public, anon;
grant execute on function public.nps_response_stats(uuid[], text) to authenticated;
comment on function public.nps_response_stats(uuid[], text) is
  'Ответы NPS клубов (и без клуба) по клубу, опросу и месяцу: промоутеры, пассивные, критики, непрочитанные; month — последние 6 месяцев, раньше — null. Только видимое вызывающему (RLS).';

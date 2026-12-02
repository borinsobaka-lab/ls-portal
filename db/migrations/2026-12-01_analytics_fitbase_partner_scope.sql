-- Partner isolation for all FitBase network reports, including review/CSV.
-- Report permissions are still checked by each RPC. Only the data scope changes.
-- Admins and ordinary network staff keep their existing whole-network view.
-- Partner cities restrict connections. Explicit studio assignments narrow it
-- further, including for FitBase-only users. An expired assignment stays closed.
-- No tables, user assignments or existing function grants are changed.

create or replace function public.an_fb_report_ids()
returns bigint[]
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_user uuid := auth.uid();
  v_me jsonb := public.an_me_for(v_user);
  v_cities text[];
  v_ids bigint[];
begin
  if v_user is null or v_me is null then
    raise exception 'an_forbidden' using errcode = '42501';
  end if;
  if coalesce((v_me->>'admin')::boolean, false) then
    return null;
  end if;
  if jsonb_typeof(v_me->'partner_cities') = 'array' then
    v_cities := array(select jsonb_array_elements_text(v_me->'partner_cities'));
  end if;
  -- Check raw assignments as well: a changed domain/club must not turn a
  -- formerly restricted account into a whole-network viewer.
  if exists (select 1 from public.an_fb_user_studios where user_id = v_user) then
    v_ids := public.an_fb_mycity_ids(v_user);
    if cardinality(v_cities) > 0 then
      v_ids := array(select c.id from public.an_fb_connections c
                      where c.id = any (v_ids) and c.city = any (v_cities));
    end if;
    return v_ids;
  end if;
  if v_cities is not null then
    return array(select c.id from public.an_fb_connections c
                  where c.city = any (v_cities));
  end if;
  return null;
end;
$$;
revoke all on function public.an_fb_report_ids() from public, anon, authenticated;

create or replace function public.an_fb_report_connections()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with permitted as materialized (select public.an_fb_report_ids() as ids)
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', c.id, 'name', c.name, 'brand', c.brand, 'city', c.city,
           'domain', c.domain, 'club_id', c.club_id, 'studio_status', c.studio_status,
           'marketing_disabled', c.marketing_disabled, 'partner_name', c.partner_name,
           'synced_at', c.synced_at, 'sales_payments_at', c.sales_payments_at,
           'sales_state', c.sales_state, 'revenue_synced_at', c.revenue_synced_at,
           'revenue_from', c.revenue_from, 'revenue_to', c.revenue_to,
           'revenue_state', c.revenue_state)
         order by c.brand collate "C", c.city collate "C", c.name collate "C", c.id), '[]')
    from public.an_fb_connections c cross join permitted p
   where p.ids is null or c.id = any (p.ids);
$$;

create or replace function public.an_fb_revenue_data(p_from text, p_to text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_from date;
  v_to date;
  v_ids bigint[];
begin
  if not public.an_fb_report_allowed('fb.revenue') then
    raise exception 'an_forbidden' using errcode = '42501';
  end if;
  begin
    if coalesce(p_from, '') !~ '^\d{4}-\d{2}-\d{2}$' or coalesce(p_to, '') !~ '^\d{4}-\d{2}-\d{2}$' then
      raise exception 'bad';
    end if;
    v_from := p_from::date;
    v_to := p_to::date;
    if v_to < v_from or v_to - v_from > 2300 then
      raise exception 'bad';
    end if;
  exception when others then
    raise exception 'Проверьте фильтры и период выручки.' using errcode = '22023';
  end;
  v_ids := public.an_fb_report_ids();
  return jsonb_build_object(
    'admin', public.an_is_admin(auth.uid()),
    'connections', public.an_fb_report_connections(),
    'daily', (select coalesce(jsonb_agg(jsonb_build_array(d.connection_id, d.day, d.amount_cents)), '[]')
                from public.an_fb_revenue_daily d
                join public.an_fb_connections c on c.id = d.connection_id and c.club_id <> ''
               where d.day >= p_from and d.day <= p_to
                 and (v_ids is null or d.connection_id = any (v_ids))));
end;
$$;

create or replace function public.an_fb_sales_data()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_ids bigint[];
begin
  if not public.an_fb_report_allowed('fb.sales') then
    raise exception 'an_forbidden' using errcode = '42501';
  end if;
  v_ids := public.an_fb_report_ids();
  return jsonb_build_object(
    'connections', public.an_fb_report_connections(),
    'sales', (select coalesce(jsonb_agg(jsonb_build_array(s.connection_id, s.contract_id, s.client_id,
                                                          s.purchased_at, s.price_cents, s.paid_cents)), '[]')
                from public.an_fb_sales s
                join public.an_fb_connections c on c.id = s.connection_id and c.club_id <> ''
                 where v_ids is null or s.connection_id = any (v_ids)),
    'history', (select coalesce(jsonb_agg(jsonb_build_array(h.connection_id, h.contract_id, h.client_id,
                                                            h.purchased_at, h.price_cents)), '[]')
                  from public.an_fb_history h
                  join public.an_fb_connections c on c.id = h.connection_id and c.club_id <> ''
                 where v_ids is null or h.connection_id = any (v_ids)),
    'payments', (select coalesce(jsonb_agg(jsonb_build_array(p.connection_id, p.operation, p.step_id,
                                                             p.contract_id, p.client_id, p.pay_at, p.day,
                                                             p.amount_cents)), '[]')
                   from public.an_fb_payments p
                   join public.an_fb_connections c on c.id = p.connection_id and c.club_id <> ''
                 where v_ids is null or p.connection_id = any (v_ids)));
end;
$$;

create or replace function public.an_fb_marketing_data(p_brand text, p_from text, p_to text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
set extra_float_digits = 1
as $$
declare
  v_brand text := p_brand;
  v_from date;
  v_to date;
  v_lo bigint;
  v_hi bigint;
  v_ids bigint[];
begin
  if not public.an_fb_report_allowed('fb.marketing') then
    raise exception 'an_forbidden' using errcode = '42501';
  end if;
  v_ids := public.an_fb_report_ids();
  -- Их направление по умолчанию — первой студии с отчётом (ORDER BY brand).
  if v_brand is null or v_brand = '' then
    select c.brand into v_brand from public.an_fb_connections c
     where not c.marketing_disabled
       and (v_ids is null or c.id = any (v_ids))
     order by c.brand collate "C", c.city collate "C", c.name collate "C", c.id limit 1;
  end if;
  if v_brand is null or v_brand not in ('Lady Stretch', 'Lady Jump') then
    v_brand := 'Lady Stretch';
  end if;
  begin
    if coalesce(p_from, '') !~ '^\d{4}-\d{2}-\d{2}$' or coalesce(p_to, '') !~ '^\d{4}-\d{2}-\d{2}$' then
      raise exception 'bad';
    end if;
    v_from := p_from::date;
    v_to := p_to::date;
    if v_to < v_from or v_to - v_from >= 366 then
      raise exception 'bad';
    end if;
  exception when others then
    raise exception 'Выберите корректный период: начало не позже конца, не больше 366 дней.' using errcode = '22023';
  end;
  v_lo := extract(epoch from v_from::timestamp at time zone 'Europe/Moscow')::bigint;
  v_hi := extract(epoch from (v_to + 1)::timestamp at time zone 'Europe/Moscow')::bigint;
  return jsonb_build_object(
    'brand', v_brand,
    'from', v_from,
    'to', v_to,
    'connections', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', c.id, 'name', c.name, 'brand', c.brand, 'city', c.city,
               'domain', c.domain, 'club_id', c.club_id, 'partner_name', c.partner_name,
               'synced_at', c.synced_at, 'step_rules', c.step_rules, 'source_rules', c.source_rules,
               'sources', coalesce((select jsonb_agg(jsonb_build_object('id', s->'id', 'name', s->'name'))
                                      from jsonb_array_elements(case when jsonb_typeof(c.metadata->'sources') = 'array'
                                                                     then c.metadata->'sources' else '[]' end) s), '[]'))
             order by c.brand collate "C", c.city collate "C", c.name collate "C", c.id), '[]')
        from public.an_fb_connections c
       where not c.marketing_disabled
       and (v_ids is null or c.id = any (v_ids))),
    'leads', (
      select coalesce(jsonb_agg(jsonb_build_array(l.connection_id, l.lead_id, l.client_key, l.created_at,
                                                  l.step_id, l.source_id)
                                order by l.created_at, l.lead_id collate "C"), '[]')
        from public.an_fb_leads l
        join public.an_fb_connections c on c.id = l.connection_id
       where c.brand = v_brand and not c.marketing_disabled
         and (v_ids is null or c.id = any (v_ids))
         and l.created_at >= v_lo and l.created_at < v_hi),
    'budgets', (
      select coalesce(jsonb_agg(jsonb_build_array(r.city, r.platform_spent, r.lead_form_spent)), '[]')
        from public.an_vk_register_base(v_from, v_to) r
       where r.brand = v_brand
         and (v_ids is null or exists (
           select 1 from public.an_fb_connections c
            where c.id = any (v_ids) and c.brand = r.brand and c.city = r.city))));
end;
$$;

create or replace function public.an_fb_attendance_data(p_from text, p_to text, p_city text, p_studio text,
  p_training text, p_status text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_from date;
  v_to date;
  v_city text := coalesce(p_city, '');
  v_studio text := coalesce(p_studio, '');
  v_status text := coalesce(p_status, '');
  v_selected bigint[];
  v_calc jsonb;
  v_ids bigint[];
begin
  if not public.an_fb_report_allowed('fb.attendance') then
    raise exception 'an_forbidden' using errcode = '42501';
  end if;
  begin
    if coalesce(p_from, '') !~ '^\d{4}-\d{2}-\d{2}$' or coalesce(p_to, '') !~ '^\d{4}-\d{2}-\d{2}$' then
      raise exception 'bad';
    end if;
    v_from := p_from::date;
    v_to := p_to::date;
    if v_to < v_from or v_to - v_from >= 366 then
      raise exception 'bad';
    end if;
  exception when others then
    raise exception 'Выберите корректный период не больше 366 дней.' using errcode = '22023';
  end;
  if v_status not in ('', 'active', 'archived') then
    raise exception 'Проверьте фильтры.' using errcode = '22023';
  end if;

  v_ids := public.an_fb_report_ids();
  v_selected := public.an_fb_owner_ids(array(
    select c.id from public.an_fb_connections c
     where (v_ids is null or c.id = any (v_ids))
       and (v_city = '' or c.city = v_city)
       and (v_studio = '' or c.id::text = v_studio)
       and (v_status = '' or c.studio_status = v_status)));
  v_calc := public.an_fb_attendance_groups(v_from, v_to, v_selected, coalesce(p_training, ''));

  return jsonb_build_object(
    'from', v_from,
    'to', v_to,
    'pm_from', (v_from - interval '1 month')::date,
    'pm_to', (v_to - interval '1 month')::date,
    'py_from', (v_from - interval '1 year')::date,
    'py_to', (v_to - interval '1 year')::date,
    'admin', public.an_is_admin(auth.uid()),
    'connections', (
      select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'city', c.city,
               'brand', c.brand, 'club_id', c.club_id, 'studio_status', c.studio_status)
             order by c.brand collate "C", c.city collate "C", c.name collate "C", c.id), '[]')
        from public.an_fb_connections c
       where v_ids is null or c.id = any (v_ids)),
    'selected', public.an_fb_attendance_selected(v_selected),
    'trainings', v_calc -> 'trainings',
    'groups', v_calc -> 'groups',
    'unknown', v_calc -> 'unknown');
end;
$$;

create or replace function public.an_fb_trials_selected(p_city text, p_studio text, p_brand text)
returns bigint[]
language sql
stable
security definer
set search_path = public
as $$
  with permitted as materialized (select public.an_fb_report_ids() as ids)
  select coalesce(array_agg(s.id), '{}')
    from (select distinct on (c.domain, c.club_id) c.id
            from public.an_fb_connections c cross join permitted p
           where c.club_id <> '' and (p.ids is null or c.id = any (p.ids))
             and (coalesce(p_city, '') = '' or c.city = p_city)
             and (coalesce(p_studio, '') = '' or c.id::text = p_studio)
             and (coalesce(p_brand, '') = '' or c.brand = p_brand)
           order by c.domain, c.club_id, coalesce(c.attendance_synced_at, 0) desc, c.id desc) s;
$$;

create or replace function public.an_fb_trials_data(p_from text, p_to text, p_city text, p_studio text,
  p_brand text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_range daterange;
  v_sel bigint[];
  v_ids bigint[];
  v_core jsonb;
begin
  if not public.an_fb_report_allowed('fb.trials') then
    raise exception 'an_forbidden' using errcode = '42501';
  end if;
  v_range := public.an_fb_trials_window(p_from, p_to);
  if coalesce(p_brand, '') not in ('', 'Lady Jump', 'Lady Stretch') then
    raise exception 'Проверьте направление.' using errcode = '22023';
  end if;
  v_ids := public.an_fb_report_ids();
  v_sel := public.an_fb_trials_selected(p_city, p_studio, p_brand);
  v_core := public.an_fb_trials_core(v_range, v_sel);
  return jsonb_build_object(
    'from', lower(v_range),
    'to', upper(v_range) - 1,
    'now', extract(epoch from now())::bigint,
    'admin', public.an_is_admin(auth.uid()),
    'batch', (select jsonb_build_object(
                'active', b.active and b.updated_at >= now() - interval '30 minutes',
                'message', coalesce(b.payload ->> 'message', ''))
                from public.an_fb_batch b where b.id = 1 and v_ids is null),
    'connections', (
      select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'city', c.city, 'brand', c.brand)
             order by c.brand collate "C", c.city collate "C", c.name collate "C", c.id), '[]')
        from public.an_fb_connections c
       where v_ids is null or c.id = any (v_ids)),
    'selected', public.an_fb_trials_connections(v_sel),
    'records', v_core -> 'records',
    'sales', v_core -> 'sales',
    'payments', v_core -> 'payments',
    'review_count', v_core -> 'review_count');
end;
$$;

create or replace function public.an_fb_trials_review(p_from text, p_to text, p_city text, p_studio text,
  p_brand text, p_status text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_range daterange;
  v_sel bigint[];
  v_ids bigint[];
  v_status text := coalesce(p_status, '');
begin
  if not public.an_fb_report_allowed('fb.trials') then
    raise exception 'an_forbidden' using errcode = '42501';
  end if;
  v_range := public.an_fb_trials_window(p_from, p_to);
  if coalesce(p_brand, '') not in ('', 'Lady Jump', 'Lady Stretch')
     or v_status not in ('', 'registered', 'confirmed', 'visited', 'no_show', 'late_cancel', 'refused',
                         'waiting', 'pending_payment', 'unknown') then
    raise exception 'Проверьте направление и статус.' using errcode = '22023';
  end if;
  v_ids := public.an_fb_report_ids();
  v_sel := public.an_fb_trials_selected(p_city, p_studio, p_brand);
  return jsonb_build_object(
    'from', lower(v_range),
    'to', upper(v_range) - 1,
    'connections', (
      select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'city', c.city, 'brand', c.brand)
             order by c.brand collate "C", c.city collate "C", c.name collate "C", c.id), '[]')
        from public.an_fb_connections c
       where v_ids is null or c.id = any (v_ids)),
    'rows', (
      select coalesce(jsonb_agg(jsonb_build_array(c.name, c.city, c.brand, e.day, e.end_at, e.training_name,
               x.status, e.event_id, r.registration_id)), '[]')
        from public.an_fb_connections c
        cross join lateral (select public.an_fb_owner(c.domain, c.club_id) as owner,
                                   public.an_fb_effective_rules(c.attendance_rules) as rules) k
        join public.an_fb_records r on r.connection_id = c.id
        join public.an_fb_events e on e.connection_id = r.connection_id and e.event_id = r.event_id
        left join public.an_fb_trial_overrides o
          on o.connection_id = r.connection_id and o.registration_id = r.registration_id and o.owner = k.owner
        left join public.an_fb_trial_products p
          on p.connection_id = r.connection_id and p.kind = 'registration' and p.item_id = r.registration_id
        cross join lateral (select coalesce(k.rules ->> r.status, 'unknown') as status) x
       where c.id = any (v_sel)
         and e.day >= lower(v_range)::text and e.day <= (upper(v_range) - 1)::text
         and not e.cancelled
         and coalesce(o.kind::int, p.is_trial, -1) < 0
         and (v_status = '' or x.status = v_status))
  );
end;
$$;

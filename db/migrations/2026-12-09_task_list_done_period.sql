-- ============================================================================
-- Задачи: правки перед сдачей раздела (2026-12-09).
--
-- `task_list` (актуальное определение — здесь) — два новых параметра:
--   * `done_days` — вместе с открытыми отдать завершённые (`done`, не
--     отменённые) за последние N дней: канбан проекта показывает их в своей
--     стадии, а не теряет после «Завершить»;
--   * `completed_from` / `completed_to` — завершённые за период (день в
--     поясе человека): переход из отчёта руководителя «закрыто за период».
-- Остальное — как в 2026-11-08_zzzzzzzzz_task_tags.sql. Идемпотентно.
-- ============================================================================

create or replace function public.task_list(p jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := public.chat_require_portal();
  p0 jsonb := coalesce(p, '{}'::jsonb);
  v_role text := coalesce(nullif(p0->>'role', ''), 'all');
  v_all boolean := coalesce(p0->>'scope', '') = 'all' and public.access_has_right(auth.uid(), 'tasks.admin');
  v_show_done boolean := coalesce((p0->>'show_done')::boolean, false);
  v_statuses text[] := case when jsonb_typeof(p0->'statuses') = 'array' and jsonb_array_length(p0->'statuses') > 0
                            then array(select jsonb_array_elements_text(p0->'statuses')) end;
  v_deadline text := nullif(p0->>'deadline', '');
  v_creator uuid := nullif(p0->>'creator', '')::uuid;
  v_assignee uuid := nullif(p0->>'assignee', '')::uuid;
  v_batch uuid := nullif(p0->>'batch', '')::uuid;
  v_project uuid := nullif(p0->>'project', '')::uuid;
  v_project_ok boolean := false;
  v_team boolean := coalesce(p0->>'scope', '') = 'team';
  v_led uuid[] := '{}';
  v_q text := btrim(coalesce(p0->>'q', ''));
  v_num bigint;
  v_tsq tsquery;
  v_check boolean := coalesce((p0->>'checklist_mine')::boolean, false);
  v_sort text := coalesce(nullif(p0->>'sort', ''), 'deadline');
  v_tag uuid := nullif(p0->>'tag', '')::uuid;
  v_done_days integer := case when nullif(p0->>'done_days', '') is not null
                                then least(greatest((p0->>'done_days')::int, 1), 366) end;
  v_limit integer := least(greatest(coalesce((p0->>'limit')::int, 100), 1), 200);
  v_offset integer := greatest(coalesce((p0->>'offset')::int, 0), 0);
  v_tz text;
  v_today timestamptz;
  v_tomorrow timestamptz;
  v_week_end timestamptz;
  v_dfrom timestamptz;
  v_dto timestamptz;
  v_cfrom timestamptz;
  v_cto timestamptz;
  v_done_from timestamptz;
  v_done_to timestamptz;
  v_rows jsonb;
  v_count integer;
begin
  select coalesce(max(timezone), 'Europe/Moscow') into v_tz
    from public.portal_user_settings where user_id = v_uid;
  v_today := ((now() at time zone v_tz)::date)::timestamp at time zone v_tz;
  v_tomorrow := ((now() at time zone v_tz)::date + 1)::timestamp at time zone v_tz;
  v_week_end := (date_trunc('week', (now() at time zone v_tz)) + interval '7 days') at time zone v_tz;
  v_dfrom := (nullif(p0->>'deadline_from', '')::date)::timestamp at time zone v_tz;
  v_dto := (nullif(p0->>'deadline_to', '')::date + 1)::timestamp at time zone v_tz;
  v_cfrom := (nullif(p0->>'created_from', '')::date)::timestamp at time zone v_tz;
  v_cto := (nullif(p0->>'created_to', '')::date + 1)::timestamp at time zone v_tz;
  v_done_from := (nullif(p0->>'completed_from', '')::date)::timestamp at time zone v_tz;
  v_done_to := (nullif(p0->>'completed_to', '')::date + 1)::timestamp at time zone v_tz;
  if v_project is not null then
    v_project_ok := public.task_project_role(v_project, v_uid) is not null
                    or public.access_has_right(v_uid, 'tasks.admin');
    if not v_project_ok then
      raise exception 'project_forbidden' using errcode = '42501';
    end if;
  end if;
  if v_team then
    v_led := array_remove(public.task_led_user_ids(v_uid), v_uid);
  end if;
  if v_q ~ '^#?[0-9]{1,15}$' then
    v_num := ltrim(v_q, '#')::bigint;
  elsif v_q <> '' then
    v_tsq := public.kb_prefix_tsquery(v_q);
  end if;

  with mine as (
    select m.task_id, array_agg(m.role) as roles
      from public.task_members m where m.user_id = v_uid group by m.task_id
  ),
  base as (
    select mine.task_id, mine.roles from mine where not v_team and v_project is null
    union all
    select t.id, '{}'::text[] from public.tasks t
     where v_all and not v_team and v_project is null
       and not exists (select 1 from mine where mine.task_id = t.id)
    union all
    select t.id, coalesce((select mine.roles from mine where mine.task_id = t.id), '{}')
      from public.tasks t
     where v_project_ok and t.project_id = v_project
    union all
    select t.id, coalesce((select mine.roles from mine where mine.task_id = t.id), '{}')
      from public.tasks t
     where v_team and t.id in (select x.task_id from public.task_members x
                                where x.role in ('assignee', 'coassignee') and x.user_id = any (v_led))
  ),
  picked as (
    select t as task,
           row_number() over (
             order by (t.status in ('done', 'cancelled')),
                      case when t.status in ('done', 'cancelled') then t.completed_at end desc nulls last,
                      case when v_sort = 'urgent' then t.urgent end desc nulls last,
                      case when v_sort = 'created' then t.number end desc nulls last,
                      t.deadline asc nulls last, t.urgent desc, t.created_at desc, t.number desc) as rn
      from base join public.tasks t on t.id = base.task_id
     where (v_role = 'all' and (cardinality(base.roles) > 0 or v_all or v_project_ok or v_team)
            or v_role = 'do' and 'assignee' = any (base.roles)
            or v_role = 'help' and 'coassignee' = any (base.roles)
            or v_role = 'assigned' and 'creator' = any (base.roles) and not 'assignee' = any (base.roles)
            or v_role = 'watch' and 'watcher' = any (base.roles))
       and (v_show_done or v_statuses is not null or v_done_from is not null or v_done_to is not null
            or t.status not in ('done', 'cancelled')
            or v_done_days is not null and t.status = 'done'
               and t.completed_at >= now() - make_interval(days => v_done_days))
       and (v_done_from is null or t.status = 'done' and t.completed_at >= v_done_from)
       and (v_done_to is null or t.status = 'done' and t.completed_at < v_done_to)
       and (v_statuses is null or t.status = any (v_statuses))
       and (v_deadline is null
            or v_deadline = 'overdue' and t.deadline < now() and t.status not in ('done', 'cancelled')
            or v_deadline = 'today' and t.deadline >= v_today and t.deadline < v_tomorrow
            or v_deadline = 'week' and t.deadline >= v_today and t.deadline < v_week_end
            or v_deadline = 'none' and t.deadline is null
            or v_deadline = 'range' and (v_dfrom is null or t.deadline >= v_dfrom)
                                     and (v_dto is null or t.deadline < v_dto))
       and (v_creator is null or exists (select 1 from public.task_members x
                                          where x.task_id = t.id and x.role = 'creator' and x.user_id = v_creator))
       and (v_assignee is null or exists (select 1 from public.task_members x
                                           where x.task_id = t.id and x.role = 'assignee' and x.user_id = v_assignee))
       and (v_batch is null or t.batch_id = v_batch)
       and (v_tag is null or exists (select 1 from public.task_tag_links tl
                                      where tl.task_id = t.id and tl.tag_id = v_tag))
       and (v_cfrom is null or t.created_at >= v_cfrom)
       and (v_cto is null or t.created_at < v_cto)
       and (v_q = '' or (v_num is not null and t.number = v_num)
            or (v_tsq is not null and t.search @@ v_tsq))
       and (not v_check or exists (select 1 from public.task_checklist_items i
                                    where i.task_id = t.id and i.assignee_id = v_uid and i.done_at is null))
     order by rn
     limit v_limit + 1 offset v_offset
  )
  select coalesce(jsonb_agg(public.task_json(picked.task, v_uid) order by picked.rn), '[]'), count(*)
    into v_rows, v_count
    from picked;

  if v_count > v_limit then
    v_rows := v_rows - v_limit;
  end if;
  return jsonb_build_object('rows', v_rows, 'has_more', v_count > v_limit);
end;
$$;

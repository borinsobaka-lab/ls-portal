-- «Готово» досок задач копит все завершённые (решение владельца 2026-12-18)
-- и отдаёт их частями: task_plan_get — первые 50 завершённых «Моего плана»
-- (было 300 и дальше — ничего), следующие — task_plan_done(offset, limit)
-- (до 500 за вызов, has_more), когда колонку «Готово» долистали.
-- Актуальное определение task_plan_get — здесь.

CREATE OR REPLACE FUNCTION public.task_plan_get()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := public.chat_require_portal();
begin
  -- Первый раз — стартовые колонки.
  if not exists (select 1 from public.task_plan_columns where user_id = v_uid)
     and not exists (select 1 from public.task_plan_items where user_id = v_uid) then
    insert into public.task_plan_columns (user_id, title, sort_order)
    values (v_uid, 'В планах нужно сделать', 0), (v_uid, 'Запланировано', 1),
           (v_uid, 'В процессе', 2);
  end if;
  return jsonb_build_object(
    'columns', coalesce((
      select jsonb_agg(jsonb_build_object('id', c.id, 'title', c.title) order by c.sort_order, c.created_at)
        from public.task_plan_columns c where c.user_id = v_uid), '[]'::jsonb),
    'cards', coalesce((
      select jsonb_agg(x.card order by x.ord)
        from (
          select row_number() over (order by coalesce(i.sort_order, 2147483647),
                                             t.deadline nulls last, t.created_at) as ord,
                 jsonb_build_object(
                   'column_id', i.column_id, 'sort_order', coalesce(i.sort_order, 0),
                   'added', coalesce(i.added, false), 'task', public.task_json(t, v_uid),
                   'returned', case when ev.data->>'action' = 'return'
                                    then jsonb_build_object('comment', ev.reason, 'at', ev.created_at) end) as card
            from public.tasks t
            left join public.task_plan_items i on i.task_id = t.id and i.user_id = v_uid
            -- Последняя смена статуса: «вернули на доработку» — пометка на карточке.
            left join lateral (
              select e.data, e.reason, e.created_at from public.task_events e
               where e.task_id = t.id and e.kind = 'status'
               order by e.id desc limit 1) ev on t.status in ('new', 'in_progress', 'deferred')
           where t.status not in ('done', 'cancelled')
             and (exists (select 1 from public.task_members m
                           where m.task_id = t.id and m.user_id = v_uid and m.role in ('assignee', 'coassignee'))
                  or (coalesce(i.added, false) and cardinality(public.task_roles(t.id, v_uid)) > 0))
          union all
          select 1000000 + row_number() over (order by d.completed_at desc nulls last, d.created_at desc),
                 jsonb_build_object('column_id', null, 'sort_order', 0, 'added', d.added,
                                    'task', public.task_json(d.tr, v_uid))
            from (
              select t as tr, t.completed_at, t.created_at, coalesce(i.added, false) as added
                from public.tasks t
                left join public.task_plan_items i on i.task_id = t.id and i.user_id = v_uid
               where t.status = 'done'
                 and (exists (select 1 from public.task_members m
                               where m.task_id = t.id and m.user_id = v_uid and m.role in ('assignee', 'coassignee'))
                      or (coalesce(i.added, false) and cardinality(public.task_roles(t.id, v_uid)) > 0))
               order by t.completed_at desc nulls last, t.created_at desc
               limit 50) d
        ) x), '[]'::jsonb));
end;
$function$;

CREATE OR REPLACE FUNCTION public.task_plan_done(p_offset integer, p_limit integer DEFAULT 100)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := public.chat_require_portal();
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
  v_limit integer := least(greatest(coalesce(p_limit, 100), 1), 500);
  v_cards jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object('column_id', null, 'sort_order', 0, 'added', d.added,
                                               'task', public.task_json(d.tr, v_uid))
                            order by d.completed_at desc nulls last, d.created_at desc), '[]'::jsonb)
    into v_cards
    from (
      select t as tr, t.completed_at, t.created_at, coalesce(i.added, false) as added
        from public.tasks t
        left join public.task_plan_items i on i.task_id = t.id and i.user_id = v_uid
       where t.status = 'done'
         and (exists (select 1 from public.task_members m
                       where m.task_id = t.id and m.user_id = v_uid and m.role in ('assignee', 'coassignee'))
              or (coalesce(i.added, false) and cardinality(public.task_roles(t.id, v_uid)) > 0))
       order by t.completed_at desc nulls last, t.created_at desc
       limit v_limit + 1 offset v_offset) d;
  return jsonb_build_object(
    'cards', (select coalesce(jsonb_agg(c order by n), '[]'::jsonb)
                from jsonb_array_elements(v_cards) with ordinality x(c, n) where n <= v_limit),
    'has_more', jsonb_array_length(v_cards) > v_limit);
end;
$function$;

revoke all on function public.task_plan_done(integer, integer) from public, anon;
grant execute on function public.task_plan_done(integer, integer) to authenticated;

-- «Доработки» (dev_board): так же — первые 50 сделанных, дальше —
-- dev_board_done(offset, limit), когда колонку «Готово» долистали.
-- Актуальное определение dev_board — здесь.
CREATE OR REPLACE FUNCTION public.dev_board()
 RETURNS TABLE(id uuid, user_id uuid, author_name text, author_email text, page_path text, page_title text, message text, app_version text, user_agent text, viewport text, created_at timestamp with time zone, status text, status_at timestamp with time zone, resolved_at timestamp with time zone, resolved_by_name text, attachments jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
    select * from public.dev_board_done(0, 50);
end;
$function$;

CREATE OR REPLACE FUNCTION public.dev_board_done(p_offset integer, p_limit integer DEFAULT 100)
 RETURNS TABLE(id uuid, user_id uuid, author_name text, author_email text, page_path text, page_title text, message text, app_version text, user_agent text, viewport text, created_at timestamp with time zone, status text, status_at timestamp with time zone, resolved_at timestamp with time zone, resolved_by_name text, attachments jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not public.dev_can_view(auth.uid()) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return query
    select r.id, r.user_id, r.author_name, r.author_email, r.page_path, r.page_title,
           r.message, r.app_version, r.user_agent, r.viewport, r.created_at,
           r.status, r.status_at, r.resolved_at, r.resolved_by_name, r.attachments
      from public.portal_bug_reports r
     where r.status = 'done'
     order by coalesce(r.status_at, r.created_at) desc, r.id
     limit least(greatest(coalesce(p_limit, 100), 1), 500)
    offset greatest(coalesce(p_offset, 0), 0);
end;
$function$;

revoke all on function public.dev_board_done(integer, integer) from public, anon;
grant execute on function public.dev_board_done(integer, integer) to authenticated;

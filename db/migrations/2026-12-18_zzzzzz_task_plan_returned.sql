-- «Мой план»: пометка «Вернули на доработку» (решение владельца 2026-12-18).
-- Карточка открытой задачи, у которой последняя смена статуса — «Вернуть»
-- постановщиком, несёт returned {comment, at}; портал рисует её во
-- «Входящих» с комментарием. Этап «На проверке» (задачи в статусе review)
-- раскладывает сам портал — схема не менялась.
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
               limit 300) d
        ) x), '[]'::jsonb));
end;
$function$;

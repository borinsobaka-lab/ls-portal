-- Меню карточки на досках и цвет этапов «Моего плана» (решения владельца
-- 2026-12-18, по образцу его таск-трекера).
--
-- 1. Свой этап «Моего плана» — с цветом: полоска сверху колонки. Цвет — ключ
--    готового набора портала (`STAGE_COLORS` в apps/admin/src/lib/tasks/board.ts),
--    null — без цвета. Ставит владелец доски — `task_plan_column_color`;
--    `task_plan_get` отдаёт его у колонки.
-- 2. Удалить задачу (пункт «Удалить» меню карточки; раньше задачу можно было
--    только отменить) — `task_delete`: постановщик или тот, кто правит как
--    постановщик (руководитель, ведущий проекта, «Администратор задач»).
--    Файлы, уведомления — как у удалённой с проектом задачи
--    (`tasks_cleanup_ad`), подзадачи остаются без родительской.

alter table public.task_plan_columns add column if not exists color text;
alter table public.task_plan_columns drop constraint if exists task_plan_columns_color_check;
alter table public.task_plan_columns add constraint task_plan_columns_color_check
  check (color is null or color in ('green', 'yellow', 'orange', 'red', 'purple',
                                    'blue', 'sky', 'lime', 'pink', 'gray'));

create or replace function public.task_plan_column_color(p_id uuid, p_color text)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_uid uuid := public.chat_require_portal();
begin
  if p_color is not null and p_color not in ('green', 'yellow', 'orange', 'red', 'purple',
                                             'blue', 'sky', 'lime', 'pink', 'gray') then
    raise exception 'task_plan_column_invalid' using errcode = '22023';
  end if;
  update public.task_plan_columns set color = p_color where id = p_id and user_id = v_uid;
  if not found then
    raise exception 'task_plan_column_not_found' using errcode = '42501';
  end if;
end;
$$;
comment on function public.task_plan_column_color(uuid, text) is
  'Цвет своего этапа «Моего плана» (ключ набора портала, null — без цвета). Только владелец доски.';
revoke all on function public.task_plan_column_color(uuid, text) from public, anon;
grant execute on function public.task_plan_column_color(uuid, text) to authenticated;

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
      select jsonb_agg(jsonb_build_object('id', c.id, 'title', c.title, 'color', c.color)
                       order by c.sort_order, c.created_at)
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

create or replace function public.task_delete(p_task uuid)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_uid uuid;
  v_roles text[];
begin
  select uid, roles into v_uid, v_roles from public.task_require(p_task, 'boss');
  -- Открытые доски участников убирают карточку сразу.
  perform public.task_broadcast(p_task);
  delete from public.tasks where id = p_task;
end;
$$;
comment on function public.task_delete(uuid) is
  'Удалить задачу навсегда (меню карточки на досках): постановщик, руководитель, ведущий проекта, «Администратор задач». Файлы и уведомления уходят триггером tasks_cleanup_ad.';
revoke all on function public.task_delete(uuid) from public, anon;
grant execute on function public.task_delete(uuid) to authenticated;

-- «Что тестировать» → «Задачи»: новый пункт про меню карточки и цвет этапов
-- (раздел поменялся — правим и его чек-лист). Идемпотентно.
insert into public.dev_test_items (plan_id, key, title, details, sort_order)
select p.id, 'card_menu', 'Быстрые правки на досках',
       E'Удобно ли по правой кнопке на карточке (на телефоне — подержать и отпустить) поменять название, метки, участников и срок, не открывая задачу\n'
       'Пригодятся ли «Копировать карточку» и «Удалить»; помогают ли цвета своих этапов в «Моём плане» разобраться в доске',
       coalesce((select max(i.sort_order) + 1 from public.dev_test_items i where i.plan_id = p.id), 0)
  from public.dev_test_plans p
 where p.key = 'tasks'
on conflict (plan_id, key) do nothing;

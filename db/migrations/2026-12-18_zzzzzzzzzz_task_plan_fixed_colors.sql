-- Цвет постоянных этапов «Моего плана» — «Входящие» и «Готово» (решение
-- владельца 2026-12-18; свои этапы красятся с
-- 2026-12-18_zzzzzzzzz_task_card_menu_stage_colors.sql). У них нет строки в
-- `task_plan_columns`, поэтому цвет — отдельной строкой на человека и этап
-- (`task_plan_stage_colors`, закрыта браузеру); ставит RPC
-- `task_plan_stage_color`, `task_plan_get` отдаёт `fixed_colors`
-- ({"inbox": "green", "done": "blue"}).

create table if not exists public.task_plan_stage_colors (
  user_id uuid not null references auth.users(id) on delete cascade,
  stage text not null check (stage in ('inbox', 'done')),
  color text not null check (color in ('green', 'yellow', 'orange', 'red', 'purple',
                                       'blue', 'sky', 'lime', 'pink', 'gray')),
  primary key (user_id, stage)
);
alter table public.task_plan_stage_colors enable row level security;
revoke all on public.task_plan_stage_colors from public, anon, authenticated;

create or replace function public.task_plan_stage_color(p_stage text, p_color text)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_uid uuid := public.chat_require_portal();
begin
  if p_stage is null or p_stage not in ('inbox', 'done')
     or (p_color is not null and p_color not in ('green', 'yellow', 'orange', 'red', 'purple',
                                                 'blue', 'sky', 'lime', 'pink', 'gray')) then
    raise exception 'task_plan_column_invalid' using errcode = '22023';
  end if;
  if p_color is null then
    delete from public.task_plan_stage_colors where user_id = v_uid and stage = p_stage;
  else
    insert into public.task_plan_stage_colors (user_id, stage, color)
    values (v_uid, p_stage, p_color)
    on conflict (user_id, stage) do update set color = excluded.color;
  end if;
end;
$$;
comment on function public.task_plan_stage_color(text, text) is
  'Цвет постоянного этапа «Моего плана» (inbox — «Входящие», done — «Готово»; null — без цвета). Себе.';
revoke all on function public.task_plan_stage_color(text, text) from public, anon;
grant execute on function public.task_plan_stage_color(text, text) to authenticated;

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
    'fixed_colors', coalesce((
      select jsonb_object_agg(f.stage, f.color)
        from public.task_plan_stage_colors f where f.user_id = v_uid), '{}'::jsonb),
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

-- «Что тестировать» → «Задачи»: пункт про карточку задачи (закреплённое
-- название, крупный статус). Идемпотентно.
insert into public.dev_test_items (plan_id, key, title, details, sort_order)
select p.id, 'card_header', 'Карточка задачи при прокрутке',
       E'Удобно ли, что название длинной задачи остаётся сверху при прокрутке и по нажатию возвращает к началу\n'
       'Заметен ли статус задачи вверху карточки и понятно ли, что его можно сменить',
       coalesce((select max(i.sort_order) + 1 from public.dev_test_items i where i.plan_id = p.id), 0)
  from public.dev_test_plans p
 where p.key = 'tasks'
on conflict (plan_id, key) do nothing;

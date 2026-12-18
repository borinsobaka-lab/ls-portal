-- Задачи: правки перед запуском на сеть (решения владельца 2026-12-18).
--
-- 1. Регулярные задачи не застревают: task_recurrence_tick брал из очереди
--    первые 100 подошедших, а регулярные в режиме «Ждать» с незакрытой
--    прошлой задачей оставались в начале очереди — при сотне таких остальные
--    не ставились никому. Ждущие в выборку больше не попадают (прошлую
--    закроют — встанут в очередь со своим прежним next_run_at).
-- 2. Постановщику — «Задача завершена» и у задач «отдельно каждому»
--    (batch_id): раньше о завершении такой задачи он не узнавал вовсе.
-- 3. Перенос из «Входящих» в другой этап (кроме «Готово») ставит новой
--    задаче статус «В работе»: в «Моём плане» (task_plan_place — из
--    «Входящих», то есть без места или без колонки) и на доске проекта
--    (task_set_stage — из первого этапа). Только тому, кто может начать
--    задачу (постановщик, ведущий, исполнитель, соисполнитель).
-- 4. Возвращённая на доработку или возобновлённая задача (из «На проверке»,
--    «Завершена», «Отменена» — в работу) снова во «Входящих»: на доске
--    проекта — первый этап (tasks_done_stage_bu), в «Моём плане» у всех —
--    без колонки (tasks_reopen_plan_au).
-- Актуальные определения task_set_status, task_recurrence_tick,
-- task_plan_place, task_set_stage, tasks_done_stage_bu — здесь.

CREATE OR REPLACE FUNCTION public.task_set_status(p_task uuid, p_action text, p_comment text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  r record;
  t public.tasks;
  v_boss boolean;
  v_worker boolean;
  v_to text;
  v_who uuid;
begin
  select * into r from public.task_require(p_task, 'view');
  select * into t from public.tasks where id = p_task for update;
  v_boss := r.roles && array['creator', 'manager'];
  v_worker := v_boss or r.roles && array['assignee', 'coassignee'];

  if p_action = 'start' and v_worker and t.status in ('new', 'deferred') then
    v_to := 'in_progress';
  elsif p_action = 'defer' and v_worker and t.status in ('new', 'in_progress') then
    v_to := 'deferred';
  elsif p_action = 'complete' and (v_boss or 'assignee' = any (r.roles))
        and t.status in ('new', 'in_progress', 'deferred') then
    v_to := case when t.requires_review and not v_boss then 'review' else 'done' end;
  elsif p_action = 'accept' and v_boss and t.status = 'review' then
    v_to := 'done';
  elsif p_action = 'return' and v_boss and t.status in ('review', 'done') then
    if t.status = 'review' and coalesce(btrim(p_comment), '') = '' then
      raise exception 'task_comment_required' using errcode = '22023';
    end if;
    v_to := 'in_progress';
  elsif p_action = 'cancel' and v_boss and t.status not in ('done', 'cancelled') then
    v_to := 'cancelled';
  elsif p_action = 'reopen' and (v_boss or 'assignee' = any (r.roles)) and t.status in ('done', 'cancelled') then
    v_to := 'in_progress';
  else
    raise exception 'task_status_forbidden' using errcode = '42501';
  end if;
  -- «Нужен результат»: завершить — только с написанным результатом.
  if p_action = 'complete' and t.result_required and t.result_text is null then
    raise exception 'task_result_required' using errcode = '22023';
  end if;

  update public.tasks
     set status = v_to,
         completed_at = case when v_to in ('done', 'cancelled') then now() end
   where id = p_task;
  perform public.task_event(p_task, r.uid, 'status',
    jsonb_build_object('from', t.status, 'to', v_to, 'action', p_action), p_comment);

  if v_to = 'review' then
    for v_who in select user_id from public.task_members where task_id = p_task and role = 'creator' loop
      perform public.task_notify(p_task, v_who, 'task.review', 'Задача ждёт проверки', r.uid, 'mine');
    end loop;
  elsif v_to = 'done' and p_action = 'accept' then
    for v_who in select user_id from public.task_members where task_id = p_task and role = 'assignee' loop
      perform public.task_notify(p_task, v_who, 'task.accepted', 'Задача принята', r.uid, 'all');
    end loop;
  elsif v_to = 'done' then
    for v_who in select user_id from public.task_members where task_id = p_task and role = 'creator' loop
      perform public.task_notify(p_task, v_who, 'task.done', 'Задача завершена', r.uid, 'all');
    end loop;
  elsif p_action = 'return' then
    for v_who in select user_id from public.task_members where task_id = p_task and role = 'assignee' loop
      perform public.task_notify(p_task, v_who, 'task.returned', 'Задачу вернули на доработку', r.uid, 'mine');
    end loop;
  end if;

  -- Родительской задаче — строка истории о завершённой подзадаче.
  if t.parent_id is not null and v_to in ('done', 'cancelled') then
    perform public.task_event(t.parent_id, r.uid, 'subtask_status',
      jsonb_build_object('number', t.number, 'title', t.title, 'to', v_to));
    perform public.task_broadcast(t.parent_id);
  end if;
  perform public.task_touch(p_task, r.uid);
  select * into t from public.tasks where id = p_task;
  return public.task_json(t, r.uid, true);
end;
$function$;


CREATE OR REPLACE FUNCTION public.task_recurrence_tick(p_now timestamp with time zone default now())
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  rc public.task_recurrences;
  v_last public.tasks;
  v_task uuid;
  n integer := 0;
begin
  -- «После закрытия»: прежняя закрыта — назначить следующий запуск.
  update public.task_recurrences r
     set next_run_at = (((t.completed_at at time zone r.tz)::date
                         + coalesce((r.rule->>'after_days')::int, 0)) + r.at_time) at time zone r.tz
    from public.tasks t
   where r.active and r.rule->>'freq' = 'after_close' and r.next_run_at is null
     and t.id = r.last_task_id and t.status in ('done', 'cancelled');

  -- «Ждать»: пока прошлая не закрыта, регулярная в выборку не попадает —
  -- иначе ждущие занимали бы всю пачку и остальные не ставились бы никому.
  for rc in
    select r.* from public.task_recurrences r
     where r.active and r.next_run_at is not null and r.next_run_at <= p_now
       and not (r.mode = 'wait' and exists (
             select 1 from public.tasks lt
              where lt.id = r.last_task_id and lt.status not in ('done', 'cancelled')))
     order by r.next_run_at
     limit 100
     for update of r skip locked
  loop
    select * into v_last from public.tasks where id = rc.last_task_id;
    if found and v_last.status not in ('done', 'cancelled') then
      if rc.mode = 'wait' then
        continue;
      end if;
      update public.tasks set status = 'cancelled', completed_at = p_now where id = v_last.id;
      perform public.task_event(v_last.id, null, 'status',
        jsonb_build_object('from', v_last.status, 'to', 'cancelled', 'action', 'skip'),
        'Пропущена: пришло время следующей регулярной задачи');
      perform public.task_broadcast(v_last.id);
    end if;
    begin
      v_task := public.task_recurrence_run(rc.task, rc.owner_id, rc.id, p_now);
      update public.task_recurrences
         set last_task_id = v_task, last_run_at = p_now, last_error = null,
             next_run_at = case when rule->>'freq' = 'after_close' then null
                                else (public.task_rec_next(rule, (p_now at time zone tz)::date) + at_time)
                                     at time zone tz end
       where id = rc.id;
      n := n + 1;
    exception when others then
      -- Задача больше не ставится (ушёл исполнитель, нет доступа к проекту) —
      -- выключаем, причина видна владельцу.
      update public.task_recurrences set active = false, last_error = left(sqlerrm, 300) where id = rc.id;
    end;
  end loop;
  return n;
end;
$function$;
revoke all on function public.task_recurrence_tick(timestamptz) from public, anon, authenticated;
grant execute on function public.task_recurrence_tick(timestamptz) to service_role;

create or replace function public.task_plan_place(p_column uuid, p_tasks uuid[])
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := public.chat_require_portal();
  t uuid;
  i integer := 0;
  v_roles text[];
  v_from_inbox boolean;
begin
  if p_column is not null
     and not exists (select 1 from public.task_plan_columns where id = p_column and user_id = v_uid) then
    raise exception 'task_plan_column_not_found' using errcode = '42501';
  end if;
  if cardinality(coalesce(p_tasks, '{}')) > 500 then
    raise exception 'task_plan_invalid' using errcode = '22023';
  end if;
  foreach t in array coalesce(p_tasks, '{}') loop
    v_roles := public.task_roles(t, v_uid);
    if cardinality(v_roles) = 0 then
      raise exception 'task_not_found' using errcode = '42501';
    end if;
    -- Была во «Входящих»: места нет или колонки нет.
    v_from_inbox := not exists (select 1 from public.task_plan_items
                                 where user_id = v_uid and task_id = t and column_id is not null);
    insert into public.task_plan_items (user_id, task_id, column_id, sort_order, added)
    values (v_uid, t, p_column, i,
            not exists (select 1 from public.task_members m
                         where m.task_id = t and m.user_id = v_uid and m.role in ('assignee', 'coassignee')))
    on conflict (user_id, task_id) do update
      set column_id = excluded.column_id, sort_order = excluded.sort_order, updated_at = now();
    -- Из «Входящих» в свой этап — новая задача «В работе».
    if p_column is not null and v_from_inbox
       and v_roles && array['creator', 'manager', 'assignee', 'coassignee']
       and exists (select 1 from public.tasks where id = t and status = 'new') then
      perform public.task_set_status(t, 'start');
    end if;
    i := i + 1;
  end loop;
end;
$$;

create or replace function public.task_set_stage(p_task uuid, p_stage uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  r record;
  t public.tasks;
  v_title text;
  v_first uuid;
  v_last uuid;
begin
  select * into r from public.task_require(p_task, 'worker');
  select * into t from public.tasks where id = p_task for update;
  select title into v_title from public.task_stages where id = p_stage and project_id = t.project_id;
  if v_title is null then
    raise exception 'stage_not_found' using errcode = '22023';
  end if;
  if t.stage_id is not distinct from p_stage then
    return;
  end if;
  v_first := public.task_stage_edge(t.project_id, false);
  v_last := public.task_stage_edge(t.project_id, true);
  update public.tasks set stage_id = p_stage, updated_at = now() where id = p_task;
  perform public.task_event(p_task, r.uid, 'stage',
    jsonb_build_object('from', (select title from public.task_stages where id = t.stage_id), 'to', v_title));
  -- Из «Входящих» в рабочий этап (не «Готово») — новая задача «В работе».
  if t.status = 'new' and coalesce(t.stage_id, v_first) is not distinct from v_first
     and p_stage is distinct from v_first and p_stage is distinct from v_last then
    perform public.task_set_status(p_task, 'start');
  end if;
  perform public.task_broadcast(p_task);
end;
$$;

-- Этап проекта по статусу: завершена — «Готово»; вернули в работу
-- (с проверки, из завершённых или отменённых) — «Входящие».
CREATE OR REPLACE FUNCTION public.tasks_done_stage_bu()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if new.project_id is not null then
    if new.status = 'done' and old.status is distinct from 'done' then
      new.stage_id := coalesce(public.task_stage_edge(new.project_id, true), new.stage_id);
    elsif old.status in ('review', 'done', 'cancelled')
          and new.status in ('new', 'in_progress', 'deferred') then
      new.stage_id := coalesce(public.task_stage_edge(new.project_id, false), new.stage_id);
    end if;
  end if;
  return new;
end;
$function$;

-- «Мой план»: вернули в работу — у всех снова во «Входящих».
create or replace function public.tasks_reopen_plan_au()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if old.status in ('review', 'done', 'cancelled') and new.status in ('new', 'in_progress', 'deferred') then
    update public.task_plan_items set column_id = null, updated_at = now()
     where task_id = new.id and column_id is not null;
  end if;
  return null;
end;
$$;
revoke all on function public.tasks_reopen_plan_au() from public, anon, authenticated;
drop trigger if exists tasks_reopen_plan_au on public.tasks;
create trigger tasks_reopen_plan_au after update of status on public.tasks
  for each row execute function public.tasks_reopen_plan_au();

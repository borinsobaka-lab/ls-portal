-- Уведомления задач — правки перед запуском на сеть (решения владельца
-- 2026-12-18):
-- 1. «Вам поставили задачу», «ждёт проверки», «вернули на доработку» —
--    своей строкой ленты (group_key 'task:<id>:<вид>'): раньше все события
--    задачи склеивались в одну строку, и следующее (комментарий, перенос
--    срока) затирало «Вам поставили задачу».
-- 2. Соисполнителям — и «срок через час», «просрочена» (task_tick), и
--    «вернули на доработку» (task_set_status), как исполнителю.
-- 3. Исполнитель записал результат, задача ещё в работе — постановщику
--    task.result «Исполнитель записал результат» с текстом (task_set_result).
-- Актуальные определения task_notify, task_tick, task_set_status,
-- task_set_result — здесь.

CREATE OR REPLACE FUNCTION public.task_notify(p_task uuid, p_user uuid, p_kind text, p_title text, p_actor uuid, p_level text DEFAULT 'mine'::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  t public.tasks;
  v_notify text;
  v_title text := p_title;
  v_body text;
  v_line text[] := '{}';
  v_project text;
  v_reason text;
begin
  if p_user is null or p_user = p_actor then
    return;
  end if;
  select * into t from public.tasks where id = p_task;
  if not found then
    return;
  end if;
  select notify into v_notify from public.task_user_state where task_id = p_task and user_id = p_user;
  v_notify := coalesce(v_notify, 'all');
  if p_kind <> 'task.reminder' and (v_notify = 'none' or (v_notify = 'mine' and p_level = 'all')) then
    return;
  end if;

  if t.urgent and p_kind in ('task.assigned', 'task.soon', 'task.overdue', 'task.reminder', 'task.returned') then
    v_title := 'Срочно: ' || lower(left(p_title, 1)) || substr(p_title, 2);
  end if;

  v_body := t.title;

  -- Вторая строка: срок и проект.
  if p_kind = 'task.deadline' then
    v_line := v_line || coalesce('Новый срок: ' || public.notif_when_text(t.deadline, p_user), 'Срок снят');
  elsif p_kind not in ('task.done', 'task.accepted') and t.deadline is not null then
    v_line := v_line || ('Срок: ' || public.notif_when_text(t.deadline, p_user));
  end if;
  if t.project_id is not null then
    select title into v_project from public.task_projects where id = t.project_id;
    if v_project is not null then
      v_line := v_line || ('Проект: ' || v_project);
    end if;
  end if;
  if cardinality(v_line) > 0 then
    v_body := v_body || E'\n' || array_to_string(v_line, ' · ');
  end if;

  -- Третья строка: что сказали.
  if p_kind = 'task.returned' then
    select nullif(btrim(e.reason), '') into v_reason
      from public.task_events e
     where e.task_id = p_task and e.kind = 'status'
     order by e.id desc
     limit 1;
    if v_reason is not null then
      v_body := v_body || E'\nКомментарий: ' || left(v_reason, 300);
    end if;
  elsif p_kind in ('task.review', 'task.done', 'task.result') and nullif(btrim(t.result_text), '') is not null then
    v_body := v_body || E'\nРезультат: ' || left(btrim(t.result_text), 300);
  end if;

  -- «Поставили», «на проверку», «вернули» — своей строкой ленты: следующее
  -- событие задачи (комментарий, срок) их не затирает.
  perform public.notif_send(p_user, p_kind, v_title, v_body,
                            '/tasks/' || t.number, p_actor,
                            case when p_kind in ('task.assigned', 'task.review', 'task.returned')
                                 then 'task:' || p_task || ':' || p_kind
                                 else 'task:' || p_task end);
end;
$function$;

CREATE OR REPLACE FUNCTION public.task_tick(p_now timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  r record;
  v_soon integer := 0;
  v_overdue integer := 0;
  v_reminders integer := 0;
  v_digests integer := 0;
  v_local timestamp;
begin
  -- Срок через час — исполнителю и соисполнителям (если задачу ставили не впритык).
  for r in
    update public.tasks t set soon_notified_at = p_now
     where t.id in (select id from public.tasks
                     where status in ('new', 'in_progress') and soon_notified_at is null
                       and deadline > p_now and deadline <= p_now + interval '1 hour'
                       and created_at < deadline - interval '1 hour'
                     limit 500)
    returning t.id
  loop
    perform public.task_notify(r.id, m.user_id, 'task.soon', 'Срок задачи через час', null, 'mine')
       from public.task_members m where m.task_id = r.id and m.role in ('assignee', 'coassignee');
    v_soon := v_soon + 1;
  end loop;

  -- Просрочена — один раз, исполнителю и соисполнителям.
  for r in
    update public.tasks t set overdue_notified_at = p_now
     where t.id in (select id from public.tasks
                     where status not in ('done', 'cancelled') and overdue_notified_at is null
                       and deadline <= p_now
                     limit 500)
    returning t.id, t.status
  loop
    if r.status in ('new', 'in_progress', 'deferred') then
      perform public.task_notify(r.id, m.user_id, 'task.overdue', 'Задача просрочена', null, 'mine')
         from public.task_members m where m.task_id = r.id and m.role in ('assignee', 'coassignee');
      perform public.task_broadcast(r.id);
      v_overdue := v_overdue + 1;
    end if;
  end loop;

  -- Свои напоминания.
  for r in
    update public.task_reminders rm set sent_at = p_now
     where rm.id in (select id from public.task_reminders
                      where sent_at is null and remind_at <= p_now limit 500)
    returning rm.task_id, rm.user_id
  loop
    if exists (select 1 from public.tasks where id = r.task_id and status not in ('done', 'cancelled'))
       and cardinality(public.task_roles(r.task_id, r.user_id)) > 0 then
      perform public.task_notify(r.task_id, r.user_id, 'task.reminder', 'Напоминание о задаче', null, 'mine');
      v_reminders := v_reminders + 1;
    end if;
  end loop;

  -- Сводка постановщику: просроченное у исполнителей, раз в день с 9:00 его
  -- времени.
  for r in
    select m.user_id, count(*) as n,
           coalesce(max(s.timezone), 'Europe/Moscow') as tz
      from public.task_members m
      join public.tasks t on t.id = m.task_id
      left join public.portal_user_settings s on s.user_id = m.user_id
      left join public.task_user_state st on st.task_id = t.id and st.user_id = m.user_id
     where m.role = 'creator'
       and t.status in ('new', 'in_progress', 'deferred') and t.deadline < p_now
       and coalesce(st.notify, 'all') = 'all'
       and not exists (select 1 from public.task_members a
                        where a.task_id = t.id and a.role = 'assignee' and a.user_id = m.user_id)
     group by m.user_id
  loop
    v_local := p_now at time zone r.tz;
    continue when extract(hour from v_local) < 9;
    continue when exists (select 1 from public.task_digest_log
                           where user_id = r.user_id and day = v_local::date);
    insert into public.task_digest_log (user_id, day) values (r.user_id, v_local::date);
    perform public.notif_send(r.user_id, 'task.digest', 'Просроченные задачи у исполнителей',
      r.n || ' ' || case when r.n % 10 = 1 and r.n % 100 <> 11 then 'задача просрочена'
                         when r.n % 10 between 2 and 4 and r.n % 100 not between 12 and 14
                              then 'задачи просрочены'
                         else 'задач просрочено' end,
      '/tasks?role=assigned&deadline=overdue', null, 'taskdigest');
    v_digests := v_digests + 1;
  end loop;
  delete from public.task_digest_log where day < (p_now - interval '30 days')::date;

  return jsonb_build_object('recurring', public.task_recurrence_tick(p_now), 'soon', v_soon, 'overdue', v_overdue, 'reminders', v_reminders,
                            'digests', v_digests);
end;
$function$;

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
    for v_who in select user_id from public.task_members where task_id = p_task and role in ('assignee', 'coassignee') loop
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

CREATE OR REPLACE FUNCTION public.task_set_result(p_task uuid, p_text text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  r record;
  t public.tasks;
  v_text text := nullif(btrim(coalesce(p_text, '')), '');
begin
  select * into r from public.task_require(p_task, 'worker');
  select * into t from public.tasks where id = p_task for update;
  if char_length(v_text) > 5000 then
    raise exception 'task_result_invalid' using errcode = '22023';
  end if;
  if v_text is distinct from t.result_text then
    update public.tasks
       set result_text = v_text,
           result_by = case when v_text is null then null else r.uid end,
           result_at = case when v_text is null then null else now() end
     where id = p_task;
    perform public.task_event(p_task, r.uid, 'result',
      jsonb_build_object('cleared', v_text is null));
    -- Постановщику — что получилось, пока задача в работе (при завершении
    -- результат и так придёт в «Задача завершена» / «ждёт проверки»).
    if v_text is not null and t.status in ('new', 'in_progress', 'deferred') then
      perform public.task_notify(p_task, m.user_id, 'task.result', 'Исполнитель записал результат', r.uid, 'all')
         from public.task_members m where m.task_id = p_task and m.role = 'creator';
    end if;
    perform public.task_touch(p_task, r.uid);
  end if;
  select * into t from public.tasks where id = p_task;
  return public.task_json(t, r.uid, true);
end;
$function$;

-- Удалённая задача уносит и свои отдельные строки ленты («поставили»,
-- «на проверку», «вернули» — ключ 'task:<id>:<вид>').
CREATE OR REPLACE FUNCTION public.tasks_cleanup_ad()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  perform public.storage_purge_enqueue_prefix('task-files', old.id::text || '/');
  perform public.storage_purge_enqueue_prefix('kb-media', 'tasks/' || old.id::text || '/');
  delete from public.notif_items
   where group_key = 'task:' || old.id::text
      or group_key like 'task:' || old.id::text || ':%'
      or url = '/tasks/' || old.number
      or url like '/tasks/' || old.number || '?%';
  return null;
end;
$function$;

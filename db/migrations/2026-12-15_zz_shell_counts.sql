-- Счётчики каркаса одним запросом и события вместо опросов (2026-12-15).
--
-- 1) portal_shell_counts — всё, что рейка и меню показывают значками, одним
--    ответом. Раньше открытый портал спрашивал каждый счётчик своим запросом
--    и по своему таймеру (чаты, задачи, календарь, уведомления, «Академия»,
--    сообщения об ошибках). Внутри — те же функции, что портал вызывал по
--    отдельности: цифры совпадают один в один. Часть, которую посчитать не
--    удалось или на которую нет права, — null, остальные приходят.
-- 2) Событие Realtime «shell» в личную тему: «пересчитай такие-то счётчики».
--    Им закрыты места, где счётчик менялся без события: уведомления
--    прочитаны на другом устройстве, задача открыта на другом устройстве,
--    сообщение об ошибке пришло или разобрано.
-- 3) Тишина чата, включённая на другом устройстве, — событие «chat» себе
--    (счётчик делит чаты на обычные и «без звука»).

-- 1. Событие «пересчитай счётчики» ---------------------------------------------

create or replace function public.portal_shell_broadcast(p_user uuid, p_parts text[])
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_user is null or to_regprocedure('realtime.send(jsonb,text,text,boolean)') is null then
    return;
  end if;
  -- Сбой Realtime само действие не ломает: счётчик догонит страховочный опрос.
  begin
    perform realtime.send(jsonb_build_object('type', 'shell', 'parts', to_jsonb(p_parts)),
                          'shell', 'user:' || p_user::text, true);
  exception when others then
    null;
  end;
end;
$$;

revoke all on function public.portal_shell_broadcast(uuid, text[]) from public, anon, authenticated;
grant execute on function public.portal_shell_broadcast(uuid, text[]) to service_role;

-- 2. Счётчики каркаса -------------------------------------------------------------

-- p_parts — какие части нужны (null — все): notifications, chats, tasks,
-- calendar, academy, bugs. В ответе — только запрошенные ключи.
create or replace function public.portal_shell_counts(p_parts text[] default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_out jsonb := '{}'::jsonb;
  v_part text;
  v_value jsonb;
begin
  if v_uid is null or not public.is_portal_user(v_uid) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  foreach v_part in array coalesce(
    p_parts, array['notifications', 'chats', 'tasks', 'calendar', 'academy', 'bugs'])
  loop
    v_value := null;
    begin
      case v_part
        when 'notifications' then v_value := to_jsonb(public.notif_unread_count());
        when 'chats' then v_value := public.chat_unread_summary();
        when 'tasks' then v_value := public.task_counters();
        when 'calendar' then v_value := public.cal_counters();
        when 'academy' then v_value := public.acad_access();
        when 'bugs' then
          -- Только суперадминистратору; остальным — null, а не ноль.
          if public.access_has_right(v_uid, 'portal.admin') then
            v_value := to_jsonb(public.portal_bug_reports_open_count());
          end if;
        else
          continue;
      end case;
    exception when others then
      -- Одна часть не посчиталась — остальные всё равно приходят.
      v_value := null;
    end;
    v_out := v_out || jsonb_build_object(v_part, v_value);
  end loop;
  return v_out;
end;
$$;

revoke all on function public.portal_shell_counts(text[]) from public, anon;
grant execute on function public.portal_shell_counts(text[]) to authenticated, service_role;

-- 3. Уведомления прочитаны — событие своим вкладкам и устройствам -----------------

-- Прежнее определение — 2026-11-07_zz_portal_notifications.sql.
create or replace function public.notif_mark_read(p_ids uuid[] default null)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_n integer;
begin
  update public.notif_items
     set read_at = now()
   where user_id = auth.uid()
     and read_at is null
     and (p_ids is null or id = any (p_ids));
  get diagnostics v_n = row_count;
  if v_n > 0 then
    perform public.portal_shell_broadcast(auth.uid(), array['notifications']);
  end if;
  return v_n;
end;
$$;

-- 4. Задача открыта — «есть новое» гаснет и на других устройствах ----------------

-- Прежнее определение — 2026-11-08_zz_tasks.sql. Событие — только когда
-- задача и правда была «с новым»: повторное открытие ничего не шлёт.
create or replace function public.task_get(p_number bigint)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := public.chat_require_portal();
  t public.tasks;
  v_unseen boolean;
begin
  select * into t from public.tasks where number = p_number;
  if not found or cardinality(public.task_roles(t.id, v_uid)) = 0 then
    raise exception 'task_not_found' using errcode = '42501';
  end if;
  if exists (select 1 from public.task_members where task_id = t.id and user_id = v_uid) then
    v_unseen := not exists (select 1 from public.task_user_state s
                             where s.task_id = t.id and s.user_id = v_uid
                               and s.seen_at >= t.activity_at);
    insert into public.task_user_state (task_id, user_id, seen_at) values (t.id, v_uid, now())
    on conflict (task_id, user_id) do update set seen_at = now();
    if v_unseen then
      perform public.portal_shell_broadcast(v_uid, array['tasks']);
    end if;
  end if;
  return public.task_json(t, v_uid, true);
end;
$$;

-- 5. Тишина чата — событие себе ----------------------------------------------------

-- Прежнее определение — 2026-11-08_chats.sql.
create or replace function public.chat_set_notify(p_chat uuid, p_notify text, p_muted_until timestamptz default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := public.chat_require_portal();
begin
  if p_notify not in ('all', 'mentions', 'none') then
    raise exception 'chat_notify_invalid' using errcode = '22023';
  end if;
  update public.chat_members set notify = p_notify, muted_until = p_muted_until
   where chat_id = p_chat and user_id = v_uid;
  if not found then
    raise exception 'chat_forbidden' using errcode = '42501';
  end if;
  perform public.chat_broadcast(p_chat, jsonb_build_object('type', 'chat'), array[v_uid]);
end;
$$;

-- 6. Сообщения об ошибках — событие суперадминистраторам --------------------------

create or replace function public.portal_bug_reports_shell_aiud()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.portal_shell_broadcast(r.user_id, array['bugs'])
     from public.access_user_rights r
    where r.portal and 'portal.admin' = any (r.rights);
  return null;
end;
$$;

revoke all on function public.portal_bug_reports_shell_aiud() from public, anon, authenticated;

drop trigger if exists portal_bug_reports_shell_aiud on public.portal_bug_reports;
create trigger portal_bug_reports_shell_aiud
  after insert or update or delete on public.portal_bug_reports
  for each statement execute function public.portal_bug_reports_shell_aiud();

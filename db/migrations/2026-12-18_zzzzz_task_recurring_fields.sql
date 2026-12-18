-- Регулярные задачи: «Нужен результат», теги, напоминание (решение
-- владельца 2026-12-18, как у обычной постановки). Поля — в
-- task_recurrences.task: result_required (task_create_as понимал его и
-- раньше), tags (id task_tags, до 10; ставит task_recurrence_run каждой
-- поставленной задаче, удалённые теги пропускаются), reminder
-- {before_minutes} — постановщику, только при сроке (иначе отбрасывается:
-- без срока task_put_reminder падал бы и выключал регулярную).
-- Актуальные определения task_recurrence_run и task_recurrence_save — здесь.

CREATE OR REPLACE FUNCTION public.task_recurrence_run(p_task jsonb, p_owner uuid, p_recurrence uuid, p_now timestamp with time zone DEFAULT now())
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  s public.portal_user_settings;
  v_tz text;
  v_deadline timestamptz;
  v_day date;
  r jsonb;
begin
  select * into s from public.portal_user_settings where user_id = p_owner;
  v_tz := coalesce(s.timezone, 'Europe/Moscow');
  if p_task ? 'deadline_days' and nullif(p_task->>'deadline_days', '') is not null then
    v_day := public.work_add_days((p_now at time zone v_tz)::date, (p_task->>'deadline_days')::int);
    v_deadline := (v_day + coalesce(nullif(p_task->>'deadline_time', '')::time, s.workday_end, '18:00'::time))
                  at time zone v_tz;
  end if;
  r := public.task_create_as(p_owner,
         (p_task - 'deadline_days' - 'deadline_time' - 'tags' - 'reminder')
         || jsonb_build_object('deadline', v_deadline, 'recurrence_id', p_recurrence)
         -- «В момент срока» (0 минут) — напоминание ровно в срок: у
         -- task_reminders.before_minutes минимум 1.
         || case when v_deadline is not null and jsonb_typeof(p_task->'reminder') = 'object' then
              jsonb_build_object('reminder',
                case when coalesce((p_task->'reminder'->>'before_minutes')::int, 0) = 0
                     then jsonb_build_object('remind_at', v_deadline)
                     else jsonb_build_object('before_minutes', (p_task->'reminder'->>'before_minutes')::int) end)
            else '{}'::jsonb end);
  -- Теги — каждой поставленной (удалённые теги пропускаются).
  insert into public.task_tag_links (task_id, tag_id, added_by)
  select (x->>'id')::uuid, g.id, p_owner
    from jsonb_array_elements(r->'tasks') x
    cross join public.task_tags g
   where g.id = any (public.task_uuid_array(p_task->'tags'))
  on conflict do nothing;
  return (r->'tasks'->0->>'id')::uuid;
end;
$function$;

CREATE OR REPLACE FUNCTION public.task_recurrence_save(p_id uuid, p jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := public.chat_require_portal();
  v_id uuid := p_id;
  v_task jsonb := case when jsonb_typeof(p->'task') = 'object' then p->'task' end;
  v_rule jsonb := p->'rule';
  v_time time := coalesce(nullif(p->>'at_time', '')::time, '09:00');
  v_tz text;
  v_next timestamptz;
  v_active boolean := coalesce((p->>'active')::boolean, true);
begin
  if v_task is null and v_id is not null then
    select r.task into v_task from public.task_recurrences r where r.id = v_id and r.owner_id = v_uid;
  end if;
  if v_task is null or char_length(btrim(coalesce(v_task->>'title', ''))) not between 1 and 300 then
    raise exception 'task_title_invalid' using errcode = '22023';
  end if;
  if octet_length(v_task::text) > 200000 then
    raise exception 'task_too_large' using errcode = '22023';
  end if;
  v_task := v_task - 'recurrence_id' - 'deadline' - 'source' - 'parent_id' - 'files';
  -- Теги — до 10 существующих; напоминание — только «за N минут до срока»
  -- и только при сроке.
  if v_task ? 'tags' then
    v_task := jsonb_set(v_task, '{tags}', coalesce((
      select jsonb_agg(g.id) from (
        select g.id from public.task_tags g
         where g.id = any (public.task_uuid_array(v_task->'tags')) limit 10) g), '[]'::jsonb));
  end if;
  if jsonb_typeof(v_task->'reminder') = 'object'
     and nullif(v_task->>'deadline_days', '') is not null
     and coalesce((v_task->'reminder'->>'before_minutes')::int, -1) between 0 and 10080 then
    v_task := jsonb_set(v_task, '{reminder}',
      jsonb_build_object('before_minutes', (v_task->'reminder'->>'before_minutes')::int));
  else
    v_task := v_task - 'reminder';
  end if;
  if nullif(v_task->>'project_id', '') is not null
     and public.task_project_role((v_task->>'project_id')::uuid, v_uid) is null
     and not public.access_has_right(v_uid, 'tasks.admin') then
    raise exception 'project_forbidden' using errcode = '42501';
  end if;
  if v_rule is null or not public.task_rec_valid(v_rule) then
    raise exception 'recurrence_invalid' using errcode = '22023';
  end if;
  select coalesce(max(timezone), 'Europe/Moscow') into v_tz
    from public.portal_user_settings where user_id = v_uid;
  v_next := case when coalesce((p->>'start_now')::boolean, false) then now()
                 else public.task_recurrence_first_run(v_rule, v_time, v_tz, now()) end;
  if v_id is null then
    if (select count(*) from public.task_recurrences where owner_id = v_uid) >= 100 then
      raise exception 'too_many_recurrences' using errcode = '22023';
    end if;
    insert into public.task_recurrences (task, owner_id, rule, at_time, tz, mode, active, next_run_at)
    values (v_task, v_uid, v_rule, v_time, v_tz, coalesce(nullif(p->>'mode', ''), 'wait'), v_active, v_next)
    returning id into v_id;
  else
    update public.task_recurrences
       set task = v_task, rule = v_rule, at_time = v_time, tz = v_tz,
           mode = coalesce(nullif(p->>'mode', ''), mode), active = v_active, next_run_at = v_next,
           last_error = null
     where id = v_id and owner_id = v_uid;
    if not found then
      raise exception 'recurrence_forbidden' using errcode = '42501';
    end if;
  end if;
  return v_id;
end;
$function$;

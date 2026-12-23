-- ============================================================================
-- Повтор прямо из формы задачи и своя аватарка (решения владельца 2026-12-24)
--
-- 1. task_recurrence_save принимает p.first_tasks — уже поставленные задачи,
--    которые становятся первыми в расписании: окно «Новая задача» ставит
--    задачу и сразу задаёт ей повтор, у поставленной задачи «Повтор»
--    включают в карточке. Задачи — только свои (постановщик — вызывающий) и
--    ещё не регулярные. Следующая — в ближайший день расписания после
--    сегодняшнего: сегодняшняя уже поставлена.
--    «После закрытия» с открытой последней задачей ждёт её закрытия и после
--    правки расписания (раньше правка ставила следующую сразу, как закроют,
--    без «через N дней»).
-- 2. Свою аватарку меняет любой человек портала — и сотрудник УК без клуба.
--
-- Идемпотентно.
-- ============================================================================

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
  v_first uuid[] := public.task_uuid_array(p->'first_tasks');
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
  if cardinality(v_first) > 0 then
    if v_id is not null or cardinality(v_first) > 200 or exists (
         select 1 from unnest(v_first) f(id)
          where not exists (
                select 1 from public.tasks t
                  join public.task_members m on m.task_id = t.id and m.user_id = v_uid and m.role = 'creator'
                 where t.id = f.id and t.recurrence_id is null and t.parent_id is null)) then
      raise exception 'recurrence_forbidden' using errcode = '42501';
    end if;
    v_next := case when v_rule->>'freq' = 'after_close' then null
                   else (public.task_rec_next(v_rule, (now() at time zone v_tz)::date) + v_time)
                        at time zone v_tz end;
  elsif v_id is not null and v_rule->>'freq' = 'after_close' and exists (
          select 1 from public.task_recurrences r join public.tasks t on t.id = r.last_task_id
           where r.id = v_id and t.status not in ('done', 'cancelled')) then
    v_next := null;
  end if;
  if v_id is null then
    if (select count(*) from public.task_recurrences where owner_id = v_uid) >= 100 then
      raise exception 'too_many_recurrences' using errcode = '22023';
    end if;
    insert into public.task_recurrences (task, owner_id, rule, at_time, tz, mode, active, next_run_at)
    values (v_task, v_uid, v_rule, v_time, v_tz, coalesce(nullif(p->>'mode', ''), 'wait'), v_active, v_next)
    returning id into v_id;
    if cardinality(v_first) > 0 then
      update public.tasks set recurrence_id = v_id where id = any (v_first);
      update public.task_recurrences set last_task_id = v_first[1], last_run_at = now() where id = v_id;
    end if;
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

drop policy if exists "avatars staff folder insert" on storage.objects;
create policy "avatars staff folder insert" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = 'staff'
    and (public.is_staff((select auth.uid())) or public.is_portal_user((select auth.uid())))
  );

-- Задачи без шаблонов (решение владельца 2026-12-17): вкладки «Шаблоны»,
-- «Из шаблона» в постановке и «Сохранить как шаблон» в карточке больше нет.
-- Регулярная задача теперь сама хранит поля задачи (`task_recurrences.task`
-- — то, что раньше лежало в шаблоне: название, описание, исполнители,
-- чек-листы, срок «через N рабочих дней», проект). Действующие регулярные
-- получают поля своего шаблона; затем шаблоны удаляются: таблица
-- `task_templates`, RPC `task_templates_list`, `task_template_save` /
-- `_delete` / `_visible` / `_editable`, `task_from_template`.
-- Актуальные определения `task_recurrence_save`, `task_recurrence_run`
-- (новая, внутренняя), `task_recurrence_tick`, `task_recurrences_list`,
-- `storage_file_referenced`, `kb_file_gc_candidates` — здесь.

-- 1. Поля задачи — в регулярной ----------------------------------------------
alter table public.task_recurrences add column if not exists task jsonb not null default '{}'::jsonb;
alter table public.task_recurrences drop constraint if exists task_recurrences_task_check;
alter table public.task_recurrences add constraint task_recurrences_task_check
  check (jsonb_typeof(task) = 'object');

do $$
begin
  if exists (select 1 from information_schema.columns
              where table_schema = 'public' and table_name = 'task_recurrences'
                and column_name = 'template_id')
     and to_regclass('public.task_templates') is not null then
    execute $q$
      update public.task_recurrences r
         set task = tp.task || jsonb_build_object(
                      'project_id', coalesce(tp.project_id::text, tp.task->>'project_id'))
        from public.task_templates tp
       where tp.id = r.template_id and r.task = '{}'::jsonb
    $q$;
  end if;
end $$;

-- 2. Функции регулярных без шаблона --------------------------------------------
drop function if exists public.task_from_template(uuid, uuid, uuid, timestamptz);

create or replace function public.task_recurrence_run(p_task jsonb, p_owner uuid, p_recurrence uuid,
                                                      p_now timestamptz default now())
 returns uuid
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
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
         (p_task - 'deadline_days' - 'deadline_time')
         || jsonb_build_object('deadline', v_deadline, 'recurrence_id', p_recurrence));
  return (r->'tasks'->0->>'id')::uuid;
end;
$function$;

create or replace function public.task_recurrence_save(p_id uuid, p jsonb)
 returns uuid
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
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
  v_task := v_task - 'recurrence_id' - 'deadline' - 'source' - 'parent_id';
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

create or replace function public.task_recurrence_tick(p_now timestamp with time zone default now())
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

  for rc in
    select * from public.task_recurrences
     where active and next_run_at is not null and next_run_at <= p_now
     order by next_run_at
     limit 100
     for update skip locked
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

create or replace function public.task_recurrences_list()
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
declare
  v_uid uuid := public.chat_require_portal();
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', r.id, 'task', r.task, 'title', r.task->>'title',
             'project', case when nullif(r.task->>'project_id', '') is not null
                             then public.task_project_brief((r.task->>'project_id')::uuid) end,
             'rule', r.rule, 'at_time', to_char(r.at_time, 'HH24:MI'),
             'tz', r.tz, 'mode', r.mode, 'active', r.active, 'next_run_at', r.next_run_at,
             'last_run_at', r.last_run_at, 'last_error', r.last_error,
             'last_task', (select jsonb_build_object('number', t.number, 'status', t.status)
                             from public.tasks t where t.id = r.last_task_id))
           order by r.active desc, r.next_run_at nulls last)
      from public.task_recurrences r
     where r.owner_id = v_uid), '[]');
end;
$function$;

-- 3. Файлы описаний — держат регулярные, а не шаблоны ----------------------------
CREATE OR REPLACE FUNCTION public.storage_file_referenced(p_bucket text, p_name text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  case p_bucket
    when 'chat-files' then
      return exists (select 1 from public.chat_messages m
                      where m.attachments @> jsonb_build_array(jsonb_build_object('path', p_name)))
          or exists (select 1 from public.chat_messages m
                      where m.attachments @> jsonb_build_array(jsonb_build_object('thumb', p_name)))
          or exists (select 1 from public.chat_scheduled s
                      where s.attachments @> jsonb_build_array(jsonb_build_object('path', p_name)))
          or exists (select 1 from public.chat_scheduled s
                      where s.attachments @> jsonb_build_array(jsonb_build_object('thumb', p_name)))
          or (p_name like '%/photo-%'
              and exists (select 1 from public.chat_chats c
                           where c.id::text = split_part(p_name, '/', 1)
                             and c.settings->>'photo' = p_name));
    when 'task-files' then
      return exists (select 1 from public.task_files f where f.path = p_name)
          or exists (select 1 from public.task_files f where f.thumb_path = p_name)
          or exists (select 1 from public.task_comments c
                      where c.attachments @> jsonb_build_array(jsonb_build_object('path', p_name)))
          or exists (select 1 from public.task_comments c
                      where c.attachments @> jsonb_build_array(jsonb_build_object('thumb', p_name)));
    when 'kb-media' then
      if p_name not like 'tasks/%' then
        return true;
      end if;
      return exists (select 1 from public.tasks t
                      where t.description is not null
                        and strpos(t.description::text, 'kbfile:' || p_name) > 0)
          or exists (select 1 from public.task_recurrences tr
                      where strpos(tr.task::text, 'kbfile:' || p_name) > 0);
    when 'avatars' then
      if p_name not like 'staff/%' then
        return true;
      end if;
      return exists (select 1 from public.profiles p where p.avatar_url = p_name);
    when 'studio-logos' then
      return exists (select 1 from public.studios s
                      where s.logo_url = p_name or s.photo_url = p_name
                         or s.logo_url like '%/studio-logos/' || p_name
                         or s.photo_url like '%/studio-logos/' || p_name);
    when 'an-onec' then
      return exists (select 1 from public.an_onec_files f where f.path = p_name);
    when 'an-content' then
      return exists (select 1 from public.an_content_post_media m where m.storage_path = p_name);
    when 'an-fitbase' then
      return exists (select 1 from public.an_fb_incremental i where i.object_path = p_name)
          or exists (select 1 from public.an_fb_connections c where c.checks_path = p_name);
    when 'bug-reports' then
      return exists (select 1 from public.portal_bug_reports r
                      where r.attachments @> jsonb_build_array(jsonb_build_object('path', p_name)))
          or exists (select 1 from public.portal_bug_reports r
                      where r.attachments @> jsonb_build_array(jsonb_build_object('thumb', p_name)));
    else
      return true;
  end case;
end;
$function$;

CREATE OR REPLACE FUNCTION public.kb_file_gc_candidates(p_grace_days integer DEFAULT 7, p_limit integer DEFAULT 500)
 RETURNS TABLE(name text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'storage'
AS $function$
  with docs as (
    select n.content::text as t from public.kb_nodes n where n.content is not null
    union all select d.content::text from public.kb_drafts d
    union all select v.content::text from public.kb_revisions v
    union all select tp.content::text from public.kb_templates tp
    union all select tr.payload::text from public.kb_trash tr
    union all select s.content::text from public.acad_steps s where s.content is not null
    union all select c.cover from public.acad_courses c where c.cover is not null
    union all select an.answer::text from public.acad_answers an
    union all select tk.description::text from public.tasks tk where tk.description is not null
    union all select tr.task::text from public.task_recurrences tr
  ),
  refs as (
    select distinct m[1] as path
      from docs, regexp_matches(docs.t, 'kbfile:([A-Za-z0-9._/-]+)', 'g') m
  )
  select o.name
    from storage.objects o
   where o.bucket_id = 'kb-media'
     and o.created_at < now() - make_interval(days => greatest(coalesce(p_grace_days, 7), 1))
     and not exists (select 1 from refs where refs.path = o.name)
   order by o.created_at
   limit least(greatest(coalesce(p_limit, 500), 1), 1000)
$function$;

-- 4. Шаблоны — удалить -----------------------------------------------------------
alter table public.task_recurrences drop constraint if exists task_recurrences_template_id_fkey;
alter table public.task_recurrences drop column if exists template_id;
drop function if exists public.task_templates_list();
drop function if exists public.task_template_save(uuid, jsonb);
drop function if exists public.task_template_delete(uuid);
do $$
begin
  if to_regclass('public.task_templates') is not null then
    execute 'drop function if exists public.task_template_visible(public.task_templates, uuid)';
    execute 'drop function if exists public.task_template_editable(public.task_templates, uuid)';
  end if;
end $$;
drop table if exists public.task_templates;

-- 5. Права -------------------------------------------------------------------------
revoke all on function public.task_recurrence_run(jsonb, uuid, uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.task_recurrence_run(jsonb, uuid, uuid, timestamptz) to service_role;
revoke all on function public.task_recurrence_tick(timestamptz) from public, anon, authenticated;
grant execute on function public.task_recurrence_tick(timestamptz) to service_role;
revoke all on function public.storage_file_referenced(text, text) from public, anon, authenticated;
grant execute on function public.storage_file_referenced(text, text) to service_role;
revoke all on function public.kb_file_gc_candidates(integer, integer) from public, anon, authenticated;
grant execute on function public.kb_file_gc_candidates(integer, integer) to service_role;
revoke all on function public.task_recurrences_list() from public, anon;
grant execute on function public.task_recurrences_list() to authenticated, service_role;
revoke all on function public.task_recurrence_save(uuid, jsonb) from public, anon;
grant execute on function public.task_recurrence_save(uuid, jsonb) to authenticated, service_role;

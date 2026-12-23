-- Правки «Чатов» и «Задач» по замечаниям владельца (2026-12-23):
-- 1. «Избранное»: превью списка — без удалённых сообщений.
-- 2. Часовой пояс — автоматически по устройству (timezone_auto).
-- 3. Упоминания «@» в комментариях задачи: ссылка `[@Имя](mention:<id>)` в
--    Markdown комментария, уведомление «Вас упомянули».
-- 4. Регулярные задачи, которые мне поставили другие, — в моём списке.
-- 5. Шаблоны задач (решение 2026-12-17 «без шаблонов» отменено владельцем).

-- 1. «Избранное» --------------------------------------------------------------

-- Чат с самим собой: превью — последнее неудалённое сообщение.
CREATE OR REPLACE FUNCTION public.chat_refresh_preview(p_chat uuid)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  update public.chat_chats c
     set last_message = (
       select jsonb_build_object('seq', m.seq, 'author_id', m.author_id, 'kind', m.kind,
                                 'text', case when m.deleted_at is null
                                              then public.chat_preview_text(m.body_text, m.attachments)
                                              else '' end,
                                 'deleted', m.deleted_at is not null,
                                 'system', m.content->'system')
         from public.chat_messages m
        where m.chat_id = c.id and (c.kind <> 'self' or m.deleted_at is null)
        order by m.seq desc limit 1)
   where c.id = p_chat
$function$;

select public.chat_refresh_preview(id) from public.chat_chats
 where kind = 'self' and coalesce((last_message->>'deleted')::boolean, false);

-- 2. Часовой пояс ---------------------------------------------------------------

-- Кто уже выбрал не Москву — выбрал сам: ему пояс не меняем.
do $$
begin
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'portal_user_settings'
                    and column_name = 'timezone_auto') then
    alter table public.portal_user_settings add column timezone_auto boolean not null default true;
    update public.portal_user_settings set timezone_auto = false where timezone <> 'Europe/Moscow';
  end if;
end;
$$;

CREATE OR REPLACE FUNCTION public.portal_settings_get()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  s public.portal_user_settings;
begin
  if v_uid is null or not public.is_portal_user(v_uid) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select * into s from public.portal_user_settings where user_id = v_uid;
  return jsonb_build_object(
    'timezone', coalesce(s.timezone, 'Europe/Moscow'),
    'timezone_auto', coalesce(s.timezone_auto, true),
    'workday_end', to_char(coalesce(s.workday_end, '18:00'::time), 'HH24:MI'),
    'prefs', coalesce(s.prefs, '{}'::jsonb),
    'dnd_until', s.dnd_until,
    'quiet_enabled', coalesce(s.quiet_enabled, false),
    'quiet_from', to_char(coalesce(s.quiet_from, '21:00'::time), 'HH24:MI'),
    'quiet_to', to_char(coalesce(s.quiet_to, '09:00'::time), 'HH24:MI'),
    'quiet_weekends', coalesce(s.quiet_weekends, false),
    'email', public.notif_email_address(v_uid)
  );
end;
$function$;

-- Пояс без timezone_auto (прежняя вкладка портала) — выбран вручную.
CREATE OR REPLACE FUNCTION public.portal_settings_save(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_prefs jsonb;
begin
  if v_uid is null or not public.is_portal_user(v_uid) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p ? 'timezone' and not public.portal_tz_valid(p->>'timezone') then
    raise exception 'bad_timezone' using errcode = '22023';
  end if;
  if p ? 'prefs' then
    if jsonb_typeof(p->'prefs') <> 'object' then
      raise exception 'bad_prefs' using errcode = '22023';
    end if;
    select coalesce(jsonb_object_agg(k, o), '{}'::jsonb)
      into v_prefs
      from (
        select k,
               jsonb_strip_nulls(jsonb_build_object(
                 'push', case when jsonb_typeof(v->'push') = 'boolean' then v->'push' end,
                 'email', case when jsonb_typeof(v->'email') = 'boolean' then v->'email' end,
                 'messenger', case when jsonb_typeof(v->'messenger') = 'boolean' then v->'messenger' end
               )) as o
          from jsonb_each(p->'prefs') as e(k, v)
         where char_length(k) <= 60
           and jsonb_typeof(v) = 'object'
      ) x
     where o <> '{}'::jsonb;
  end if;

  insert into public.portal_user_settings (user_id) values (v_uid)
  on conflict (user_id) do nothing;

  update public.portal_user_settings s
     set timezone = case when p ? 'timezone' then p->>'timezone' else s.timezone end,
         timezone_auto = case when p ? 'timezone_auto' then coalesce((p->>'timezone_auto')::boolean, true)
                              when p ? 'timezone' then false
                              else s.timezone_auto end,
         workday_end = case when p ? 'workday_end' then (p->>'workday_end')::time else s.workday_end end,
         prefs = case when p ? 'prefs' then v_prefs else s.prefs end,
         dnd_until = case when p ? 'dnd_until' then nullif(p->>'dnd_until', '')::timestamptz else s.dnd_until end,
         quiet_enabled = case when p ? 'quiet_enabled' then (p->>'quiet_enabled')::boolean else s.quiet_enabled end,
         quiet_from = case when p ? 'quiet_from' then (p->>'quiet_from')::time else s.quiet_from end,
         quiet_to = case when p ? 'quiet_to' then (p->>'quiet_to')::time else s.quiet_to end,
         quiet_weekends = case when p ? 'quiet_weekends' then (p->>'quiet_weekends')::boolean else s.quiet_weekends end,
         updated_at = now()
   where s.user_id = v_uid;

  return public.portal_settings_get();
end;
$function$;

-- 3. Упоминания в комментариях ----------------------------------------------------

-- Кого упомянули: `[@Имя](mention:<id>)` (до 20 человек).
create or replace function public.task_comment_mentions(p_body text)
returns uuid[]
language sql
immutable
set search_path = public
as $$
  select coalesce(array_agg(u), '{}'::uuid[]) from (
    select distinct (m[1])::uuid as u
      from regexp_matches(coalesce(p_body, ''),
        '\]\(mention:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\)', 'g') m
     limit 20) x
$$;
revoke all on function public.task_comment_mentions(text) from public, anon, authenticated;

-- Текст комментария для уведомления: упоминание — «@Имя», без адреса.
create or replace function public.task_comment_preview(p_body text)
returns text
language sql
immutable
set search_path = public
as $$
  select left(regexp_replace(
           regexp_replace(coalesce(p_body, ''), '\[(@[^\]]*)\]\(mention:[0-9a-f-]{36}\)', '\1', 'g'),
           '\s+', ' ', 'g'), 300)
$$;
revoke all on function public.task_comment_preview(text) from public, anon, authenticated;

-- Уведомить упомянутых. Кто задачу не видит, становится наблюдателем — если
-- упоминает тот, кто её ведёт или делает (они и так передают задачу и ставят
-- подзадачи); остальные посторонних в задачу не приводят. Возвращает, кому ушло.
create or replace function public.task_comment_notify_mentions(
  c public.task_comments, p_actor uuid, p_worker boolean, p_users uuid[])
returns uuid[]
language plpgsql
security definer
set search_path = public
as $$
declare
  t public.tasks;
  v_u uuid;
  v_added jsonb := '[]'::jsonb;
  v_sent uuid[] := '{}';
  v_author text := coalesce(nullif(btrim(public.chat_display_name(p_actor)), ''), 'Сотрудник');
begin
  select * into t from public.tasks where id = c.task_id;
  for v_u in select distinct u from unnest(p_users) u where u is distinct from p_actor loop
    continue when not public.is_portal_user(v_u);
    if cardinality(public.task_roles(c.task_id, v_u)) = 0 then
      continue when not p_worker;
      insert into public.task_members (task_id, user_id, role) values (c.task_id, v_u, 'watcher')
      on conflict do nothing;
      v_added := v_added || jsonb_build_array(jsonb_build_object('user_id', v_u, 'role', 'watcher'));
    end if;
    continue when exists (select 1 from public.task_user_state s
                           where s.task_id = c.task_id and s.user_id = v_u and s.notify = 'none');
    -- Своя строка ленты: следующий комментарий её не перепишет.
    perform public.notif_send(v_u, 'task.comment', v_author || ' · ' || t.title,
      'Вас упомянули: ' || public.task_comment_preview(c.body),
      '/tasks/' || t.number || '?comment=' || c.id, p_actor, 'taskmention:' || c.id);
    v_sent := v_sent || v_u;
  end loop;
  if v_added <> '[]'::jsonb then
    perform public.task_event(c.task_id, p_actor, 'members',
      jsonb_build_object('added', v_added, 'removed', '[]'::jsonb));
    perform public.task_broadcast(c.task_id);
  end if;
  return v_sent;
end;
$$;
revoke all on function public.task_comment_notify_mentions(public.task_comments, uuid, boolean, uuid[])
  from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.task_comment_add(p_task uuid, p_body text, p_reply_to uuid DEFAULT NULL::uuid, p_files jsonb DEFAULT '[]'::jsonb, p_client_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  r record;
  v_boss boolean;
  v_body text := btrim(coalesce(p_body, ''));
  v_files jsonb := '[]'::jsonb;
  f jsonb;
  n integer := 0;
  v_path text;
  v_mime text;
  c public.task_comments;
  v_reply public.task_comments;
  t public.tasks;
  v_author text;
  v_preview text;
  v_u uuid;
  v_level text;
  v_mentioned uuid[];
begin
  r := public.task_require(p_task, 'read');
  v_boss := r.roles && array['creator', 'manager'];
  if p_client_id is not null then
    select * into c from public.task_comments where author_id = r.uid and client_id = p_client_id;
    if found then
      return public.task_comment_json(c, r.uid, v_boss);
    end if;
  end if;
  if char_length(v_body) > 10000 then
    raise exception 'task_comment_too_long' using errcode = '22023';
  end if;
  for f in select * from jsonb_array_elements(case when jsonb_typeof(p_files) = 'array' then p_files else '[]' end)
  loop
    n := n + 1;
    if n > 10 then
      raise exception 'task_comment_files_limit' using errcode = '22023';
    end if;
    v_path := coalesce(f->>'path', '');
    if v_path not like p_task::text || '/comments/' || r.uid::text || '/%'
       or v_path like '%..%' or char_length(v_path) > 500 then
      raise exception 'task_bad_file' using errcode = '22023';
    end if;
    v_mime := left(coalesce(nullif(f->>'mime', ''), 'application/octet-stream'), 200);
    v_files := v_files || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
      'path', v_path,
      'name', left(coalesce(nullif(f->>'name', ''), 'файл'), 300),
      'mime', v_mime,
      'size', case when coalesce(f->>'size', '') ~ '^\d{1,15}$' then (f->>'size')::bigint else 0 end,
      'width', case when coalesce(f->>'width', '') ~ '^\d{1,5}$' then (f->>'width')::int end,
      'height', case when coalesce(f->>'height', '') ~ '^\d{1,5}$' then (f->>'height')::int end,
      'thumb', case when v_mime like 'image/%' and jsonb_typeof(f->'thumb') = 'string'
                     and public.storage_thumb_ok(v_path, f->>'thumb') then f->>'thumb' end)));
  end loop;
  if v_body = '' and n = 0 then
    raise exception 'task_comment_empty' using errcode = '22023';
  end if;
  if p_reply_to is not null then
    select * into v_reply from public.task_comments where id = p_reply_to and task_id = p_task;
    if not found then
      raise exception 'task_comment_not_found' using errcode = '22023';
    end if;
  end if;

  insert into public.task_comments (task_id, author_id, reply_to, body, attachments, client_id)
  values (p_task, r.uid, p_reply_to, v_body, v_files, p_client_id)
  returning * into c;
  perform public.task_touch(p_task, r.uid);

  -- Уведомления: всем, кто в задаче, и тому, кому ответили.
  select * into t from public.tasks where id = p_task;
  v_author := coalesce(nullif(btrim(public.chat_display_name(r.uid)), ''), 'Сотрудник');
  v_preview := public.task_comment_preview(v_body);
  if v_preview = '' then
    v_preview := case when n = 1 then 'Файл: ' || (v_files->0->>'name') else 'Файлы: ' || n end;
  end if;
  v_mentioned := public.task_comment_notify_mentions(c, r.uid,
    r.roles && array['creator', 'manager', 'assignee', 'coassignee'],
    public.task_comment_mentions(v_body));
  for v_u in
    select m.user_id from public.task_members m where m.task_id = p_task and m.user_id <> r.uid
    union
    select v_reply.author_id
     where v_reply.author_id is not null and v_reply.author_id <> r.uid
       and cardinality(public.task_roles(p_task, v_reply.author_id)) > 0
  loop
    continue when v_u = any (v_mentioned);
    v_level := null;
    select s.notify into v_level from public.task_user_state s where s.task_id = p_task and s.user_id = v_u;
    v_level := coalesce(v_level, 'all');
    continue when v_level = 'none'
               or (v_level = 'mine' and v_u is distinct from v_reply.author_id);
    perform public.notif_send(v_u, 'task.comment',
      v_author || ' · ' || t.title,
      case when v_u = v_reply.author_id then 'Ответ вам: ' else '' end || v_preview,
      '/tasks/' || t.number || '?comment=' || c.id, r.uid, 'taskcomment:' || p_task);
  end loop;

  return public.task_comment_json(c, r.uid, v_boss);
end;
$function$;

-- Правка: уведомить тех, кого дописали.
CREATE OR REPLACE FUNCTION public.task_comment_edit(p_id uuid, p_body text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  c public.task_comments;
  r record;
  v_body text := btrim(coalesce(p_body, ''));
  v_before uuid[];
begin
  select * into c from public.task_comments where id = p_id for update;
  if not found then
    raise exception 'task_comment_not_found' using errcode = '22023';
  end if;
  r := public.task_require(c.task_id, 'read');
  if c.author_id is distinct from r.uid or c.deleted_at is not null then
    raise exception 'task_forbidden' using errcode = '42501';
  end if;
  if char_length(v_body) > 10000 then
    raise exception 'task_comment_too_long' using errcode = '22023';
  end if;
  if v_body = '' and jsonb_array_length(c.attachments) = 0 then
    raise exception 'task_comment_empty' using errcode = '22023';
  end if;
  if v_body is distinct from c.body then
    v_before := public.task_comment_mentions(c.body);
    update public.task_comments set body = v_body, edited_at = now() where id = p_id returning * into c;
    perform public.task_comment_notify_mentions(c, r.uid,
      r.roles && array['creator', 'manager', 'assignee', 'coassignee'],
      array(select u from unnest(public.task_comment_mentions(v_body)) u where u <> all (v_before)));
    perform public.task_broadcast(c.task_id);
  end if;
  return public.task_comment_json(c, r.uid, r.roles && array['creator', 'manager']);
end;
$function$;

-- 4. Регулярные задачи ------------------------------------------------------------

create index if not exists tasks_recurrence_idx on public.tasks (recurrence_id, created_at desc)
  where recurrence_id is not null;

-- Мои регулярные и чужие, где я исполнитель, соисполнитель или наблюдатель
-- (`mine = false` — только смотреть: правит, выключает и удаляет владелец).
-- «Последняя задача» чужой — та, что поставлена мне.
create or replace function public.task_recurrences_list()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := public.chat_require_portal();
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', r.id, 'task', r.task, 'title', r.task->>'title',
             'owner_id', r.owner_id, 'mine', r.owner_id = v_uid,
             'my_role', case when coalesce(r.task->'assignees' ? v_uid::text, false) then 'assignee'
                             when coalesce(r.task->'coassignees' ? v_uid::text, false) then 'coassignee'
                             when coalesce(r.task->'watchers' ? v_uid::text, false) then 'watcher' end,
             'project', case when nullif(r.task->>'project_id', '') is not null
                             then public.task_project_brief((r.task->>'project_id')::uuid) end,
             'rule', r.rule, 'at_time', to_char(r.at_time, 'HH24:MI'),
             'tz', r.tz, 'mode', r.mode, 'active', r.active, 'next_run_at', r.next_run_at,
             'last_run_at', r.last_run_at,
             'last_error', case when r.owner_id = v_uid then r.last_error end,
             'last_task', case when r.owner_id = v_uid
               then (select jsonb_build_object('number', t.number, 'status', t.status)
                       from public.tasks t where t.id = r.last_task_id)
               else (select jsonb_build_object('number', t.number, 'status', t.status)
                       from public.tasks t
                      where t.recurrence_id = r.id
                        and exists (select 1 from public.task_members m
                                     where m.task_id = t.id and m.user_id = v_uid)
                      order by t.created_at desc limit 1) end)
           order by r.active desc, r.next_run_at nulls last)
      from public.task_recurrences r
     where r.owner_id = v_uid
        or (r.active and (r.task->'assignees' ? v_uid::text
                       or r.task->'coassignees' ? v_uid::text
                       or r.task->'watchers' ? v_uid::text))), '[]');
end;
$$;
revoke all on function public.task_recurrences_list() from public, anon;
grant execute on function public.task_recurrences_list() to authenticated;
comment on function public.task_recurrences_list() is
  'Регулярные задачи вызывающего: свои и действующие чужие, где он участник (mine, owner_id, my_role).';

-- 5. Шаблоны задач -----------------------------------------------------------------

-- Личный — только автору; проекта — участникам, правят владелец и модераторы;
-- общий — всем людям портала, правит «Администратор задач».
create table if not exists public.task_templates (
  id uuid primary key default gen_random_uuid(),
  -- Автор личного; у шаблона проекта и общего — null: учётную запись того, кто
  -- его завёл, удалят, а шаблон останется.
  owner_id uuid references auth.users (id) on delete cascade,
  scope text not null default 'personal' check (scope in ('personal', 'project', 'shared')),
  project_id uuid references public.task_projects (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 120),
  -- Поля новой задачи, как у task_recurrences.task: title, description
  -- (документ), assignees, mode, coassignees, watchers, checklists, urgent,
  -- requires_review, result_required, project_id, tags, reminder,
  -- deadline_days (рабочих дней), deadline_time ('HH:MM').
  task jsonb not null default '{}'::jsonb check (jsonb_typeof(task) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint task_templates_project_check check ((scope = 'project') = (project_id is not null)),
  constraint task_templates_owner_check check ((scope = 'personal') = (owner_id is not null))
);
create index if not exists task_templates_owner_idx on public.task_templates (owner_id);
create index if not exists task_templates_project_idx on public.task_templates (project_id)
  where project_id is not null;
alter table public.task_templates enable row level security;
revoke all on public.task_templates from public, anon, authenticated;
grant all on public.task_templates to service_role;

create or replace function public.task_template_editable(tp public.task_templates, p_uid uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select case tp.scope
    when 'personal' then tp.owner_id is not distinct from p_uid
    when 'project' then coalesce(public.task_project_manages(tp.project_id, p_uid), false)
                     or public.access_has_right(p_uid, 'tasks.admin')
    else public.access_has_right(p_uid, 'tasks.admin') end
$$;
revoke all on function public.task_template_editable(public.task_templates, uuid) from public, anon, authenticated;

create or replace function public.task_templates_list()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := public.chat_require_portal();
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', tp.id, 'name', tp.name, 'scope', tp.scope, 'project_id', tp.project_id,
             'project', case when tp.project_id is not null then public.task_project_brief(tp.project_id) end,
             'owner_id', tp.owner_id, 'task', tp.task, 'updated_at', tp.updated_at,
             'can_edit', public.task_template_editable(tp, v_uid))
           order by case tp.scope when 'personal' then 0 when 'project' then 1 else 2 end, lower(tp.name))
      from public.task_templates tp
     where tp.scope = 'shared'
        or (tp.scope = 'personal' and tp.owner_id = v_uid)
        or (tp.scope = 'project' and public.task_project_role(tp.project_id, v_uid) is not null)), '[]');
end;
$$;
comment on function public.task_templates_list() is
  'Шаблоны задач, доступные вызывающему: свои личные, проектов, где он участник, и общие; can_edit — может ли править.';

-- p: name, scope, project_id (у шаблона проекта), task {…}. Новый — id null.
create or replace function public.task_template_save(p_id uuid, p jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := public.chat_require_portal();
  v_scope text := coalesce(nullif(p->>'scope', ''), 'personal');
  v_project uuid;
  v_task jsonb := case when jsonb_typeof(p->'task') = 'object' then p->'task' else '{}'::jsonb end;
  v_id uuid := p_id;
  tp public.task_templates;
begin
  if char_length(btrim(coalesce(p->>'name', ''))) not between 1 and 120 then
    raise exception 'template_name_invalid' using errcode = '22023';
  end if;
  if char_length(btrim(coalesce(v_task->>'title', ''))) not between 1 and 300 then
    raise exception 'task_title_invalid' using errcode = '22023';
  end if;
  if octet_length(v_task::text) > 200000 then
    raise exception 'task_too_large' using errcode = '22023';
  end if;
  if v_scope not in ('personal', 'project', 'shared') then
    raise exception 'template_forbidden' using errcode = '42501';
  end if;
  if v_scope = 'project' then
    v_project := nullif(p->>'project_id', '')::uuid;
    -- Задачи шаблона проекта — в этом проекте.
    v_task := v_task || jsonb_build_object('project_id', v_project);
  end if;
  v_task := v_task - 'recurrence_id' - 'deadline' - 'source' - 'parent_id' - 'files';
  if v_id is not null then
    select * into tp from public.task_templates where id = v_id for update;
    if not found or not public.task_template_editable(tp, v_uid) then
      raise exception 'template_forbidden' using errcode = '42501';
    end if;
  elsif (select count(*) from public.task_templates x
          where case v_scope when 'personal' then x.owner_id = v_uid
                             when 'project' then x.project_id = v_project
                             else x.scope = 'shared' end) >= 200 then
    raise exception 'too_many_templates' using errcode = '22023';
  end if;
  -- Куда кладут — тоже по правам: личный становится личным того, кто сохранил.
  tp.scope := v_scope;
  tp.project_id := v_project;
  if v_scope = 'project' and v_project is null then
    raise exception 'template_forbidden' using errcode = '42501';
  end if;
  tp.owner_id := case when v_scope = 'personal' then v_uid end;
  if not public.task_template_editable(tp, v_uid) then
    raise exception 'template_forbidden' using errcode = '42501';
  end if;
  if v_id is not null then
    update public.task_templates
       set name = btrim(p->>'name'), scope = v_scope, project_id = v_project, task = v_task,
           owner_id = tp.owner_id, updated_at = now()
     where id = v_id;
  else
    insert into public.task_templates (owner_id, scope, project_id, name, task)
    values (tp.owner_id, v_scope, v_project, btrim(p->>'name'), v_task)
    returning id into v_id;
  end if;
  return v_id;
end;
$$;

create or replace function public.task_template_delete(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := public.chat_require_portal();
  tp public.task_templates;
begin
  select * into tp from public.task_templates where id = p_id;
  if not found then
    return;
  end if;
  if not public.task_template_editable(tp, v_uid) then
    raise exception 'template_forbidden' using errcode = '42501';
  end if;
  delete from public.task_templates where id = p_id;
end;
$$;

revoke all on function public.task_templates_list() from public, anon;
revoke all on function public.task_template_save(uuid, jsonb) from public, anon;
revoke all on function public.task_template_delete(uuid) from public, anon;
grant execute on function public.task_templates_list() to authenticated;
grant execute on function public.task_template_save(uuid, jsonb) to authenticated;
grant execute on function public.task_template_delete(uuid) to authenticated;

-- 6. Чек-листы фокус-группы ---------------------------------------------------------

update public.dev_test_items i
   set title = v.title, details = v.details
  from public.dev_test_plans p,
       (values
  ('tasks', 'create', 'Поставить задачу', E'Быстро ли поставить задачу коллеге: исполнитель, срок, срочность, теги, описание с картинками, файлы\nНескольким сразу — понятна ли разница «Отдельная каждому» и «Одна общая»\nПригодятся ли «Шаблоны»: сохранить типовую задачу и ставить её в два нажатия'),
  ('tasks', 'work', 'Делать свои задачи', E'Сразу ли видно, что на вас и что горит: «Список», «Мой план», «Пункты на мне»\nПонятно ли из подсказок «?», как задачи попадают в этапы от «Входящих» до «Готово»; удобно ли начинать и завершать задачу кнопками вверху карточки'),
  ('tasks', 'discuss', 'Обсуждать в комментариях', E'Удобно ли обсуждать задачу в комментариях: ответы, файлы, позвать коллегу через @\nЗаметны ли новые комментарии в списке и на досках, пока вы не открыли задачу\nУдобно ли вести чек-лист и подзадачи; легко ли сделать задачу из сообщения в чате'),
  ('tasks', 'team', 'Руководителю', E'Видно ли в «Подчинённых», как идут дела у команды и что просрочено; удобно ли передать задачи другому\nПригодятся ли регулярные задачи; легко ли отличить свои от тех, что поставили вам'),
  ('calendar', 'meeting', 'Провести встречу', E'Удобно ли созвониться прямо из события (переключатель «Звонок») и отправить ссылку на звонок тому, кого нет в портале\nВовремя ли приходят напоминания и понятно ли из них, когда встреча')
       ) as v(plan_key, key, title, details)
 where i.plan_id = p.id and p.key = v.plan_key and i.key = v.key;

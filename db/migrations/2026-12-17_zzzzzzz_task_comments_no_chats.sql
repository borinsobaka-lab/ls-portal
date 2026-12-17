-- Без чатов у задач и встреч; комментарии задач (решение владельца 2026-12-17).
--
-- Обсуждение задачи было чатом мессенджера (`chat_chats.kind = 'task'`,
-- «Начать обсуждение»), у встречи календаря — свой чат
-- (`kind = 'event'`, в нём и видеозвонок). Владелец: во встречах чатов не
-- будет совсем, в задачах вместо чата — комментарии: внутри задачи люди
-- пишут комментарии, прикладывают файлы и отвечают друг другу, но это не
-- чат; о новом комментарии — уведомление всем, кто относится к задаче.
--
-- Что делает файл:
--  * удаляет все чаты задач и встреч (сообщения, файлы `chat-files`,
--    уведомления, звонки — прежними триггерами `chat_chats_cleanup_ad`);
--  * убирает `tasks.chat_id`, `cal_events.chat_id`, функции
--    `task_chat_open` / `task_chat_sync` / `cal_event_chat_open` /
--    `cal_event_chat_sync` и их вызовы; виды чатов — только `direct`,
--    `group`, `self`, `project`, `topic`;
--  * комментарии `task_comments`: текст `body` (до 10 000 знаков, поиск
--    `search` — русская морфология), файлы `attachments` (как у сообщений
--    чата: path, name, mime, size, thumb, width, height; бакет
--    `task-files`, папка `<задача>/comments/<автор>/` — пишет любой, кто
--    видит задачу, в свою папку), ответ `reply_to`, правка `edited_at`,
--    удаление мягкое `deleted_at` (текст и файлы стираются; удалённый
--    показывается строкой «Комментарий удалён», только если на него
--    ответили), `client_id` — повтор отправки не задваивает. Таблица
--    закрыта браузеру — только RPC: `task_comments` (лента, по 100,
--    раньше — `p_before`), `task_comment_add`, `task_comment_edit` (автор),
--    `task_comment_delete` (автор, постановщик, руководитель). Писать и
--    читать — всем, кто видит задачу (`task_require`).
--  * уведомление `task.comment` — постановщику, исполнителю,
--    соисполнителям и наблюдателям (кроме автора) и автору комментария, на
--    который ответили: заголовок «Кто · #номер название», текст —
--    комментарий («Ответ вам: …»), ссылка — `/tasks/<номер>?comment=<id>`;
--    «Уведомления: нет» у задачи глушит, «только мои» — кроме ответов
--    человеку. Новый комментарий — активность задачи (`task_touch`).
--  * `task_json.comments_count`; файлы комментариев держит
--    `storage_file_referenced`, убранные — в `storage_purge_queue`.

create table if not exists public.task_comments (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.tasks(id) on delete cascade,
  author_id uuid references auth.users(id) on delete set null,
  reply_to uuid references public.task_comments(id) on delete set null,
  body text not null default '' check (char_length(body) <= 10000),
  attachments jsonb not null default '[]'::jsonb check (jsonb_typeof(attachments) = 'array'),
  client_id uuid,
  search tsvector generated always as (to_tsvector('russian'::regconfig, body)) stored,
  created_at timestamptz not null default clock_timestamp(),
  edited_at timestamptz,
  deleted_at timestamptz
);
create index if not exists task_comments_task_idx on public.task_comments (task_id, created_at);
create index if not exists task_comments_reply_idx on public.task_comments (reply_to) where reply_to is not null;
create unique index if not exists task_comments_client_uidx on public.task_comments (author_id, client_id)
  where client_id is not null;
create index if not exists task_comments_search_idx on public.task_comments using gin (search);
create index if not exists task_comments_attachments_idx on public.task_comments using gin (attachments jsonb_path_ops);
alter table public.task_comments enable row level security;
revoke all on public.task_comments from anon, authenticated;

comment on table public.task_comments is
  'Комментарии задач: текст, файлы (task-files, <задача>/comments/<автор>/), ответ на комментарий. Только RPC task_comment*.';

-- Чаты задач и встреч — удалить целиком (файлы, уведомления, звонки — триггеры чатов).
delete from public.chat_chats where kind in ('task', 'event');

CREATE OR REPLACE FUNCTION public.task_check_item_save(p_checklist uuid, p_id uuid, p_text text, p_assignee uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  r record;
  v_task uuid;
  v_id uuid := p_id;
  v_text text := btrim(coalesce(p_text, ''));
  v_prev uuid;
begin
  select task_id into v_task from public.task_checklists where id = p_checklist;
  if v_task is null then
    raise exception 'task_not_found' using errcode = '42501';
  end if;
  select * into r from public.task_require(v_task, 'worker');
  if char_length(v_text) not between 1 and 1000 then
    raise exception 'task_item_invalid' using errcode = '22023';
  end if;
  if p_assignee is not null and not public.is_portal_user(p_assignee) then
    raise exception 'task_bad_assignee' using errcode = '22023';
  end if;
  if v_id is null then
    if (select count(*) from public.task_checklist_items where checklist_id = p_checklist) >= 200 then
      raise exception 'task_too_many_items' using errcode = '22023';
    end if;
    insert into public.task_checklist_items (checklist_id, task_id, text, sort_order, assignee_id)
    values (p_checklist, v_task, v_text,
            coalesce((select max(sort_order) + 1 from public.task_checklist_items
                       where checklist_id = p_checklist), 1), p_assignee)
    returning id into v_id;
  else
    select assignee_id into v_prev from public.task_checklist_items where id = v_id and checklist_id = p_checklist;
    update public.task_checklist_items set text = v_text, assignee_id = p_assignee
     where id = v_id and checklist_id = p_checklist;
  end if;
  if p_assignee is not null and p_assignee is distinct from v_prev then
    if not exists (select 1 from public.task_members
                    where task_id = v_task and user_id = p_assignee and role <> 'creator') then
      delete from public.task_members where task_id = v_task and user_id = p_assignee and role = 'watcher';
      insert into public.task_members (task_id, user_id, role, added_by)
      values (v_task, p_assignee, 'coassignee', r.uid) on conflict do nothing;
      perform public.task_event(v_task, r.uid, 'members',
        jsonb_build_object('added', jsonb_build_array(jsonb_build_object('user_id', p_assignee, 'role', 'coassignee')),
                           'removed', '[]'::jsonb));
    end if;
    perform public.task_notify(v_task, p_assignee, 'task.assigned', 'Вам пункт чек-листа: ' || left(v_text, 100),
                               r.uid, 'mine');
  end if;
  perform public.task_broadcast(v_task);
  return v_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.task_delegate(p_task uuid, p_user uuid, p_reason text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  r record;
  v_old uuid;
begin
  select * into r from public.task_require(p_task, 'view');
  if not r.roles && array['creator', 'manager', 'assignee'] then
    raise exception 'task_forbidden' using errcode = '42501';
  end if;
  if p_user is null or not public.is_portal_user(p_user) then
    raise exception 'task_bad_assignee' using errcode = '22023';
  end if;
  select user_id into v_old from public.task_members where task_id = p_task and role = 'assignee';
  if v_old = p_user then
    return;
  end if;
  delete from public.task_members where task_id = p_task and role = 'assignee';
  delete from public.task_members where task_id = p_task and user_id = p_user and role <> 'creator';
  insert into public.task_members (task_id, user_id, role, added_by) values (p_task, p_user, 'assignee', r.uid);
  if v_old is not null and not exists (select 1 from public.task_members
                                         where task_id = p_task and user_id = v_old) then
    insert into public.task_members (task_id, user_id, role, added_by) values (p_task, v_old, 'watcher', r.uid);
  end if;
  perform public.task_event(p_task, r.uid, 'delegated', jsonb_build_object('from', v_old, 'to', p_user), p_reason);
  perform public.task_notify(p_task, p_user, 'task.assigned', 'Вам передали задачу', r.uid, 'mine');
  perform public.task_touch(p_task, r.uid);
end;
$function$;

CREATE OR REPLACE FUNCTION public.task_set_members(p_task uuid, p_assignee uuid, p_coassignees uuid[], p_watchers uuid[])
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  r record;
  v_before jsonb;
  v_after jsonb;
  v_added jsonb;
  v_removed jsonb;
  x record;
begin
  select * into r from public.task_require(p_task, 'boss');
  select coalesce(jsonb_agg(jsonb_build_object('user_id', user_id, 'role', role)), '[]') into v_before
    from public.task_members where task_id = p_task and role <> 'creator';
  delete from public.task_members where task_id = p_task and role <> 'creator';
  perform public.task_put_members(p_task, r.uid, p_assignee, p_coassignees, p_watchers);
  select coalesce(jsonb_agg(jsonb_build_object('user_id', user_id, 'role', role)), '[]') into v_after
    from public.task_members where task_id = p_task and role <> 'creator';
  select coalesce(jsonb_agg(e), '[]') into v_added
    from jsonb_array_elements(v_after) e where not v_before @> jsonb_build_array(e);
  select coalesce(jsonb_agg(e), '[]') into v_removed
    from jsonb_array_elements(v_before) e where not v_after @> jsonb_build_array(e);
  if v_added = '[]'::jsonb and v_removed = '[]'::jsonb then
    return;
  end if;
  perform public.task_event(p_task, r.uid, 'members',
    jsonb_build_object('added', v_added, 'removed', v_removed));
  for x in select (e->>'user_id')::uuid as u, e->>'role' as role from jsonb_array_elements(v_added) e loop
    if x.role in ('assignee', 'coassignee') then
      perform public.task_notify(p_task, x.u, 'task.assigned',
        case x.role when 'assignee' then 'Вам поставили задачу' else 'Вы соисполнитель задачи' end,
        r.uid, 'mine');
    end if;
  end loop;
  perform public.task_touch(p_task, r.uid);
  perform public.task_broadcast(p_task,
    array(select (e->>'user_id')::uuid from jsonb_array_elements(v_removed) e));
end;
$function$;

CREATE OR REPLACE FUNCTION public.task_transfer_all(p_from uuid, p_to uuid, p_roles text[] DEFAULT ARRAY['assignee'::text])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := public.chat_require_portal();
  v_roles text[] := coalesce(p_roles, array['assignee']);
  v_reason constant text := 'Передача задач сотрудника';
  v_task uuid;
  v_touched uuid[] := '{}';
  v_work uuid[] := '{}';
  v_assignee integer := 0;
  v_creator integer := 0;
  v_co integer := 0;
  v_added jsonb;
  v_name text;
begin
  if not public.task_transfer_allowed(v_uid, p_from) then
    raise exception 'task_transfer_forbidden' using errcode = '42501';
  end if;
  if p_to is null or p_to = p_from or not public.is_portal_user(p_to) then
    raise exception 'task_bad_assignee' using errcode = '22023';
  end if;
  if cardinality(v_roles) = 0 or not v_roles <@ array['assignee', 'creator', 'coassignee'] then
    raise exception 'task_transfer_invalid' using errcode = '22023';
  end if;

  if 'assignee' = any (v_roles) then
    for v_task in
      select t.id from public.task_members m join public.tasks t on t.id = m.task_id
       where m.user_id = p_from and m.role = 'assignee' and t.status not in ('done', 'cancelled')
       order by t.number for update of t
    loop
      delete from public.task_members where task_id = v_task and user_id = p_from and role = 'assignee';
      delete from public.task_members where task_id = v_task and user_id = p_to and role <> 'creator';
      insert into public.task_members (task_id, user_id, role, added_by)
      values (v_task, p_to, 'assignee', v_uid);
      perform public.task_event(v_task, v_uid, 'delegated',
        jsonb_build_object('from', p_from, 'to', p_to), v_reason);
      v_assignee := v_assignee + 1;
      v_touched := v_touched || v_task;
      v_work := v_work || v_task;
    end loop;
  end if;

  if 'coassignee' = any (v_roles) then
    for v_task in
      select t.id from public.task_members m join public.tasks t on t.id = m.task_id
       where m.user_id = p_from and m.role = 'coassignee' and t.status not in ('done', 'cancelled')
       order by t.number for update of t
    loop
      delete from public.task_members where task_id = v_task and user_id = p_from and role = 'coassignee';
      v_added := '[]'::jsonb;
      if not exists (select 1 from public.task_members
                      where task_id = v_task and user_id = p_to and role <> 'creator') then
        insert into public.task_members (task_id, user_id, role, added_by)
        values (v_task, p_to, 'coassignee', v_uid);
        v_added := jsonb_build_array(jsonb_build_object('user_id', p_to, 'role', 'coassignee'));
      end if;
      perform public.task_event(v_task, v_uid, 'members',
        jsonb_build_object('added', v_added,
          'removed', jsonb_build_array(jsonb_build_object('user_id', p_from, 'role', 'coassignee'))),
        v_reason);
      v_co := v_co + 1;
      v_touched := v_touched || v_task;
      v_work := v_work || v_task;
    end loop;
  end if;

  if 'creator' = any (v_roles) then
    for v_task in
      select t.id from public.task_members m join public.tasks t on t.id = m.task_id
       where m.user_id = p_from and m.role = 'creator' and t.status not in ('done', 'cancelled')
       order by t.number for update of t
    loop
      update public.task_members set user_id = p_to, added_by = v_uid, added_at = now()
       where task_id = v_task and user_id = p_from and role = 'creator';
      perform public.task_event(v_task, v_uid, 'creator',
        jsonb_build_object('from', p_from, 'to', p_to), v_reason);
      v_creator := v_creator + 1;
      v_touched := v_touched || v_task;
    end loop;
  end if;

  -- Его неотмеченные пункты чек-листов в переданных задачах — новому человеку.
  update public.task_checklist_items
     set assignee_id = p_to
   where task_id = any (v_work) and assignee_id = p_from and done_at is null;

  for v_task in select distinct x from unnest(v_touched) x loop
    perform public.task_touch(v_task, v_uid);
    perform public.task_broadcast(v_task, array[p_from]);
  end loop;

  if v_assignee + v_co + v_creator > 0 then
    select coalesce(nullif(btrim(pr.full_name), ''), 'сотрудника') into v_name
      from public.profiles pr where pr.id = p_from;
    perform public.notif_send(p_to, 'task.assigned', 'Вам передали задачи',
      'Задачи ' || coalesce(v_name, 'сотрудника') || ': исполнитель — ' || v_assignee
        || ', соисполнитель — ' || v_co || ', постановщик — ' || v_creator,
      case when v_assignee > 0 then '/tasks?role=do'
           when v_creator > 0 then '/tasks?role=assigned' else '/tasks?role=help' end,
      v_uid);
  end if;
  return jsonb_build_object('assignee', v_assignee, 'creator', v_creator, 'coassignee', v_co);
end;
$function$;

CREATE OR REPLACE FUNCTION public.task_watch(p_task uuid, p_on boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  r record;
begin
  select * into r from public.task_require(p_task, 'view');
  if p_on then
    if not r.roles && array['assignee', 'coassignee', 'watcher'] then
      insert into public.task_members (task_id, user_id, role, added_by) values (p_task, r.uid, 'watcher', r.uid);
    end if;
  else
    delete from public.task_members where task_id = p_task and user_id = r.uid and role = 'watcher';
  end if;
  perform public.task_broadcast(p_task, array[r.uid]);
end;
$function$;

CREATE OR REPLACE FUNCTION public.cal_event_save(p_id uuid, p jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := public.chat_require_portal();
  v_new boolean := p_id is null;
  o public.cal_events;
  n public.cal_events;
  v_day_from date;
  v_day_to date;
  v_target uuid[];
  v_added uuid[] := '{}';
  v_removed uuid[] := '{}';
  v_time_changed boolean := false;
  v_place_changed boolean := false;
  v_u uuid;
  r record;
begin
  if p is null or jsonb_typeof(p) <> 'object' then
    raise exception 'cal_invalid' using errcode = '22023';
  end if;
  if v_new then
    n.id := gen_random_uuid();
    n.calendar_id := coalesce(nullif(p->>'calendar_id', '')::uuid, public.cal_personal_id(v_uid));
    n.tz := public.cal_user_tz(v_uid);
    n.all_day := false;
    n.exdates := '{}';
    n.video := false;
    n.reminders := '{15}';
    n.organizer_id := v_uid;
    n.created_by := v_uid;
    n.created_at := now();
    if coalesce(public.cal_level(n.calendar_id, v_uid), '') not in ('edit', 'manage') then
      raise exception 'cal_forbidden' using errcode = '42501';
    end if;
  else
    o := public.cal_require_event(p_id, 'edit', true);
    n := o;
    if p ? 'calendar_id' and nullif(p->>'calendar_id', '')::uuid is distinct from o.calendar_id then
      n.calendar_id := nullif(p->>'calendar_id', '')::uuid;
      if n.series_id is not null
         or coalesce(public.cal_level(n.calendar_id, v_uid), '') not in ('edit', 'manage') then
        raise exception 'cal_forbidden' using errcode = '42501';
      end if;
    end if;
  end if;

  if p ? 'title' then n.title := btrim(coalesce(p->>'title', '')); end if;
  if p ? 'description' then n.description := nullif(btrim(coalesce(p->>'description', '')), ''); end if;
  if p ? 'location' then n.location := nullif(btrim(coalesce(p->>'location', '')), ''); end if;
  if p ? 'all_day' then n.all_day := coalesce((p->>'all_day')::boolean, false); end if;
  if p ? 'tz' and nullif(p->>'tz', '') is not null then
    if not exists (select 1 from pg_timezone_names where name = p->>'tz') then
      raise exception 'cal_invalid' using errcode = '22023';
    end if;
    n.tz := p->>'tz';
  end if;
  if p ? 'starts_at' then n.starts_at := (p->>'starts_at')::timestamptz; end if;
  if p ? 'ends_at' then n.ends_at := (p->>'ends_at')::timestamptz; end if;
  if p ? 'rrule' then n.rrule := case when jsonb_typeof(p->'rrule') = 'object' then p->'rrule' end; end if;
  if p ? 'video' then n.video := coalesce((p->>'video')::boolean, false); end if;
  if p ? 'reminders' then n.reminders := coalesce(public.cal_reminders_parse(p->'reminders'), '{}'); end if;

  if coalesce(n.title, '') = '' then
    raise exception 'cal_title_required' using errcode = '22023';
  end if;
  if n.starts_at is null then
    raise exception 'cal_invalid' using errcode = '22023';
  end if;
  n.ends_at := coalesce(n.ends_at, n.starts_at);
  if n.all_day then
    -- Весь день: с полуночи первого дня до полуночи после последнего.
    v_day_from := (n.starts_at at time zone n.tz)::date;
    v_day_to := greatest(((n.ends_at at time zone n.tz) - interval '1 minute')::date, v_day_from);
    n.starts_at := v_day_from::timestamp at time zone n.tz;
    n.ends_at := (v_day_to + 1)::timestamp at time zone n.tz;
  end if;
  if n.ends_at < n.starts_at then
    raise exception 'cal_end_before_start' using errcode = '22023';
  end if;
  if n.ends_at - n.starts_at > interval '366 days' then
    raise exception 'cal_invalid' using errcode = '22023';
  end if;
  if not public.cal_rrule_valid(n.rrule) or (n.series_id is not null and n.rrule is not null) then
    raise exception 'cal_rrule_invalid' using errcode = '22023';
  end if;
  if n.rrule is not null and nullif(n.rrule->>'until', '') is not null
     and (n.rrule->>'until')::date < (n.starts_at at time zone n.tz)::date then
    raise exception 'cal_rrule_invalid' using errcode = '22023';
  end if;

  if not v_new then
    v_time_changed := n.starts_at is distinct from o.starts_at or n.ends_at is distinct from o.ends_at
                      or n.all_day is distinct from o.all_day or n.tz is distinct from o.tz
                      or n.rrule is distinct from o.rrule;
    v_place_changed := n.location is distinct from o.location or n.video is distinct from o.video;
    if v_time_changed and o.rrule is not null then
      delete from public.cal_events where series_id = o.id;
      n.exdates := '{}';
    end if;
  end if;
  n.updated_at := now();

  if v_new then
    insert into public.cal_events select n.*;
  else
    update public.cal_events
       set calendar_id = n.calendar_id, title = n.title, description = n.description, location = n.location,
           all_day = n.all_day, starts_at = n.starts_at, ends_at = n.ends_at, tz = n.tz, rrule = n.rrule,
           exdates = n.exdates, video = n.video, reminders = n.reminders, updated_at = n.updated_at
     where id = n.id;
  end if;

  -- Участники: организатор всегда в списке.
  if v_new then
    insert into public.cal_attendees (event_id, user_id, response, responded_at)
    values (n.id, coalesce(n.organizer_id, v_uid), 'accepted', now())
    on conflict do nothing;
  end if;
  if p ? 'attendees' then
    if jsonb_typeof(p->'attendees') <> 'array' or jsonb_array_length(p->'attendees') > 200 then
      raise exception 'cal_invalid' using errcode = '22023';
    end if;
    v_target := array(
      select distinct x::uuid from jsonb_array_elements_text(p->'attendees') x
       where public.is_portal_user(x::uuid)
      union
      select n.organizer_id where n.organizer_id is not null);
    select coalesce(array_agg(a.user_id), '{}') into v_removed
      from public.cal_attendees a
     where a.event_id = n.id and not (a.user_id = any (v_target));
    delete from public.cal_attendees where event_id = n.id and user_id = any (v_removed);
    with ins as (
      insert into public.cal_attendees (event_id, user_id)
      select n.id, u from unnest(v_target) u
      on conflict do nothing
      returning user_id)
    select coalesce(array_agg(user_id), '{}') into v_added from ins;
  end if;

  -- Уведомления.
  for r in select a.user_id, a.response from public.cal_attendees a where a.event_id = n.id and a.user_id <> v_uid loop
    if r.user_id = any (v_added) then
      perform public.notif_send_ex(r.user_id, 'cal.invite', 'Приглашение: ' || n.title,
        public.cal_when_text(n.starts_at, n.ends_at, n.all_day, n.tz, r.user_id)
          || case when n.rrule is not null then ' · повторяется' else '' end
          || ' · ' || public.chat_display_name(v_uid),
        public.cal_url(n.id, case when n.series_id is not null then n.starts_at end),
        v_uid, 'cal:' || n.id::text, false, true);
    elsif (v_time_changed or v_place_changed) and r.response <> 'declined' then
      perform public.notif_send_ex(r.user_id, 'cal.change',
        case when v_time_changed then 'Встреча перенесена: ' else 'Встреча изменена: ' end || n.title,
        public.cal_when_text(n.starts_at, n.ends_at, n.all_day, n.tz, r.user_id)
          || coalesce(' · ' || n.location, ''),
        public.cal_url(n.id, case when n.series_id is not null then n.starts_at end),
        v_uid, 'cal:' || n.id::text, false, true);
    end if;
  end loop;
  foreach v_u in array v_removed loop
    continue when v_u = v_uid;
    perform public.notif_send_ex(v_u, 'cal.change', 'Вас убрали из встречи', n.title,
      null, v_uid, null, false, true);
  end loop;

  perform public.cal_broadcast(n.id, v_removed);
  return n.id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.cal_event_json(e cal_events, p_uid uuid, p_occ timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  c public.cal_calendars;
  v_occ timestamptz := coalesce(p_occ, e.starts_at);
  v_end timestamptz := coalesce(p_occ, e.starts_at) + (e.ends_at - e.starts_at);
  a public.cal_attendees;
  v_level text := public.cal_level(e.calendar_id, p_uid);
begin
  select * into c from public.cal_calendars where id = e.calendar_id;
  select * into a from public.cal_attendees where event_id = e.id and user_id = p_uid;
  return jsonb_build_object(
    'id', e.id,
    'calendar', jsonb_build_object('id', c.id, 'name', c.name, 'color', c.color, 'kind', c.kind,
                                   'visible', v_level is not null),
    'title', e.title, 'description', e.description, 'location', e.location,
    'all_day', e.all_day, 'tz', e.tz,
    'starts_at', e.starts_at, 'ends_at', e.ends_at,
    'occ_start', v_occ, 'occ_end', v_end,
    'day_from', (v_occ at time zone e.tz)::date,
    'day_to', case when e.all_day then ((v_end at time zone e.tz) - interval '1 minute')::date
                   else (v_end at time zone e.tz)::date end,
    'rrule', e.rrule, 'series_id', e.series_id, 'original_start', e.original_start,
    'video', e.video, 'reminders', to_jsonb(e.reminders),
    'my_reminders', case when a.user_id is not null then to_jsonb(coalesce(a.reminders, e.reminders)) end,
    'my_response', a.response,
    'organizer_id', e.organizer_id,
    'attendees', coalesce((
      select jsonb_agg(jsonb_build_object('user_id', x.user_id, 'response', x.response)
                       order by (x.user_id = e.organizer_id) desc, x.added_at)
        from public.cal_attendees x where x.event_id = e.id), '[]'::jsonb),
    'can_edit', public.cal_event_access(e, p_uid) = 'edit',
    'created_at', e.created_at);
end;
$function$;

CREATE OR REPLACE FUNCTION public.cal_events_cleanup_ad()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  delete from public.notif_items where group_key = 'cal:' || old.id::text;
  return null;
end;
$function$;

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
      or url = '/tasks/' || old.number
      or url like '/tasks/' || old.number || '?%';
  return null;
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
  elsif v_to = 'done' and t.batch_id is null then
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

CREATE OR REPLACE FUNCTION public.task_update(p_task uuid, p jsonb, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  r record;
  t public.tasks;
  v_boss boolean;
  v_deadline timestamptz;
  v_rule text := public.task_deadline_rule_of(p_task);
  v_project uuid;
  v_creator uuid;
  v_changed boolean := false;
  v_parent uuid;
begin
  select * into r from public.task_require(p_task, 'view');
  select * into t from public.tasks where id = p_task for update;
  v_boss := r.roles && array['creator', 'manager'];

  if (p ? 'title' or p ? 'description' or p ? 'urgent' or p ? 'requires_review' or p ? 'project_id'
      or p ? 'parent_id' or p ? 'result_required')
     and not v_boss then
    raise exception 'task_forbidden' using errcode = '42501';
  end if;
  if p ? 'title' and btrim(coalesce(p->>'title', '')) <> t.title then
    if char_length(btrim(coalesce(p->>'title', ''))) not between 1 and 300 then
      raise exception 'task_title_invalid' using errcode = '22023';
    end if;
    perform public.task_event(p_task, r.uid, 'title',
      jsonb_build_object('from', t.title, 'to', btrim(p->>'title')));
    update public.tasks set title = btrim(p->>'title') where id = p_task;
    v_changed := true;
  end if;
  if p ? 'description' then
    update public.tasks
       set description = case when jsonb_typeof(p->'description') = 'array'
                                   and jsonb_array_length(p->'description') > 0 then p->'description' end
     where id = p_task;
    -- Правки описания в историю — не чаще раза в 10 минут от человека.
    if not exists (select 1 from public.task_events
                    where task_id = p_task and kind = 'description' and actor_id = r.uid
                      and created_at > now() - interval '10 minutes') then
      perform public.task_event(p_task, r.uid, 'description');
    end if;
    v_changed := true;
  end if;
  if p ? 'urgent' and (p->>'urgent')::boolean is distinct from t.urgent then
    update public.tasks set urgent = (p->>'urgent')::boolean where id = p_task;
    perform public.task_event(p_task, r.uid, 'urgent', jsonb_build_object('to', (p->>'urgent')::boolean));
    v_changed := true;
  end if;
  if p ? 'requires_review' and (p->>'requires_review')::boolean is distinct from t.requires_review then
    update public.tasks set requires_review = (p->>'requires_review')::boolean where id = p_task;
    perform public.task_event(p_task, r.uid, 'requires_review',
      jsonb_build_object('to', (p->>'requires_review')::boolean));
    v_changed := true;
  end if;
  if p ? 'result_required' and (p->>'result_required')::boolean is distinct from t.result_required then
    update public.tasks set result_required = coalesce((p->>'result_required')::boolean, false)
     where id = p_task;
    perform public.task_event(p_task, r.uid, 'result_required',
      jsonb_build_object('to', coalesce((p->>'result_required')::boolean, false)));
    v_changed := true;
  end if;
  if p ? 'parent_id' then
    v_parent := nullif(p->>'parent_id', '')::uuid;
    if v_parent is distinct from t.parent_id then
      if v_parent is not null then
        if cardinality(public.task_roles(v_parent, r.uid)) = 0 then
          raise exception 'task_not_found' using errcode = '42501';
        end if;
        -- Без кругов: новая родительская не может быть этой задачей или её подзадачей.
        if v_parent = p_task or exists (
             with recursive up as (
               select x.id, x.parent_id, 1 as depth from public.tasks x where x.id = v_parent
               union all
               select x.id, x.parent_id, up.depth + 1
                 from public.tasks x join up on x.id = up.parent_id
                where up.depth < 100)
             select 1 from up where up.id = p_task) then
          raise exception 'task_parent_invalid' using errcode = '22023';
        end if;
      end if;
      update public.tasks set parent_id = v_parent where id = p_task;
      perform public.task_event(p_task, r.uid, 'parent',
        jsonb_build_object('from', (select x.number from public.tasks x where x.id = t.parent_id),
                           'to', (select x.number from public.tasks x where x.id = v_parent)));
      if v_parent is not null then
        perform public.task_event(v_parent, r.uid, 'subtask',
          jsonb_build_object('number', t.number, 'title', t.title));
        perform public.task_broadcast(v_parent);
      end if;
      if t.parent_id is not null then
        perform public.task_broadcast(t.parent_id);
      end if;
      v_changed := true;
    end if;
  end if;
  if p ? 'project_id' then
    v_project := nullif(p->>'project_id', '')::uuid;
    if v_project is distinct from t.project_id then
      if v_project is not null and public.task_project_role(v_project, r.uid) is null
         and not public.access_has_right(r.uid, 'tasks.admin') then
        raise exception 'project_forbidden' using errcode = '42501';
      end if;
      update public.tasks
         set project_id = v_project,
             stage_id = (select s.id from public.task_stages s where s.project_id = v_project
                          order by s.sort_order, s.created_at limit 1)
       where id = p_task;
      perform public.task_event(p_task, r.uid, 'project',
        jsonb_build_object('from', public.task_project_brief(t.project_id),
                           'to', public.task_project_brief(v_project)));
      v_changed := true;
    end if;
  end if;
  if p ? 'deadline' then
    v_deadline := nullif(p->>'deadline', '')::timestamptz;
    if v_deadline is distinct from t.deadline then
      if not v_boss then
        if not 'assignee' = any (r.roles) or v_rule = 'forbid' then
          raise exception 'task_forbidden' using errcode = '42501';
        end if;
        if v_rule = 'reason' and coalesce(btrim(p_reason), '') = '' then
          raise exception 'task_reason_required' using errcode = '22023';
        end if;
      end if;
      update public.tasks
         set deadline = v_deadline, soon_notified_at = null, overdue_notified_at = null
       where id = p_task;
      perform public.task_event(p_task, r.uid, 'deadline',
        jsonb_build_object('from', t.deadline, 'to', v_deadline), p_reason);
      -- «За N до срока» — за новым сроком; без срока такие напоминания уходят.
      if v_deadline is null then
        delete from public.task_reminders where task_id = p_task and before_minutes is not null;
      else
        update public.task_reminders
           set remind_at = v_deadline - make_interval(mins => before_minutes),
               sent_at = case when v_deadline - make_interval(mins => before_minutes) > now()
                              then null else sent_at end
         where task_id = p_task and before_minutes is not null;
      end if;
      if not v_boss then
        for v_creator in select user_id from public.task_members where task_id = p_task and role = 'creator' loop
          perform public.task_notify(p_task, v_creator, 'task.deadline', 'Исполнитель перенёс срок', r.uid, 'all');
        end loop;
      else
        perform public.task_notify(p_task, m.user_id, 'task.deadline', 'Срок задачи изменён', r.uid, 'all')
           from public.task_members m where m.task_id = p_task and m.role = 'assignee';
      end if;
      v_changed := true;
    end if;
  end if;
  if v_changed then
    perform public.task_touch(p_task, r.uid);
  end if;
  select * into t from public.tasks where id = p_task;
  return public.task_json(t, r.uid, true);
end;
$function$;

CREATE OR REPLACE FUNCTION public.task_json(t tasks, p_uid uuid, p_full boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v jsonb;
  s public.task_user_state;
  v_roles text[];
begin
  select * into s from public.task_user_state where task_id = t.id and user_id = p_uid;
  if p_full then
    v_roles := public.task_roles(t.id, p_uid);
  else
    select coalesce(array_agg(role order by role), '{}') into v_roles
      from public.task_members where task_id = t.id and user_id = p_uid;
  end if;
  v := jsonb_build_object(
    'id', t.id, 'number', t.number, 'title', t.title, 'status', t.status, 'urgent', t.urgent,
    'deadline', t.deadline, 'requires_review', t.requires_review, 'created_by', t.created_by,
    'created_at', t.created_at, 'updated_at', t.updated_at, 'completed_at', t.completed_at,
    'batch_id', t.batch_id,
    'project_id', t.project_id, 'stage_id', t.stage_id, 'recurrence_id', t.recurrence_id,
    'parent_id', t.parent_id,
    'parent_number', (select pt.number from public.tasks pt where pt.id = t.parent_id),
    'subtasks_total', (select count(*) from public.tasks st where st.parent_id = t.id),
    'subtasks_done', (select count(*) from public.tasks st
                       where st.parent_id = t.id and st.status in ('done', 'cancelled')),
    'result_required', t.result_required,
    'has_result', t.result_text is not null,
    'tags', coalesce((select jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'color', g.color)
                                       order by lower(g.name))
                        from public.task_tag_links l join public.task_tags g on g.id = l.tag_id
                       where l.task_id = t.id), '[]'),
    'project', case when t.project_id is not null then public.task_project_brief(t.project_id) end,
    'members', coalesce((select jsonb_agg(jsonb_build_object('user_id', m.user_id, 'role', m.role)
                                          order by m.added_at, m.user_id)
                           from public.task_members m where m.task_id = t.id), '[]'),
    'my_roles', to_jsonb(v_roles),
    'notify', coalesce(s.notify, 'all'),
    'unseen', s.seen_at is null or s.seen_at < t.activity_at,
    'check_total', (select count(*) from public.task_checklist_items i where i.task_id = t.id),
    'check_done', (select count(*) from public.task_checklist_items i
                    where i.task_id = t.id and i.done_at is not null),
    'files_count', (select count(*) from public.task_files f where f.task_id = t.id),
    'comments_count', (select count(*) from public.task_comments c
                        where c.task_id = t.id and c.deleted_at is null)
  );
  if t.batch_id is not null then
    v := v || jsonb_build_object('batch', (
      select jsonb_build_object(
               'total', count(*),
               'done', count(*) filter (where b.status = 'done'),
               'cancelled', count(*) filter (where b.status = 'cancelled'),
               'overdue', count(*) filter (where b.status not in ('done', 'cancelled')
                                             and b.deadline < now()))
        from public.tasks b where b.batch_id = t.batch_id));
  end if;
  if p_full then
    v := v || jsonb_build_object(
      'description', t.description,
      'deadline_rule', public.task_deadline_rule_of(t.id),
      'result', case when t.result_text is not null then
                  jsonb_build_object('text', t.result_text, 'by', t.result_by, 'at', t.result_at) end,
      'parent', case when t.parent_id is null then null
                     when cardinality(public.task_roles(t.parent_id, p_uid)) > 0 then
                       (select public.task_brief(pt) from public.tasks pt where pt.id = t.parent_id)
                     else jsonb_build_object('number', (select pt.number from public.tasks pt
                                                         where pt.id = t.parent_id), 'hidden', true) end,
      'subtasks', coalesce((
        select jsonb_agg(public.task_brief(st) order by st.created_at, st.number)
          from public.tasks st
         where st.parent_id = t.id and cardinality(public.task_roles(st.id, p_uid)) > 0), '[]'),
      'source', case when t.source_chat_id is not null
                      and public.chat_role(t.source_chat_id, p_uid) is not null then
                  jsonb_build_object('chat_id', t.source_chat_id, 'seq', t.source_seq) end,
      'checklists', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', cl.id, 'title', cl.title,
                 'items', coalesce((
                   select jsonb_agg(jsonb_build_object(
                            'id', i.id, 'text', i.text, 'assignee_id', i.assignee_id,
                            'done_at', i.done_at, 'done_by', i.done_by)
                          order by i.sort_order, i.created_at)
                     from public.task_checklist_items i where i.checklist_id = cl.id), '[]'))
               order by cl.sort_order, cl.created_at)
          from public.task_checklists cl where cl.task_id = t.id), '[]'),
      'files', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', f.id, 'path', f.path, 'name', f.name, 'mime', f.mime, 'size', f.size,
                 'width', f.width, 'height', f.height, 'thumb', f.thumb_path,
                 'uploaded_by', f.uploaded_by, 'created_at', f.created_at)
               order by f.created_at)
          from public.task_files f where f.task_id = t.id), '[]'),
      'reminders', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', r.id, 'remind_at', r.remind_at, 'before_minutes', r.before_minutes,
                 'sent_at', r.sent_at)
               order by r.remind_at)
          from public.task_reminders r where r.task_id = t.id and r.user_id = p_uid), '[]'));
  end if;
  return v;
end;
$function$;

CREATE OR REPLACE FUNCTION public.chat_notify_message(m chat_messages)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  c public.chat_chats;
  r record;
  v_author text := public.chat_display_name(m.author_id);
  v_preview text := public.chat_preview_text(m.body_text, m.attachments);
  v_url text := '/chats/' || m.chat_id || '?m=' || m.seq;
  v_reply_author uuid;
  v_name text;
  v_notify text;
  v_muted boolean;
  v_shared boolean;
  v_mentioned boolean;
begin
  select * into c from public.chat_chats where id = m.chat_id;
  v_shared := c.kind in ('group', 'project', 'topic');
  v_name := case when c.kind = 'topic'
                 then coalesce((select g.title from public.chat_chats g where g.id = c.parent_id), 'Группа')
                      || ' › ' || c.title
                 else c.title end;
  if m.reply_to_seq is not null then
    select author_id into v_reply_author from public.chat_messages
     where chat_id = m.chat_id and seq = m.reply_to_seq;
  end if;
  for r in
    select cm.user_id, cm.notify, cm.muted_until, pm.notify as parent_notify, pm.muted_until as parent_muted
      from public.chat_members cm
      left join public.chat_members pm on c.kind = 'topic' and pm.chat_id = c.parent_id and pm.user_id = cm.user_id
     where cm.chat_id = m.chat_id and cm.user_id is distinct from m.author_id
  loop
    -- Тема: строже из двух — уведомления темы и группы.
    v_notify := case when 'none' in (r.notify, coalesce(r.parent_notify, 'all')) then 'none'
                     when 'mentions' in (r.notify, coalesce(r.parent_notify, 'all')) then 'mentions'
                     else 'all' end;
    v_muted := (r.muted_until is not null and r.muted_until >= now())
               or (r.parent_muted is not null and r.parent_muted >= now());
    continue when v_notify = 'none';
    v_mentioned := r.user_id = any (m.mentions) or m.mention_all;
    if v_mentioned or r.user_id = v_reply_author then
      -- Заголовок — кто и где, текст — что: «Вас упомянули» или «Ответ вам».
      perform public.notif_send_ex(r.user_id, 'chat.mention',
        v_author || case when v_shared and nullif(btrim(v_name), '') is not null
                         then ' · ' || v_name else '' end,
        case when v_mentioned then 'Вас упомянули' else 'Ответ вам' end
          || case when v_preview <> '' then ': ' || v_preview else '' end,
        v_url, m.author_id, 'chatmention:' || m.chat_id, false, true);
    elsif v_notify = 'all' and not v_muted then
      if c.kind = 'group' and coalesce((c.settings->>'channel')::boolean, false) then
        perform public.notif_send_ex(r.user_id, 'chat.channel', c.title, v_preview, v_url,
          m.author_id, 'chatchannel:' || m.chat_id, false, true);
      elsif c.kind = 'direct' then
        perform public.notif_send_ex(r.user_id, 'chat.direct', v_author, v_preview, v_url,
          m.author_id, 'chat:' || m.chat_id, false, false);
      elsif v_shared then
        perform public.notif_send_ex(r.user_id, 'chat.group', v_name, v_author || ': ' || v_preview,
          v_url, m.author_id, 'chat:' || m.chat_id, false, false);
      end if;
    end if;
  end loop;
end;
$function$;

CREATE OR REPLACE FUNCTION public.task_file_allowed(p_name text, p_write boolean DEFAULT false)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_folder text := split_part(coalesce(p_name, ''), '/', 1);
begin
  if v_uid is null or not public.is_portal_user(v_uid) then
    return false;
  end if;
  if v_folder = 'new' then
    return split_part(p_name, '/', 2) = v_uid::text
        or (not p_write and exists (
              select 1 from public.task_files f
               where (f.path = p_name or f.thumb_path = p_name)
                 and cardinality(public.task_roles(f.task_id, v_uid)) > 0));
  end if;
  if v_folder !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return false;
  end if;
  -- Файлы комментариев: <задача>/comments/<автор>/… — пишет любой, кто видит задачу, в свою папку.
  if p_write and split_part(p_name, '/', 2) = 'comments' then
    return split_part(p_name, '/', 3) = v_uid::text
       and coalesce(cardinality(public.task_roles(v_folder::uuid, v_uid)) > 0, false);
  end if;
  if p_write then
    return coalesce(public.task_roles(v_folder::uuid, v_uid)
                    && array['creator', 'manager', 'assignee', 'coassignee'], false);
  end if;
  return coalesce(cardinality(public.task_roles(v_folder::uuid, v_uid)) > 0, false);
end;
$function$;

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
          or exists (select 1 from public.task_templates tt
                      where strpos(tt.task::text, 'kbfile:' || p_name) > 0);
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


alter table public.tasks drop column if exists chat_id;
alter table public.cal_events drop column if exists chat_id;
drop function if exists public.task_chat_open(uuid);
drop function if exists public.task_chat_sync(uuid);
drop function if exists public.cal_event_chat_open(uuid);
drop function if exists public.cal_event_chat_sync(uuid);

alter table public.chat_chats drop constraint if exists chat_chats_kind_check;
alter table public.chat_chats add constraint chat_chats_kind_check
  check (kind = any (array['direct', 'group', 'self', 'project', 'topic']));

-- ---- Комментарии задач ------------------------------------------------------------------

create or replace function public.task_comment_json(c public.task_comments, p_uid uuid, p_boss boolean)
 returns jsonb
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select jsonb_build_object(
    'id', c.id,
    'task_id', c.task_id,
    'author_id', c.author_id,
    'body', case when c.deleted_at is null then c.body else '' end,
    'attachments', case when c.deleted_at is null then c.attachments else '[]'::jsonb end,
    'reply_to', case when c.reply_to is not null then (
      select jsonb_build_object(
        'id', r.id, 'author_id', r.author_id,
        'body', case when r.deleted_at is null then left(r.body, 200) else '' end,
        'files', case when r.deleted_at is null then jsonb_array_length(r.attachments) else 0 end,
        'deleted', r.deleted_at is not null)
        from public.task_comments r where r.id = c.reply_to) end,
    'created_at', c.created_at,
    'edited_at', c.edited_at,
    'deleted', c.deleted_at is not null,
    'can_edit', c.deleted_at is null and c.author_id = p_uid,
    'can_delete', c.deleted_at is null and (c.author_id = p_uid or p_boss))
$function$;
revoke all on function public.task_comment_json(public.task_comments, uuid, boolean) from public, anon, authenticated;

create or replace function public.task_comments(p_task uuid, p_before timestamptz default null,
                                                p_limit integer default 100)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
declare
  r record;
  v_lim integer := least(greatest(coalesce(p_limit, 100), 1), 200);
  v_items jsonb;
  v_first timestamptz;
begin
  r := public.task_require(p_task, 'read');
  select coalesce(jsonb_agg(public.task_comment_json(x.c, r.uid, r.roles && array['creator', 'manager'])
                            order by (x.c).created_at, (x.c).id), '[]'::jsonb),
         min((x.c).created_at)
    into v_items, v_first
    from (select c from public.task_comments c
           where c.task_id = p_task
             and (p_before is null or c.created_at < p_before)
             and (c.deleted_at is null or exists (
                   select 1 from public.task_comments a where a.reply_to = c.id and a.deleted_at is null))
           order by c.created_at desc, c.id desc
           limit v_lim) x;
  return jsonb_build_object(
    'items', v_items,
    'has_more', v_first is not null and exists (
      select 1 from public.task_comments c where c.task_id = p_task and c.created_at < v_first));
end;
$function$;
revoke all on function public.task_comments(uuid, timestamptz, integer) from public, anon;
grant execute on function public.task_comments(uuid, timestamptz, integer) to authenticated;
comment on function public.task_comments(uuid, timestamptz, integer) is
  'Комментарии задачи (по возрастанию времени, последние p_limit до p_before): автор, текст, файлы, ответ на что. Тому, кто видит задачу.';

create or replace function public.task_comment_add(p_task uuid, p_body text, p_reply_to uuid default null,
                                                   p_files jsonb default '[]'::jsonb,
                                                   p_client_id uuid default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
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
  v_preview := left(regexp_replace(v_body, '\s+', ' ', 'g'), 300);
  if v_preview = '' then
    v_preview := case when n = 1 then 'Файл: ' || (v_files->0->>'name') else 'Файлы: ' || n end;
  end if;
  for v_u in
    select m.user_id from public.task_members m where m.task_id = p_task and m.user_id <> r.uid
    union
    select v_reply.author_id
     where v_reply.author_id is not null and v_reply.author_id <> r.uid
       and cardinality(public.task_roles(p_task, v_reply.author_id)) > 0
  loop
    select s.notify into v_level from public.task_user_state s where s.task_id = p_task and s.user_id = v_u;
    v_level := coalesce(v_level, 'all');
    continue when v_level = 'none'
               or (v_level = 'mine' and v_u is distinct from v_reply.author_id);
    perform public.notif_send(v_u, 'task.comment',
      v_author || ' · #' || t.number || ' ' || t.title,
      case when v_u = v_reply.author_id then 'Ответ вам: ' else '' end || v_preview,
      '/tasks/' || t.number || '?comment=' || c.id, r.uid, 'taskcomment:' || p_task);
  end loop;

  return public.task_comment_json(c, r.uid, v_boss);
end;
$function$;
revoke all on function public.task_comment_add(uuid, text, uuid, jsonb, uuid) from public, anon;
grant execute on function public.task_comment_add(uuid, text, uuid, jsonb, uuid) to authenticated;
comment on function public.task_comment_add(uuid, text, uuid, jsonb, uuid) is
  'Комментарий к задаче (текст, до 10 файлов из <задача>/comments/<автор>/, ответ на комментарий). Тому, кто видит задачу; уведомление task.comment участникам.';

create or replace function public.task_comment_edit(p_id uuid, p_body text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  c public.task_comments;
  r record;
  v_body text := btrim(coalesce(p_body, ''));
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
    update public.task_comments set body = v_body, edited_at = now() where id = p_id returning * into c;
    perform public.task_broadcast(c.task_id);
  end if;
  return public.task_comment_json(c, r.uid, r.roles && array['creator', 'manager']);
end;
$function$;
revoke all on function public.task_comment_edit(uuid, text) from public, anon;
grant execute on function public.task_comment_edit(uuid, text) to authenticated;
comment on function public.task_comment_edit(uuid, text) is 'Изменить текст своего комментария к задаче.';

create or replace function public.task_comment_delete(p_id uuid)
 returns void
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  c public.task_comments;
  r record;
begin
  select * into c from public.task_comments where id = p_id for update;
  if not found then
    raise exception 'task_comment_not_found' using errcode = '22023';
  end if;
  r := public.task_require(c.task_id, 'read');
  if c.deleted_at is not null then
    return;
  end if;
  if c.author_id is distinct from r.uid and not r.roles && array['creator', 'manager'] then
    raise exception 'task_forbidden' using errcode = '42501';
  end if;
  update public.task_comments
     set deleted_at = now(), body = '', attachments = '[]'::jsonb
   where id = p_id;
  perform public.task_broadcast(c.task_id);
end;
$function$;
revoke all on function public.task_comment_delete(uuid) from public, anon;
grant execute on function public.task_comment_delete(uuid) to authenticated;
comment on function public.task_comment_delete(uuid) is
  'Удалить комментарий к задаче (автор, постановщик, руководитель): текст и файлы стираются.';

-- Убранные файлы комментариев — в очередь стирания (стирает, только если на файл больше нет ссылок).
create or replace function public.task_comments_files_aud()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
begin
  if tg_op = 'DELETE' or old.attachments is distinct from new.attachments then
    perform public.storage_purge_enqueue('task-files', array(
      select x from jsonb_array_elements(old.attachments) e, lateral (values (e->>'path'), (e->>'thumb')) v(x)
       where x is not null));
  end if;
  return null;
end;
$function$;
revoke all on function public.task_comments_files_aud() from public, anon, authenticated;
drop trigger if exists task_comments_files_aud on public.task_comments;
create trigger task_comments_files_aud after update or delete on public.task_comments
  for each row execute function public.task_comments_files_aud();

-- Чек-листы фокус-группы: обсуждение задачи — комментариями, у встречи чата
-- и видеозвонка больше нет.
update public.dev_test_items i
   set details = E'Удобно ли обсуждать задачу в комментариях: ответы, файлы, уведомления о новом\n'
                 'Удобно ли вести чек-лист и подзадачи; легко ли сделать задачу из сообщения в чате',
       title = 'Обсуждать в комментариях'
  from public.dev_test_plans p
 where i.plan_id = p.id and p.key = 'tasks' and i.key = 'discuss';
update public.dev_test_items i
   set details = E'Понятно ли из события, куда и когда идти: место, ссылка на звонок в описании\n'
                 'Вовремя ли приходят напоминания',
       title = 'Провести встречу'
  from public.dev_test_plans p
 where i.plan_id = p.id and p.key = 'calendar' and i.key = 'meeting';

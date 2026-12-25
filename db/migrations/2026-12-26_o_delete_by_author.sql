-- Удаляет только тот, кто поставил (решение владельца 2026-12-25): встречу —
-- организатор, задачу — постановщик. Правка — как раньше: событие меняет и тот,
-- у кого календарь открыт на правку, задачу — руководитель и ведущие проекта.
-- Исключение, чтобы запись не осталась навсегда: организатора или постановщика
-- на портале больше нет — удаляет тот, кто может её править.
-- `can_delete` в карточках события и задачи — показывать ли кнопку «Удалить».

create or replace function public.cal_event_can_delete(e public.cal_events, p_uid uuid)
returns boolean
language sql
stable security definer
set search_path to 'public'
as $function$
  select case
    when p_uid is null or not public.is_portal_user(p_uid) then false
    when e.organizer_id is not null and public.is_portal_user(e.organizer_id) then e.organizer_id = p_uid
    else coalesce(public.cal_event_access(e, p_uid) = 'edit', false)
  end
$function$;
revoke all on function public.cal_event_can_delete(public.cal_events, uuid) from public, anon, authenticated;
grant execute on function public.cal_event_can_delete(public.cal_events, uuid) to service_role;
comment on function public.cal_event_can_delete(public.cal_events, uuid) is
  'Может ли человек удалить событие: только организатор; организатора нет на портале — тот, кто может править. Внутренняя.';

create or replace function public.task_can_delete(p_task uuid, p_uid uuid)
returns boolean
language sql
stable security definer
set search_path to 'public'
as $function$
  select case
    when p_uid is null or not public.is_portal_user(p_uid) then false
    when exists (select 1 from public.task_members m
                  where m.task_id = p_task and m.role = 'creator' and public.is_portal_user(m.user_id))
      then exists (select 1 from public.task_members m
                    where m.task_id = p_task and m.role = 'creator' and m.user_id = p_uid)
    else public.task_is_manager(p_task, p_uid)
  end
$function$;
revoke all on function public.task_can_delete(uuid, uuid) from public, anon, authenticated;
grant execute on function public.task_can_delete(uuid, uuid) to service_role;
comment on function public.task_can_delete(uuid, uuid) is
  'Может ли человек удалить задачу: только постановщик; постановщика нет на портале — тот, кто ведёт задачу. Внутренняя.';

create or replace function public.cal_event_json(e cal_events, p_uid uuid, p_occ timestamp with time zone DEFAULT NULL::timestamp with time zone)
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
    'video', e.video, 'color', e.color, 'reminders', to_jsonb(e.reminders),
    'my_reminders', case when a.user_id is not null then to_jsonb(coalesce(a.reminders, e.reminders)) end,
    'my_response', a.response,
    'organizer_id', e.organizer_id,
    'attendees', coalesce((
      select jsonb_agg(jsonb_build_object('user_id', x.user_id, 'response', x.response)
                       order by (x.user_id = e.organizer_id) desc, x.added_at)
        from public.cal_attendees x where x.event_id = e.id), '[]'::jsonb),
    'can_edit', public.cal_event_access(e, p_uid) = 'edit',
    'can_delete', public.cal_event_can_delete(e, p_uid),
    'created_at', e.created_at);
end;
$function$;

create or replace function public.cal_event_delete(p_id uuid, p_occ timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := public.chat_require_portal();
  e public.cal_events := public.cal_require_event(p_id, 'edit', true);
  r record;
  v_users uuid[];
begin
  if not public.cal_event_can_delete(e, v_uid) then
    raise exception 'cal_delete_forbidden' using errcode = '42501';
  end if;
  select coalesce(array_agg(a.user_id), '{}') into v_users from public.cal_attendees a where a.event_id = e.id;
  if p_occ is not null and e.rrule is not null then
    if not exists (select 1 from public.cal_occurrences(e, p_occ, p_occ + interval '1 second') o where o = p_occ) then
      return;
    end if;
    update public.cal_events set exdates = array_append(exdates, p_occ), updated_at = now() where id = e.id;
    for r in select a.user_id from public.cal_attendees a
              where a.event_id = e.id and a.user_id <> v_uid and a.response <> 'declined' loop
      perform public.notif_send_ex(r.user_id, 'cal.change', 'Отменено: ' || e.title,
        public.cal_when_text(p_occ, p_occ + (e.ends_at - e.starts_at), e.all_day, e.tz, r.user_id),
        public.cal_url(e.id), v_uid, 'cal:' || e.id::text, false, true);
    end loop;
    perform public.cal_broadcast(e.id);
    return;
  end if;
  for r in select a.user_id from public.cal_attendees a
            where a.event_id = e.id and a.user_id <> v_uid and a.response <> 'declined' loop
    perform public.notif_send_ex(r.user_id, 'cal.change', 'Встреча отменена: ' || e.title,
      public.cal_when_text(e.starts_at, e.ends_at, e.all_day, e.tz, r.user_id)
        || case when e.rrule is not null then ' · все повторения' else '' end,
      null, v_uid, null, false, true);
  end loop;
  delete from public.cal_events where id = e.id;
  perform public.cal_broadcast(e.id, v_users);
end;
$function$;

create or replace function public.task_json(t tasks, p_uid uuid, p_full boolean DEFAULT false)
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
                        where c.task_id = t.id and c.deleted_at is null),
    'comments_new', (select count(*) from public.task_comments c
                      where c.task_id = t.id and c.deleted_at is null
                        and c.author_id is distinct from p_uid
                        and (s.seen_at is null or c.created_at > s.seen_at)),
    'has_description', btrim(t.description_text) <> ''
  );
  if t.batch_id is not null then
    v := v || jsonb_build_object('batch', (
      select jsonb_build_object(
               'total', count(*),
               'done', count(*) filter (where b.status = 'done'),
               'cancelled', count(*) filter (where b.status = 'cancelled'),
               'overdue', count(*) filter (where b.status in ('new', 'in_progress', 'deferred')
                                             and b.deadline < now()))
        from public.tasks b where b.batch_id = t.batch_id));
  end if;
  if p_full then
    v := v || jsonb_build_object(
      'description', t.description,
      'deadline_rule', public.task_deadline_rule_of(t.id),
      'can_delete', public.task_can_delete(t.id, p_uid),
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

create or replace function public.task_delete(p_task uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid;
  v_roles text[];
begin
  select uid, roles into v_uid, v_roles from public.task_require(p_task, 'view');
  if not public.task_can_delete(p_task, v_uid) then
    raise exception 'task_delete_forbidden' using errcode = '42501';
  end if;
  -- Открытые доски участников убирают карточку сразу.
  perform public.task_broadcast(p_task);
  delete from public.tasks where id = p_task;
end;
$function$;

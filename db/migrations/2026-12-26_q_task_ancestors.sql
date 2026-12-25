-- ============================================================================
-- Карточка задачи: хлебные крошки (решение владельца 2026-12-25). Карточка
-- (`task_json` с p_full) отдаёт `ancestors` — всю цепочку родительских задач
-- от самой верхней до ближайшей: номер, название и проект. Задача, которую
-- человек не видит, — `{"hidden": true}`, без названия и номера.
-- Там же — чек-лист «Задачи» раздела «Разработка». Идемпотентно.
-- ============================================================================

create or replace function public.task_ancestors(p_task uuid, p_uid uuid)
returns jsonb
language sql
stable security definer
set search_path to 'public'
as $function$
  with recursive up as (
    select t.parent_id as id, 1 as depth
      from public.tasks t where t.id = p_task and t.parent_id is not null
    union all
    select t.parent_id, up.depth + 1
      from up join public.tasks t on t.id = up.id
     where t.parent_id is not null and up.depth < 50
  )
  select coalesce(jsonb_agg(
           case when cardinality(public.task_roles(a.id, p_uid)) > 0 then
             jsonb_build_object(
               'id', a.id, 'number', a.number, 'title', a.title,
               'project', case when a.project_id is not null
                               then public.task_project_brief(a.project_id) end)
           else jsonb_build_object('hidden', true) end
           order by up.depth desc), '[]')
    from up join public.tasks a on a.id = up.id
$function$;

comment on function public.task_ancestors(uuid, uuid) is
  'Родительские задачи от верхней к ближайшей (номер, название, проект) для хлебных крошек карточки; невидимые человеку — {hidden: true}. Внутренняя: зовёт task_json.';
revoke all on function public.task_ancestors(uuid, uuid) from public, anon, authenticated;
grant execute on function public.task_ancestors(uuid, uuid) to service_role;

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
      'ancestors', public.task_ancestors(t.id, p_uid),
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

-- Кнопок вверху карточки больше нет — статус меняют полем «Статус».
update public.dev_test_items i
   set details = replace(i.details,
         '; удобно ли начинать и завершать задачу кнопками вверху карточки', '')
  from public.dev_test_plans p
 where p.key = 'tasks' and i.plan_id = p.id and i.key = 'work';

update public.dev_test_items i
   set details = i.details || E'\n' || v.line
  from public.dev_test_plans p,
       (values
    ('tasks', 'work', 'В карточке задачи: понятно ли поле «Статус» — стрелка вправо и галочка; легко ли вернуть задачу на доработку'),
    ('tasks', 'discuss', 'Удобно ли переходить из подзадачи к главной задаче и проекту по строке вверху карточки')
       ) as v (plan, key, line)
 where p.key = v.plan and i.plan_id = p.id and i.key = v.key
   and position(v.line in i.details) = 0;

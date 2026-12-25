-- ============================================================================
-- MCP портала, «Задачи»: правки по аудиту 2026-12-24 (MCP.md, «Аудит»).
--
--  * `task_get` — чтение задачи ИИ-агентом (`mcp_request()`) не отмечает её
--    просмотренной и не гасит счётчик «с новым»: «увидел» — это человек;
--  * `task_ids_by_numbers(номера)` — id и названия задач по номерам одним
--    запросом (только видимые вызывающему, до 200): массовые действия и
--    «первые задачи регулярной» не открывают каждую задачу целиком;
--  * `task_is_admin()` — есть ли у вызывающего право «Администратор задач»
--    (список «вся компания» без него — отказ, а не свои задачи молча);
--  * `task_checklist_create(задача, название, пункты)` — чек-лист сразу с
--    пунктами одной транзакцией: теми же `task_checklist_save` и
--    `task_check_item_save` (их проверки и уведомления), отказ на любом
--    пункте — не создано ничего.
--
-- Идемпотентно.
-- ============================================================================

create or replace function public.task_get(p_number bigint)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := public.chat_require_portal();
  t public.tasks;
  v_unseen boolean;
begin
  select * into t from public.tasks where number = p_number;
  if not found or cardinality(public.task_roles(t.id, v_uid)) = 0 then
    raise exception 'task_not_found' using errcode = '42501';
  end if;
  -- Агент (MCP) читает от имени человека: просмотренной задачу это не делает.
  if not coalesce(public.mcp_request(), false)
     and exists (select 1 from public.task_members where task_id = t.id and user_id = v_uid) then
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
$function$;

comment on function public.task_get(bigint) is
  'Задачи: карточка задачи по номеру (тому, кто её видит). Человеку отмечает задачу просмотренной; ИИ-агенту (MCP) — нет';

-- ---------------------------------------------------------------- номера → id

create or replace function public.task_ids_by_numbers(p_numbers bigint[])
returns table (number bigint, id uuid, title text)
language plpgsql
stable
security definer
set search_path = public
as $function$
declare
  v_uid uuid := public.chat_require_portal();
begin
  if coalesce(cardinality(p_numbers), 0) > 200 then
    raise exception 'too_many' using errcode = '22023';
  end if;
  return query
  select t.number, t.id, t.title
    from public.tasks t
   where t.number = any (coalesce(p_numbers, '{}'::bigint[]))
     and cardinality(public.task_roles(t.id, v_uid)) > 0
   order by t.number;
end;
$function$;

revoke all on function public.task_ids_by_numbers(bigint[]) from public, anon;
grant execute on function public.task_ids_by_numbers(bigint[]) to authenticated;

comment on function public.task_ids_by_numbers(bigint[]) is
  'Задачи: id и названия задач по номерам (до 200) — только те, что вызывающий видит; ничего не отмечает';

-- ---------------------------------------------------------------- «Администратор задач»

create or replace function public.task_is_admin()
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $function$
declare
  v_uid uuid := public.chat_require_portal();
begin
  return coalesce(public.access_has_right(v_uid, 'tasks.admin'), false);
end;
$function$;

revoke all on function public.task_is_admin() from public, anon;
grant execute on function public.task_is_admin() to authenticated;

comment on function public.task_is_admin() is
  'Задачи: есть ли у вызывающего право «Администратор задач» (видит задачи всей компании)';

-- ---------------------------------------------------------------- чек-лист с пунктами

create or replace function public.task_checklist_create(p_task uuid, p_title text, p_items jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_items jsonb := case when jsonb_typeof(p_items) = 'array' then p_items else '[]'::jsonb end;
  v_id uuid;
  x jsonb;
begin
  -- Права, пределы, «Кому можно» и уведомления — у самих функций кнопок.
  perform public.chat_require_portal();
  if jsonb_array_length(v_items) > 100 then
    raise exception 'task_too_many_items' using errcode = '22023';
  end if;
  v_id := public.task_checklist_save(p_task, null, p_title);
  for x in select e from jsonb_array_elements(v_items) with ordinality as a(e, n) order by n
  loop
    perform public.task_check_item_save(v_id, null, x->>'text', nullif(x->>'assignee_id', '')::uuid);
  end loop;
  return v_id;
end;
$function$;

revoke all on function public.task_checklist_create(uuid, text, jsonb) from public, anon;
grant execute on function public.task_checklist_create(uuid, text, jsonb) to authenticated;

comment on function public.task_checklist_create(uuid, text, jsonb) is
  'Задачи: новый чек-лист сразу с пунктами [{text, assignee_id}] одной транзакцией (до 100; права и уведомления — как у task_checklist_save и task_check_item_save); отказ на любом пункте — не создано ничего';

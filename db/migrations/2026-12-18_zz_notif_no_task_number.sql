-- Уведомления о задачах без номера (решение владельца 2026-12-18: номера
-- задач убраны из интерфейса — «#8 название» в ленте, пуше и письме
-- путал). Текст: первая строка — название задачи, дальше — срок и проект;
-- комментарий — заголовок «Кто · название». Ссылка по-прежнему
-- /tasks/<номер> (адрес задачи). Старые строки ленты портал показывает без
-- номера сам (lib/notifications/present.ts).
-- Актуальные определения task_notify и task_comment_add — здесь.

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
  elsif p_kind in ('task.review', 'task.done') and nullif(btrim(t.result_text), '') is not null then
    v_body := v_body || E'\nРезультат: ' || left(btrim(t.result_text), 300);
  end if;

  perform public.notif_send(p_user, p_kind, v_title, v_body,
                            '/tasks/' || t.number, p_actor, 'task:' || p_task);
end;
$function$;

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
      v_author || ' · ' || t.title,
      case when v_u = v_reply.author_id then 'Ответ вам: ' else '' end || v_preview,
      '/tasks/' || t.number || '?comment=' || c.id, r.uid, 'taskcomment:' || p_task);
  end loop;

  return public.task_comment_json(c, r.uid, v_boss);
end;
$function$;

-- Подробные уведомления о задачах (решение владельца 2026-12-16: «в задачах —
-- кто что поставил, в чате — кто что написал; по нажатию — туда»).
--
-- 1) task_notify — в тексте не только «#номер название» и срок:
--    «Срочно: …» в заголовке у срочной задачи (поставили, срок через час,
--    просрочена, напоминание, вернули), проект задачи рядом со сроком,
--    у «Вернули на доработку» — комментарий того, кто вернул, у «Ждёт
--    проверки» и «Завершена» — написанный результат. Кто сделал — по-прежнему
--    `p_actor` (портал сам допишет строку «кто» в пуше).
-- 2) Комментарии в обсуждении задачи (чат `kind = 'task'`) — свой вид
--    `task.comment` («Задачи → Комментарии в обсуждении моих задач»), пуш по
--    умолчанию включён: раньше они шли как «Сообщения в группах», а у них пуш
--    по умолчанию выключен — исполнитель не узнавал, что постановщик что-то
--    уточнил. Заголовок — «Кто · #номер название», текст — сообщение, ссылка
--    — на сообщение в обсуждении. «Уведомления: нет» у задачи
--    (task_user_state.notify = 'none') и тишина чата их глушат; упоминания и
--    ответы — как раньше, `chat.mention`.
--    notif_default_push не меняется: `task.comment` в ней не исключён.

-- 1. task_notify ---------------------------------------------------------------

create or replace function public.task_notify(p_task uuid, p_user uuid, p_kind text, p_title text,
                                              p_actor uuid, p_level text default 'mine')
returns void
language plpgsql
security definer
set search_path = public
as $$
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

  v_body := '#' || t.number || ' ' || t.title;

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
$$;

revoke all on function public.task_notify(uuid, uuid, text, text, uuid, text) from public, anon, authenticated;
grant execute on function public.task_notify(uuid, uuid, text, text, uuid, text) to service_role;

-- 2. chat_notify_message — комментарии в обсуждении задачи ----------------------

create or replace function public.chat_notify_message(m public.chat_messages)
returns void
language plpgsql
security definer
set search_path = public
as $$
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
  v_task public.tasks;
begin
  select * into c from public.chat_chats where id = m.chat_id;
  v_shared := c.kind in ('group', 'task', 'project', 'event', 'topic');
  v_name := case when c.kind = 'topic'
                 then coalesce((select g.title from public.chat_chats g where g.id = c.parent_id), 'Группа')
                      || ' › ' || c.title
                 else c.title end;
  if c.kind = 'task' then
    select * into v_task from public.tasks where chat_id = c.id limit 1;
  end if;
  if m.reply_to_seq is not null then
    select author_id into v_reply_author from public.chat_messages
     where chat_id = m.chat_id and seq = m.reply_to_seq;
  end if;
  for r in
    select cm.user_id, cm.notify, cm.muted_until, pm.notify as parent_notify, pm.muted_until as parent_muted,
           ts.notify as task_notify
      from public.chat_members cm
      left join public.chat_members pm on c.kind = 'topic' and pm.chat_id = c.parent_id and pm.user_id = cm.user_id
      left join public.task_user_state ts on v_task.id is not null and ts.task_id = v_task.id
                                          and ts.user_id = cm.user_id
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
        v_author || case when v_task.id is not null then ' · #' || v_task.number || ' ' || v_task.title
                         when v_shared and nullif(btrim(v_name), '') is not null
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
      elsif v_task.id is not null then
        -- Обсуждение задачи: «Кто · #номер название», текст — сообщение.
        if coalesce(r.task_notify, 'all') <> 'none' then
          perform public.notif_send_ex(r.user_id, 'task.comment',
            v_author || ' · #' || v_task.number || ' ' || v_task.title, v_preview,
            v_url, m.author_id, 'chat:' || m.chat_id, false, false);
        end if;
      elsif v_shared then
        perform public.notif_send_ex(r.user_id, 'chat.group', v_name, v_author || ': ' || v_preview,
          v_url, m.author_id, 'chat:' || m.chat_id, false, false);
      end if;
    end if;
  end loop;
end;
$$;

revoke all on function public.chat_notify_message(public.chat_messages) from public, anon, authenticated;

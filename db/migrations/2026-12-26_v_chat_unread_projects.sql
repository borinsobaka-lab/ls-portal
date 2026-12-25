-- Новые сообщения на кнопке «Чат проекта» (решение владельца 2026-12-25) —
-- без отдельного запроса: chat_unread_summary (часть `chats` общего запроса
-- счётчиков каркаса) и так считает непрочитанные по каждому чату человека,
-- теперь отдаёт ещё и `projects` — {id чата проекта: сколько новых}, только
-- чаты с новыми, до 100 на чат. Чат без звука здесь тоже есть: кнопка —
-- не уведомление. `chats`, `muted`, `messages` — как раньше.

create or replace function public.chat_unread_summary()
 returns jsonb
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  with mine as (
    select c.id, c.kind, cm.last_read_seq, c.last_seq,
           (c.last_seq > cm.last_read_seq
            or (c.kind = 'group' and public.chat_has_new(c.id, cm.user_id))) as has_new,
           cm.notify <> 'none' and (cm.muted_until is null or cm.muted_until < now())
             and (pm.user_id is null
                  or (pm.notify <> 'none' and (pm.muted_until is null or pm.muted_until < now())))
             as loud
      from public.chat_members cm
      join public.chat_chats c on c.id = cm.chat_id
      left join public.chat_members pm on c.kind = 'topic' and pm.chat_id = c.parent_id
                                       and pm.user_id = cm.user_id
     where cm.user_id = auth.uid()
  ), counted as materialized (
    -- Сообщения читаем только у чатов, где есть что считать.
    select mine.*,
           case when last_seq > last_read_seq and (loud or kind = 'project') then (
             select count(*) from (
               select 1 from public.chat_messages m
                where m.chat_id = mine.id and m.seq > mine.last_read_seq
                  and m.author_id is distinct from auth.uid() and m.deleted_at is null
                limit 100) u)
           else 0 end as unread
      from mine
  )
  select jsonb_build_object(
    'chats', count(*) filter (where kind <> 'topic' and has_new and loud),
    'muted', count(*) filter (where kind <> 'topic' and has_new and not loud),
    'messages', coalesce(sum(unread) filter (where loud), 0)::int,
    'projects', coalesce(jsonb_object_agg(id, unread) filter (where kind = 'project' and unread > 0), '{}'))
    from counted
$function$;

revoke all on function public.chat_unread_summary() from public, anon;
grant execute on function public.chat_unread_summary() to authenticated, service_role;

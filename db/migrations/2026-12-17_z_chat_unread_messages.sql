-- Число новых сообщений в названии вкладки портала (решение владельца
-- 2026-12-17: «во вкладке браузера писать, сколько новых сообщений»).
--
-- chat_unread_summary отдаёт ещё и `messages` — сколько непрочитанных
-- сообщений (чужих, не удалённых) во всех чатах со звуком, темы групп —
-- тоже (тишина группы — тишина её тем), не больше 100 на чат, как в
-- chat_list. `chats` и `muted` считаются как раньше.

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
  )
  select jsonb_build_object(
    'chats', count(*) filter (where kind <> 'topic' and has_new and loud),
    'muted', count(*) filter (where kind <> 'topic' and has_new and not loud),
    'messages', coalesce(sum((
       select count(*) from (
         select 1 from public.chat_messages m
          where m.chat_id = mine.id and m.seq > mine.last_read_seq
            and m.author_id is distinct from auth.uid() and m.deleted_at is null
          limit 100) u)) filter (where loud and last_seq > last_read_seq), 0)::int)
    from mine
$function$;

revoke all on function public.chat_unread_summary() from public, anon;
grant execute on function public.chat_unread_summary() to authenticated, service_role;

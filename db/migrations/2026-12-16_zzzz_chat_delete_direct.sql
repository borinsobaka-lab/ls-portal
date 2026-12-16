-- Удалить личную переписку (решение владельца 2026-12-16): в личном чате
-- («Информация» → «Удалить переписку») любой из двух собеседников удаляет
-- чат целиком — у обоих. Сообщения, реакции, закрепы, звонки, отложенные —
-- каскадом; файлы папки чата в `chat-files` — в очередь стирания, папки и
-- уведомления — триггер `chat_chats_cleanup_ad` (как у удалённой группы).
-- Файлы, пересланные в другие чаты, держит `storage_file_referenced`.
-- Следующее сообщение тому же человеку заводит новый чат (`chat_open_direct`).

create or replace function public.chat_delete_direct(p_chat uuid)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_uid uuid := public.chat_require_portal();
begin
  if public.chat_role(p_chat, v_uid) is null
     or (select kind from public.chat_chats where id = p_chat) is distinct from 'direct' then
    raise exception 'chat_forbidden' using errcode = '42501';
  end if;
  perform public.chat_broadcast(p_chat, jsonb_build_object('type', 'removed'));
  delete from public.chat_chats where id = p_chat;
end;
$$;

revoke all on function public.chat_delete_direct(uuid) from public, anon;
grant execute on function public.chat_delete_direct(uuid) to authenticated;

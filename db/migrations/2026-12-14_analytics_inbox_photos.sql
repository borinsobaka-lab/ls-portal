-- Keep simulated replies aligned with the portal's per-message limit.
create or replace function public.an_inbox_demo_message(p_dialog bigint,p_incoming boolean,p_body text,p_images integer)
returns void language plpgsql security definer set search_path=public as $$
declare target jsonb; cid bigint; mid bigint; peer bigint;
begin
 target:=public.an_inbox_reply_target(p_dialog);
 cid:=(target->>'community_id')::bigint; peer:=(target->>'peer_id')::bigint;
 perform 1 from public.an_inbox_communities where id=cid and is_demo and is_active for update;
 if not found then raise exception 'Нужна тестовая группа.'; end if;
 select coalesce(max(vk_message_id),0)+1 into mid from public.an_inbox_messages where community_id=cid;
 if p_incoming then
  perform public.an_inbox_store_message(cid,'message_new',peer,mid,floor(extract(epoch from now()))::bigint,
     peer,false,null,'Спасибо! Можно записаться на ближайшую тренировку?','{}');
 else
  if p_images is null or p_images not between 0 and 10 or char_length(coalesce(p_body,''))>4000 or
     (p_images=0 and btrim(coalesce(p_body,''))='') then raise exception 'Проверьте текст и вложения.'; end if;
  perform public.an_inbox_reply_store(auth.uid(),p_dialog,mid,coalesce(p_body,'')||
   case when p_images>0 then ' [Тестовых фото: '||p_images||']' else '' end,'[]');
 end if;
end;
$$;

revoke all on function public.an_inbox_demo_message(bigint,boolean,text,integer) from public,anon;
grant execute on function public.an_inbox_demo_message(bigint,boolean,text,integer) to authenticated;

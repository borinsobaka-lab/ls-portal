-- ============================================================================
-- Чаты (решения владельца 2026-12-24):
--  1. папки — свой цвет и порядок перетаскиванием;
--  2. кружочки: видео с пометкой `round` — длительность, первый кадр
--     миниатюрой, превью «Видеосообщение (м:сс)»;
--  3. звонок на телефоне: пуш повторяется, пока звонят (раз в 9 с, 45 с),
--     «Отклонить» прямо из уведомления, не ответили — уведомление само
--     становится «Пропущенный видеозвонок».
-- Идемпотентно.
-- ============================================================================

-- ---- 1. Папки ---------------------------------------------------------------

alter table public.chat_folders add column if not exists color text;
alter table public.chat_folders drop constraint if exists chat_folders_color_check;
alter table public.chat_folders add constraint chat_folders_color_check
  check (color is null or color in
    ('green', 'yellow', 'orange', 'red', 'purple', 'blue', 'sky', 'lime', 'pink', 'gray'));

drop function if exists public.chat_folders_list();
create function public.chat_folders_list()
returns table (id uuid, title text, sort_order integer, chat_ids uuid[], color text)
language sql stable security definer set search_path = public as $$
  select f.id, f.title, f.sort_order,
         array(select x from unnest(f.chat_ids) x
                where exists (select 1 from public.chat_members cm
                               where cm.chat_id = x and cm.user_id = auth.uid())),
         f.color
    from public.chat_folders f
   where f.user_id = auth.uid()
   order by f.sort_order, f.created_at
$$;
revoke all on function public.chat_folders_list() from public, anon;
grant execute on function public.chat_folders_list() to authenticated;
comment on function public.chat_folders_list() is
  'Свои папки чатов по порядку: название, цвет (ключ палитры или null), чаты.';

-- p_color: null — не менять (старая вкладка, «В папку»), пустая строка — без цвета.
drop function if exists public.chat_folder_save(uuid, text, uuid[], integer);
create or replace function public.chat_folder_save(
  p_id uuid, p_title text, p_chat_ids uuid[], p_sort_order integer default null,
  p_color text default null)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := public.chat_require_portal();
  v_title text := btrim(coalesce(p_title, ''));
  v_color text := nullif(p_color, '');
  v_ids uuid[];
  v_id uuid;
begin
  if char_length(v_title) not between 1 and 40 then
    raise exception 'chat_folder_title_invalid' using errcode = '22023';
  end if;
  if v_color is not null and v_color not in
     ('green', 'yellow', 'orange', 'red', 'purple', 'blue', 'sky', 'lime', 'pink', 'gray') then
    raise exception 'chat_folder_color_invalid' using errcode = '22023';
  end if;
  select coalesce(array_agg(distinct x), '{}') into v_ids
    from unnest(coalesce(p_chat_ids, '{}')) x
   where exists (select 1 from public.chat_members cm where cm.chat_id = x and cm.user_id = v_uid);
  if p_id is null then
    if (select count(*) from public.chat_folders where user_id = v_uid) >= 20 then
      raise exception 'chat_too_many_folders' using errcode = '22023';
    end if;
    insert into public.chat_folders (user_id, title, chat_ids, color, sort_order)
    values (v_uid, v_title, v_ids, v_color,
            coalesce(p_sort_order, (select coalesce(max(sort_order), 0) + 1 from public.chat_folders
                                     where user_id = v_uid)))
    returning id into v_id;
  else
    update public.chat_folders
       set title = v_title, chat_ids = v_ids, sort_order = coalesce(p_sort_order, sort_order),
           color = case when p_color is null then color else v_color end
     where id = p_id and user_id = v_uid
    returning id into v_id;
    if v_id is null then
      raise exception 'chat_forbidden' using errcode = '42501';
    end if;
  end if;
  return v_id;
end;
$$;
revoke all on function public.chat_folder_save(uuid, text, uuid[], integer, text) from public, anon;
grant execute on function public.chat_folder_save(uuid, text, uuid[], integer, text) to authenticated;

create or replace function public.chat_folders_reorder(p_ids uuid[])
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := public.chat_require_portal();
begin
  -- Папки, которых нет в списке (создали в другой вкладке), — после него.
  with ordered as (
    select f.id, row_number() over (
             order by array_position(p_ids, f.id) nulls last, f.sort_order, f.created_at) as n
      from public.chat_folders f
     where f.user_id = v_uid
  )
  update public.chat_folders f set sort_order = o.n
    from ordered o
   where f.id = o.id and f.sort_order is distinct from o.n;
end;
$$;
revoke all on function public.chat_folders_reorder(uuid[]) from public, anon;
grant execute on function public.chat_folders_reorder(uuid[]) to authenticated;
comment on function public.chat_folders_reorder(uuid[]) is
  'Порядок своих папок чатов: id папок сверху вниз.';

-- ---- 2. Кружочки ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.chat_check_attachments(p_chat uuid, p_attachments jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 IMMUTABLE
AS $function$
declare
  a jsonb;
  v_voice boolean;
  v_image boolean;
  v_round boolean;
  out jsonb := '[]'::jsonb;
begin
  if p_attachments is null or jsonb_typeof(p_attachments) <> 'array' then
    return '[]'::jsonb;
  end if;
  if jsonb_array_length(p_attachments) > 20 then
    raise exception 'chat_too_many_files' using errcode = '22023';
  end if;
  for a in select * from jsonb_array_elements(p_attachments) loop
    if jsonb_typeof(a) <> 'object' or coalesce(a->>'path', '') not like p_chat::text || '/%'
       or char_length(a->>'path') > 500 or coalesce(a->>'name', '') = '' then
      raise exception 'chat_file_invalid' using errcode = '22023';
    end if;
    v_voice := coalesce(a->'voice' = 'true'::jsonb, false)
               and coalesce(a->>'mime', '') like 'audio/%';
    v_image := coalesce(a->>'mime', '') like 'image/%';
    v_round := coalesce(a->'round' = 'true'::jsonb, false)
               and coalesce(a->>'mime', '') like 'video/%';
    out := out || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
      'path', a->>'path',
      'name', left(a->>'name', 200),
      'mime', left(coalesce(a->>'mime', 'application/octet-stream'), 100),
      'size', case when jsonb_typeof(a->'size') = 'number' then (a->>'size')::bigint end,
      'width', case
        when jsonb_typeof(a->'width') = 'number' and (a->>'width')::numeric between 1 and 100000
        then round((a->>'width')::numeric)::int
      end,
      'height', case
        when jsonb_typeof(a->'height') = 'number' and (a->>'height')::numeric between 1 and 100000
        then round((a->>'height')::numeric)::int
      end,
      -- Миниатюра — у картинки и у кружочка (первый кадр), только рядом с файлом (папка этого чата).
      'thumb', case
        when (v_image or v_round) and jsonb_typeof(a->'thumb') = 'string'
         and public.storage_thumb_ok(a->>'path', a->>'thumb')
        then a->>'thumb'
      end,
      'voice', case when v_voice then true end,
      'round', case when v_round then true end,
      'duration', case
        when v_voice and jsonb_typeof(a->'duration') = 'number'
         and (a->>'duration')::numeric between 0 and 7200
        then round((a->>'duration')::numeric, 1)
        when v_round and jsonb_typeof(a->'duration') = 'number'
         and (a->>'duration')::numeric between 0 and 90
        then round((a->>'duration')::numeric, 1)
      end,
      'waveform', case when v_voice then public.chat_voice_waveform(a->'waveform') end)));
  end loop;
  return out;
end;
$function$;

CREATE OR REPLACE FUNCTION public.chat_preview_text(p_text text, p_attachments jsonb)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
AS $function$
  select case
    when btrim(coalesce(p_text, '')) <> '' then left(regexp_replace(btrim(p_text), '\s+', ' ', 'g'), 200)
    when jsonb_array_length(coalesce(p_attachments, '[]')) = 0 then ''
    when (p_attachments->0->'voice') = 'true'::jsonb then
      'Голосовое сообщение' || coalesce(
        ' (' || (floor((p_attachments->0->>'duration')::numeric / 60))::int || ':'
             || lpad((floor((p_attachments->0->>'duration')::numeric) % 60)::int::text, 2, '0') || ')',
        '')
    when (p_attachments->0->'round') = 'true'::jsonb then
      'Видеосообщение' || coalesce(
        ' (' || (floor((p_attachments->0->>'duration')::numeric / 60))::int || ':'
             || lpad((floor((p_attachments->0->>'duration')::numeric) % 60)::int::text, 2, '0') || ')',
        '')
    when (p_attachments->0->>'mime') like 'image/%' then 'Фото'
    when (p_attachments->0->>'mime') like 'video/%' then 'Видео'
    else 'Файл: ' || coalesce(p_attachments->0->>'name', '')
  end
$function$;

-- ---- 3. Звонок на телефоне ---------------------------------------------------

alter table public.chat_calls add column if not exists ring_pushed_at timestamptz;

-- Не ответили: уведомление о звонке на тех же устройствах сменяется на
-- «Пропущенный видеозвонок» (та же метка — заменяет, а не добавляется).
create or replace function public.chat_call_missed_push(p_call uuid, p_users uuid[])
returns void
language plpgsql security definer set search_path = public as $$
declare
  c public.chat_calls;
  n record;
begin
  if coalesce(cardinality(p_users), 0) = 0 then
    return;
  end if;
  select * into c from public.chat_calls where id = p_call;
  for n in
    update public.notif_items i
       set title = 'Пропущенный видеозвонок',
           body = public.chat_display_name(c.started_by),
           url = '/chats/' || c.chat_id,
           updated_at = now()
     where i.user_id = any (p_users) and i.group_key = 'call:' || c.id and i.read_at is null
    returning i.id, i.user_id
  loop
    insert into public.portal_push_deliveries (notif_id, subscription_id, user_id)
    select distinct n.id, d.subscription_id, n.user_id
      from public.portal_push_deliveries d
     where d.notif_id = n.id and d.status <> 'pending';
  end loop;
end;
$$;
revoke all on function public.chat_call_missed_push(uuid, uuid[]) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.chat_call_settle(p_call uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  c public.chat_calls;
  v_kind text;
  v_joined integer;
  v_ringing integer;
  v_declined integer;
  v_changed boolean := false;
  v_reason text;
  v_n integer;
  v_missed uuid[];
begin
  select * into c from public.chat_calls where id = p_call for update;
  if not found then
    return true;
  end if;
  if c.ended_at is not null then
    return true;
  end if;
  select kind into v_kind from public.chat_chats where id = c.chat_id;

  -- Комната так и не создана.
  if c.room_link is null then
    if c.created_at < now() - interval '60 seconds' then
      v_reason := 'failed';
    else
      return false;
    end if;
  else
    with m as (
      update public.chat_call_members
         set state = 'missed', updated_at = now()
       where call_id = c.id and state = 'ringing'
         and c.rang_at < now() - interval '45 seconds'
      returning user_id
    )
    select array_agg(user_id) into v_missed from m;
    v_changed := v_missed is not null;
    perform public.chat_call_missed_push(c.id, v_missed);
    update public.chat_call_members
       set state = 'left', left_at = coalesce(seen_at, now()), updated_at = now()
     where call_id = c.id and state = 'joined'
       and coalesce(seen_at, joined_at) < now() - interval '75 seconds';
    get diagnostics v_n = row_count;
    v_changed := v_changed or v_n > 0;

    select count(*) filter (where state = 'joined'),
           count(*) filter (where state = 'ringing'),
           count(*) filter (where state = 'declined')
      into v_joined, v_ringing, v_declined
      from public.chat_call_members where call_id = c.id;

    if v_joined = 0 and v_ringing > 0 then
      -- Все положили трубку (позвонивший — до ответа): звонить больше некуда.
      v_reason := case when c.answered_at is not null then 'finished' else 'cancelled' end;
    elsif v_joined = 0 and v_ringing = 0 then
      v_reason := case when c.answered_at is not null then 'finished'
                       when v_declined > 0 then 'declined' else 'missed' end;
    elsif v_joined <= 1 and v_ringing = 0 and (c.answered_at is null or v_kind = 'direct') then
      v_reason := case when c.answered_at is not null then 'finished'
                       when v_declined > 0 and v_kind = 'direct' then 'declined' else 'missed' end;
    end if;
  end if;

  if v_reason is null then
    if v_changed then
      perform public.chat_call_notify(c.id);
    end if;
    return false;
  end if;

  select array_agg(user_id) into v_missed
    from public.chat_call_members where call_id = c.id and state = 'ringing';
  perform public.chat_call_missed_push(c.id, v_missed);
  update public.chat_call_members
     set state = case when state = 'ringing' then 'missed' else 'left' end,
         left_at = case when state = 'joined' then now() else left_at end,
         updated_at = now()
   where call_id = c.id and state in ('ringing', 'joined');
  update public.chat_calls set ended_at = now(), end_reason = v_reason where id = c.id;
  perform public.chat_call_message(c.id);
  perform public.chat_call_notify(c.id);
  return true;
end;
$function$;

-- Повтор пуша, пока звонят: телефон звучит снова, а не один раз.
create or replace function public.chat_call_ring_again()
returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_n integer;
begin
  with due as (
    update public.chat_calls c set ring_pushed_at = now()
     where c.ended_at is null and c.room_link is not null
       and c.rang_at > now() - interval '40 seconds'
       and coalesce(c.ring_pushed_at, c.rang_at) < now() - interval '9 seconds'
    returning c.id
  )
  insert into public.portal_push_deliveries (notif_id, subscription_id, user_id)
  select distinct n.id, d.subscription_id, n.user_id
    from due
    join public.chat_call_members m on m.call_id = due.id and m.state = 'ringing'
    join public.notif_items n
      on n.user_id = m.user_id and n.group_key = 'call:' || due.id and n.read_at is null
    join public.portal_push_deliveries d on d.notif_id = n.id
   where not exists (select 1 from public.portal_push_deliveries p
                      where p.notif_id = n.id and p.subscription_id = d.subscription_id
                        and p.status = 'pending');
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function public.chat_call_ring_again() from public, anon, authenticated;
grant execute on function public.chat_call_ring_again() to service_role;

-- «Отклонить» в самом уведомлении: у service worker нет входа человека, есть
-- только id доставки из пуша (его знает одно устройство). Зовёт сервер портала.
create or replace function public.chat_call_decline_push(p_delivery uuid)
returns boolean
language plpgsql security definer set search_path = public as $$
declare
  v_user uuid;
  v_call uuid;
begin
  select n.user_id, c.id into v_user, v_call
    from public.portal_push_deliveries d
    join public.notif_items n on n.id = d.notif_id and n.kind = 'chat.call'
    join public.chat_calls c on n.group_key = 'call:' || c.id
   where d.id = p_delivery and c.ended_at is null;
  if v_call is null then
    return false;
  end if;
  update public.chat_call_members set state = 'declined', updated_at = now()
   where call_id = v_call and user_id = v_user and state = 'ringing';
  if not found then
    return false;
  end if;
  if not public.chat_call_settle(v_call) then
    perform public.chat_call_notify(v_call);
  end if;
  return true;
end;
$$;
revoke all on function public.chat_call_decline_push(uuid) from public, anon, authenticated;
grant execute on function public.chat_call_decline_push(uuid) to service_role;

-- ---- «Разработка» → «Что тестировать»: чек-лист «Чаты» ------------------------

insert into public.dev_test_items (plan_id, key, title, details, sort_order)
select p.id, v.key, v.title, v.details, v.sort_order
  from public.dev_test_plans p,
       (values
  ('round', 'Кружочки',
   E'Легко ли понять, как записать кружочек: коротко нажать на микрофон — включится камера, удерживать — запись\n'
   'Хватает ли качества и минуты; удобно ли смотреть кружочки в переписке и пересылать их', 25),
  ('calls', 'Звонки',
   E'Слышно ли входящий звонок: портал открыт на компьютере, телефон с установленным порталом лежит рядом\n'
   'Удобно ли ответить или отклонить прямо из уведомления', 26),
  ('folder_colors', 'Цветные папки',
   E'Помогает ли цвет папок быстрее находить нужное\n'
   'Легко ли поменять порядок папок: нажать, удержать и перетащить', 35)
       ) as v (key, title, details, sort_order)
 where p.key = 'chats'
on conflict (plan_id, key) do update
  set title = excluded.title, details = excluded.details, sort_order = excluded.sort_order;

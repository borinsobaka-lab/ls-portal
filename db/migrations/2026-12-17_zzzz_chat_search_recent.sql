-- Поиск по словам в чатах — от новых сообщений к старым (решение владельца
-- 2026-12-17: «в чатах будут большие объёмы сообщений»).
--
-- Было: chat_search находил индексом все сообщения со словом во всех чатах
-- и только потом выбирал 50 свежих. Частое слово («клуб», «оплата») — сотни
-- тысяч строк: на 3,35 млн сообщений ~1–1,3 с, дальше — линейно с объёмом.
--
-- Стало — два шага с заданным порядком (выбор планировщику не доверяем: с
-- индексом по дате он для редкого слова уходил в проход по всей таблице):
--   1. 50 000 самых новых сообщений (всей базы или одного чата p_chat —
--      индексы по дате) и слово среди них. Нашлось сколько нужно — это и
--      есть самые свежие совпадения: всё, что за окном, старше. Стоимость не
--      растёт с объёмом базы.
--   2. Не нашлось, а за окном есть ещё сообщения — слово редкое в свежей
--      переписке: индекс по словам (search) только в чатах человека,
--      сортировка — выражением, чтобы индекс по дате не подменил его.
-- Ответ тот же: самые свежие совпадения, те же колонки и порядок (при
-- равном времени — по id). Подсветку (ts_headline) считаем только для
-- отданных строк. work_mem 32 МБ — чтобы карта страниц шага 2 не стала
-- «приблизительной» (перепроверка каждой строки страницы).
-- plan_cache_mode = force_custom_plan: план под каждый запрос (слово, чаты
-- — константы), plpgsql не закрепляет общий план после пяти вызовов.

create index if not exists chat_messages_created_idx
  on public.chat_messages (created_at);
create index if not exists chat_messages_chat_created_idx
  on public.chat_messages (chat_id, created_at);

create or replace function public.chat_search(p_query text, p_chat uuid default null::uuid, p_limit integer default 50)
 returns table(message_id uuid, chat_id uuid, seq bigint, author_id uuid, created_at timestamp with time zone, snippet text, has_files boolean)
 language plpgsql
 stable security definer
 set search_path to 'public'
 set plan_cache_mode to 'force_custom_plan'
 set work_mem to '32MB'
as $function$
declare
  v_uid uuid := auth.uid();
  v_q tsquery := public.kb_prefix_tsquery(p_query);
  v_limit integer := greatest(1, least(coalesce(p_limit, 50), 200));
  v_chats uuid[];
  v_ids uuid[];
  v_seen bigint;
begin
  if v_uid is null or not public.is_portal_user(v_uid) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if v_q is null then
    return;
  end if;
  if p_chat is not null then
    -- Не участник — пусто, как раньше (раньше отсекал join с chat_members).
    if public.chat_role(p_chat, v_uid) is null then
      return;
    end if;
    v_chats := array[p_chat];
  else
    select array_agg(cm.chat_id) into v_chats
      from public.chat_members cm where cm.user_id = v_uid;
  end if;
  if v_chats is null then
    return;
  end if;

  -- Шаг 1: самые новые сообщения.
  select array_agg(r.id order by r.created_at desc, r.id) into v_ids
    from (select w.id, w.created_at
            from (select m.id, m.chat_id, m.created_at, m.search, m.deleted_at, m.kind
                    from public.chat_messages m
                   where p_chat is null or m.chat_id = p_chat
                   order by m.created_at desc
                   limit 50000) w
           where w.chat_id = any (v_chats)
             and w.search @@ v_q
             and w.deleted_at is null
             and w.kind = 'text'
           order by w.created_at desc, w.id
           limit v_limit) r;

  -- Шаг 2: редкое слово — по индексу слов во всей переписке своих чатов.
  -- Окно было меньше 50 000 (небольшой чат, молодая база) — шаг 1 видел всю
  -- переписку, искать дальше нечего (счёт — по индексу дат, без таблицы).
  if coalesce(cardinality(v_ids), 0) < v_limit then
    select count(*) into v_seen
      from (select 1 from public.chat_messages m
             where p_chat is null or m.chat_id = p_chat
             order by m.created_at desc
             limit 50000) w;
  end if;
  if coalesce(cardinality(v_ids), 0) < v_limit and v_seen >= 50000 then
    select array_agg(r.id order by r.created_at desc, r.id) into v_ids
      from (select m.id, m.created_at
              from public.chat_messages m
             where m.chat_id = any (v_chats)
               and m.search @@ v_q
               and m.deleted_at is null
               and m.kind = 'text'
             order by m.created_at + interval '0 seconds' desc, m.id
             limit v_limit) r;
  end if;

  if v_ids is null then
    return;
  end if;
  return query
    select m.id, m.chat_id, m.seq, m.author_id, m.created_at,
           case when m.body_text = '' then
             coalesce((select string_agg(a->>'name', ', ') from jsonb_array_elements(m.attachments) a), '')
           else ts_headline('russian'::regconfig, m.body_text, v_q,
             'StartSel=⟦, StopSel=⟧, MaxWords=24, MinWords=8, MaxFragments=1') end,
           jsonb_array_length(m.attachments) > 0
      from unnest(v_ids) with ordinality as u(id, ord)
      join public.chat_messages m on m.id = u.id
     order by u.ord;
end;
$function$;

comment on function public.chat_search(text, uuid, integer) is
  'Поиск по словам в своих чатах (или в одном p_chat): самые свежие совпадения, до 200; сначала среди 50 000 новых сообщений, затем индексом по словам.';

revoke all on function public.chat_search(text, uuid, integer) from public, anon;
grant execute on function public.chat_search(text, uuid, integer) to authenticated;

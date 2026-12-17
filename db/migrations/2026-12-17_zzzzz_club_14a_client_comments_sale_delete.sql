-- Перенесено из портала Base40 (db/migrations/2026-11-10_zz_carryover_import.sql,
-- только исправление client_comments_biu; импорт клиентов купленной студии
-- не переносится — решение владельца 2026-12-17).
--

-- Удаление продажи с комментарием сотрудником
-- падало: on delete set null у client_comments.sale_id — это update строки
-- ленты, а client_comments_biu от имени вошедшего возвращал прежний sale_id
-- (меняется только текст) — нарушение внешнего ключа. Тело — как в
-- 2026-12-17_zzzzz_club_06_client_comments.sql, кроме отвязки от удалённой продажи.

CREATE OR REPLACE FUNCTION public.client_comments_biu()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_sale_client uuid;
begin
  new.body := btrim(new.body);

  if tg_op = 'UPDATE' then
    -- Меняется только текст; остальное — как было (переоформление и смену
    -- клуба карточки пишут триггеры ниже, от владельца базы).
    if v_uid is not null then
      new.id := old.id;
      new.client_id := old.client_id;
      -- Удалили продажу — внешний ключ сам отвязывает комментарий (on delete
      -- set null); вернуть sale_id значило бы сломать удаление продажи.
      new.sale_id := case when new.sale_id is null then null else old.sale_id end;
      new.studio_id := old.studio_id;
      new.kind := old.kind;
      new.author_id := old.author_id;
      new.author_name := old.author_name;
      new.created_at := old.created_at;
      if new.body is distinct from old.body then
        new.edited_at := clock_timestamp();
      else
        new.edited_at := old.edited_at;
      end if;
    end if;
    return new;
  end if;

  -- INSERT
  select c.studio_id into new.studio_id from public.clients c where c.id = new.client_id;
  if new.studio_id is null then
    raise exception 'Клиент не найден' using errcode = 'P0002';
  end if;

  if new.sale_id is not null then
    select s.client_id into v_sale_client from public.sales s where s.id = new.sale_id;
    if v_sale_client is distinct from new.client_id then
      raise exception 'Абонемент не принадлежит этому клиенту' using errcode = '22023';
    end if;
  end if;

  if v_uid is not null then
    -- Из админки: автор — вошедший, время — сейчас, перенос — только миграцией.
    new.author_id := v_uid;
    select nullif(btrim(p.full_name), '') into new.author_name
      from public.profiles p where p.id = v_uid;
    -- clock_timestamp: несколько комментариев одной транзакцией (продажа с
    -- комментарием и заметкой) идут по порядку, а не с одним временем.
    new.created_at := clock_timestamp();
    new.edited_at := null;
    if new.kind = 'imported' then
      new.kind := 'note';
    end if;
  end if;
  return new;
end;
$function$;

notify pgrst, 'reload schema';

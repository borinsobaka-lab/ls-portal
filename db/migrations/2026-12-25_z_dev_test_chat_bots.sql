-- ============================================================================
-- «Разработка» → «Что тестировать»: чат-боты групп и каналов (решение
-- владельца 2026-12-24) — новый пункт в «Чатах». Идемпотентно.
-- ============================================================================

insert into public.dev_test_items (plan_id, key, title, details, sort_order)
select p.id, v.key, v.title, v.details, v.sort_order
  from (values
    ('chats', 'chat_bots', 'Читать и отвечать из Telegram или MAX',
     E'В группе, к которой подключён бот, откройте «Сведения о чате» → «Получать в Telegram» и войдите\n'
     'Понятно ли в мессенджере, кто написал и в каком чате\n'
     'Удобно ли отвечать оттуда: текст, фото, голосовое, ответ на сообщение\n'
     'Видно ли на портале, что ответ пришёл из мессенджера', 16)
  ) as v (plan, key, title, details, sort_order)
  join public.dev_test_plans p on p.key = v.plan
on conflict (plan_id, key) do update
  set title = excluded.title, details = excluded.details, sort_order = excluded.sort_order;

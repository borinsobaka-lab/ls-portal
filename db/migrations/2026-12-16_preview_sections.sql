-- ============================================================================
-- Тестовые разделы и фокус-группы (решение владельца 2026-12-16).
--
-- «Чаты», «Задачи» и «Календарь» ещё в разработке: их тестируют две
-- фокус-группы — собственники клубов и сотрудники управляющей компании.
-- Раньше разделы были открыты любому человеку портала, теперь — по правам
-- нового блока «Тестовые разделы» (сетевые, блок `preview`):
--   preview.chats    — «Чаты»,
--   preview.tasks    — «Задачи»,
--   preview.calendar — «Календарь».
-- Суперадминистратору (portal.admin) они достаются сами, как все сетевые
-- права. Стартовые роли — «Фокус-группа — собственники» и «Фокус-группа —
-- УК» (все три раздела; состав прав роли владелец меняет в «Ролях»).
--
-- Закрывает интерфейс (рейка, страницы, кнопки «Написать», счётчики —
-- lib/nav-sections.ts); таблицы и RPC разделов не менялись.
--
-- Идемпотентно. Выполняет мигратор при старте портала (db/migrate.ts).
-- ============================================================================

insert into public.access_permissions (key, block, label, hint, scope, levels, target, sort_order) values
  ('preview.chats', 'preview', 'Чаты',
   'Раздел в разработке: открыт фокус-группе для тестирования.', 'network', '{on}', null, 600),
  ('preview.tasks', 'preview', 'Задачи',
   'Раздел в разработке: задачи, проекты, «Мой план».', 'network', '{on}', null, 601),
  ('preview.calendar', 'preview', 'Календарь',
   'Раздел в разработке: личный и общие календари, встречи.', 'network', '{on}', null, 602)
on conflict (key) do update
  set block = excluded.block, label = excluded.label, hint = excluded.hint, scope = excluded.scope,
      levels = excluded.levels, target = excluded.target, sort_order = excluded.sort_order;

select public.access_seed_role('focus_owners', 'Фокус-группа — собственники',
  'Собственники клубов, которые тестируют разделы в разработке: чаты, задачи, календарь.',
  '#f59e0b', 120, false,
  array['preview.chats', 'preview.tasks', 'preview.calendar']);
select public.access_seed_role('focus_hq', 'Фокус-группа — УК',
  'Сотрудники управляющей компании, которые тестируют разделы в разработке: чаты, задачи, календарь.',
  '#ea580c', 121, false,
  array['preview.chats', 'preview.tasks', 'preview.calendar']);

-- Суперадминистраторам — новые права сразу, не дожидаясь следующего пересчёта.
do $$
declare
  r record;
begin
  for r in select user_id from public.access_user_rights where 'portal.admin' = any (rights) loop
    perform public.access_compile(r.user_id);
  end loop;
end;
$$;

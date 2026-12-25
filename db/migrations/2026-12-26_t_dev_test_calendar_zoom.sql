-- ============================================================================
-- «Разработка» → «Что тестировать»: выбор звонка LadyFit Meet / Zoom в событии
-- (решение владельца 2026-12-25). Ключи пунктов прежние — отметки сохраняются.
-- Идемпотентно.
-- ============================================================================

update public.dev_test_items i
   set details = i.details || E'\n' || v.line
  from public.dev_test_plans p,
       (values
    ('calendar', 'meeting', 'Звонок бывает двух видов — LadyFit Meet и Zoom: понятно ли, что выбрать, и легко ли подключить свой Zoom')
       ) as v (plan, key, line)
 where p.key = v.plan and i.plan_id = p.id and i.key = v.key
   and position(v.line in i.details) = 0;

-- Рубли вместо лари (перенос клуба из Base40, 2026-12-17): стартовые тексты
-- триггерных уведомлений о рассрочке («платёж {amount} ₾») пришли из
-- Base40 в лари. Меняется только знак валюты, остальной текст — как был
-- (в том числе правленный в админке); переводы en/ka — так же.

update public.push_triggers
   set title = replace(title, '₾', '₽'),
       message = replace(message, '₾', '₽'),
       translations = replace(translations::text, '₾', '₽')::jsonb
 where title like '%₾%'
    or message like '%₾%'
    or translations::text like '%₾%';

-- ============================================================================
-- «Разработка» → «Что тестировать» (решение владельца 2026-12-16).
--
-- Чек-листы для фокус-группы: чек-лист (раздел портала) → крупные пункты с
-- описанием, что проверить. Каждый человек отмечает свои пункты сам; когда
-- отмечены все — «Закончить тестирование». У чек-листа видно, кто ещё
-- тестирует (фокус-группа и все, кто начал) и кто протестировал.
--
--   dev_test_plans     — чек-листы (`key` — для миграций, порядок, архив);
--   dev_test_items     — пункты: название и описание строками (`details`);
--   dev_test_checks    — отметка человека на пункте;
--   dev_test_finishes  — человек закончил тестирование чек-листа.
-- Таблицы закрыты браузеру. RPC (portal.admin или preview.dev — dev_can_view):
--   dev_tests()                         — чек-листы с моими отметками и людьми;
--   dev_test_check(item, checked)       — отметить / снять (не после «закончил»);
--   dev_test_finish(plan, finished)     — закончить (все пункты отмечены) /
--                                         вернуться к тестированию.
-- Чек-листы заводят миграции (ниже — «Чаты»). Идемпотентно.
-- ============================================================================

create table if not exists public.dev_test_plans (
  id uuid primary key default gen_random_uuid(),
  key text not null unique,
  title text not null,
  description text,
  sort_order integer not null default 0,
  archived boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.dev_test_items (
  id uuid primary key default gen_random_uuid(),
  plan_id uuid not null references public.dev_test_plans (id) on delete cascade,
  key text not null,
  title text not null,
  details text,
  sort_order integer not null default 0,
  unique (plan_id, key)
);

create table if not exists public.dev_test_checks (
  item_id uuid not null references public.dev_test_items (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  checked_at timestamptz not null default now(),
  primary key (item_id, user_id)
);

create index if not exists dev_test_checks_user_idx on public.dev_test_checks (user_id);

create table if not exists public.dev_test_finishes (
  plan_id uuid not null references public.dev_test_plans (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  finished_at timestamptz not null default now(),
  primary key (plan_id, user_id)
);

alter table public.dev_test_plans enable row level security;
alter table public.dev_test_items enable row level security;
alter table public.dev_test_checks enable row level security;
alter table public.dev_test_finishes enable row level security;
revoke all on public.dev_test_plans, public.dev_test_items, public.dev_test_checks,
  public.dev_test_finishes from anon, authenticated;

-- Чек-листы ---------------------------------------------------------------------

create or replace function public.dev_tests()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if not public.dev_can_view(v_uid) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', p.id,
             'title', p.title,
             'description', p.description,
             'finished_at', (select f.finished_at from public.dev_test_finishes f
                              where f.plan_id = p.id and f.user_id = v_uid),
             'items', coalesce((
               select jsonb_agg(jsonb_build_object(
                        'id', i.id, 'title', i.title, 'details', i.details,
                        'checked', exists (select 1 from public.dev_test_checks c
                                            where c.item_id = i.id and c.user_id = v_uid))
                      order by i.sort_order, i.title)
                 from public.dev_test_items i where i.plan_id = p.id), '[]'::jsonb),
             -- Фокус-группа и все, кто отмечал или закончил.
             'people', coalesce((
               select jsonb_agg(jsonb_build_object(
                        'user_id', u.user_id,
                        'checked', (select count(*)::int from public.dev_test_checks c
                                      join public.dev_test_items i on i.id = c.item_id
                                     where i.plan_id = p.id and c.user_id = u.user_id),
                        'finished_at', (select f.finished_at from public.dev_test_finishes f
                                         where f.plan_id = p.id and f.user_id = u.user_id))
                      order by u.user_id)
                 from (
                   select r.user_id from public.access_user_rights r
                    where r.portal and 'preview.dev' = any (r.rights)
                      and not ('portal.admin' = any (r.rights))
                   union
                   select c.user_id from public.dev_test_checks c
                     join public.dev_test_items i on i.id = c.item_id
                    where i.plan_id = p.id
                   union
                   select f.user_id from public.dev_test_finishes f where f.plan_id = p.id
                 ) u
                where public.is_portal_user(u.user_id)), '[]'::jsonb))
           order by p.sort_order, p.created_at)
      from public.dev_test_plans p
     where not p.archived), '[]'::jsonb);
end;
$$;

revoke all on function public.dev_tests() from public, anon;
grant execute on function public.dev_tests() to authenticated;

create or replace function public.dev_test_check(p_item uuid, p_checked boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_plan uuid;
begin
  if not public.dev_can_view(v_uid) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select i.plan_id into v_plan
    from public.dev_test_items i
    join public.dev_test_plans p on p.id = i.plan_id and not p.archived
   where i.id = p_item;
  if v_plan is null then
    raise exception 'dev_test_not_found' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.dev_test_finishes where plan_id = v_plan and user_id = v_uid) then
    raise exception 'dev_test_finished' using errcode = '22023';
  end if;
  if coalesce(p_checked, false) then
    insert into public.dev_test_checks (item_id, user_id) values (p_item, v_uid)
    on conflict do nothing;
  else
    delete from public.dev_test_checks where item_id = p_item and user_id = v_uid;
  end if;
end;
$$;

revoke all on function public.dev_test_check(uuid, boolean) from public, anon;
grant execute on function public.dev_test_check(uuid, boolean) to authenticated;

create or replace function public.dev_test_finish(p_plan uuid, p_finished boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if not public.dev_can_view(v_uid) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if not exists (select 1 from public.dev_test_plans where id = p_plan and not archived) then
    raise exception 'dev_test_not_found' using errcode = 'P0002';
  end if;
  if not coalesce(p_finished, false) then
    delete from public.dev_test_finishes where plan_id = p_plan and user_id = v_uid;
    return;
  end if;
  if exists (select 1 from public.dev_test_items i
              where i.plan_id = p_plan
                and not exists (select 1 from public.dev_test_checks c
                                 where c.item_id = i.id and c.user_id = v_uid)) then
    raise exception 'dev_test_incomplete' using errcode = '22023';
  end if;
  insert into public.dev_test_finishes (plan_id, user_id) values (p_plan, v_uid)
  on conflict do nothing;
end;
$$;

revoke all on function public.dev_test_finish(uuid, boolean) from public, anon;
grant execute on function public.dev_test_finish(uuid, boolean) to authenticated;

-- Первый чек-лист: «Чаты» ----------------------------------------------------

insert into public.dev_test_plans (key, title, description, sort_order) values
  ('chats', 'Чаты',
   'Проверьте раздел «Чаты» вместе с коллегами из фокус-группы: многое (упоминания, звонки, уведомления) проверяется только вдвоём. Отмечайте пункт, когда проверили всё из его описания.',
   10)
on conflict (key) do update
  set title = excluded.title, description = excluded.description, sort_order = excluded.sort_order;

insert into public.dev_test_items (plan_id, key, title, details, sort_order)
select p.id, v.key, v.title, v.details, v.sort_order
  from public.dev_test_plans p,
       (values
  ('create', 'Создать чаты всех типов',
   E'Личный чат: «Новый» → выберите коллегу; и из карточки сотрудника кнопкой «Написать»\n'
   'Группа: «Новый» → «Группа» — название и участники\n'
   '«Избранное» — заметки себе: текст, файл, пересланное сообщение\n'
   'Чат подразделения (если вы руководитель): состав подтягивается из оргструктуры\n'
   'Канал (если есть право): пишут только админы, у поста — «Прочитал(а)»\n'
   'Темы в группе: включить в сведениях группы, создать тему, написать в неё', 10),
  ('messages', 'Отправить сообщения всех типов',
   E'Обычное сообщение и с форматированием: жирный, курсив, список, ссылка\n'
   'Упомянуть коллегу в группе через «@» (и «@все», если вы админ группы)\n'
   'Ответить на сообщение, переслать в другой чат, поставить реакцию\n'
   'Изменить и удалить своё сообщение\n'
   'Фото и файл: кнопкой-скрепкой, вставкой Ctrl+V, перетаскиванием; большой файл (видео)\n'
   'Голосовое: держать микрофон, отпустить — отправить, влево — отмена\n'
   'Эмодзи из окна эмодзи; сообщение из одного эмодзи\n'
   'Опрос: создать, проголосовать, закрыть\n'
   '«Отправить позже» — отложенное сообщение пришло в своё время\n'
   'Закрепить сообщение в чате', 20),
  ('notifications', 'Получить уведомления',
   E'Пуш на телефон и компьютер, когда портал закрыт (включите их: подсказка на экране или «Уведомления» → «Настройки»)\n'
   'Всплывающее уведомление, когда портал открыт в другом разделе\n'
   'Красная цифра на «Чатах» в меню и на значке приложения\n'
   'Упоминание и ответ вам — в разделе «Уведомления»\n'
   'Чат «без звука» и «только упоминания» — лишнего не приходит\n'
   'Нажатие на пуш открывает нужный чат и сообщение', 30),
  ('folders', 'Разложить чаты по папкам',
   E'Папки «Личные», «Группы», «Каналы» показывают свои чаты\n'
   'Создать свою папку, добавить в неё чат (меню строки чата), переименовать, удалить папку\n'
   'Закрепить чат в списке и открепить\n'
   '«Прочитать всё» в папке\n'
   'Поиск: по названию чата, по имени человека, по словам из сообщений', 40),
  ('calls', 'Позвонить по видео',
   E'Начать видеозвонок в личном чате; собеседник принимает и отклоняет\n'
   'Звонок в группе: присоединиться по плашке «Идёт видеозвонок»\n'
   'Переход по разделам портала звонок не прерывает; «Закрыть звонок»', 50),
  ('delete', 'Удалить и выйти',
   E'Удалить переписку в личном чате («Информация» → «Удалить переписку») — пропала у обоих\n'
   'Выйти из группы; убрать участника из своей группы\n'
   'Удалить свою группу целиком\n'
   'Удалить свою папку — чаты из неё остаются', 60),
  ('phone', 'Проверить на телефоне',
   E'Открыть чаты на телефоне; установить портал на экран «Домой»\n'
   'При отправке клавиатура не прячется, поле ввода видно\n'
   'Долгое нажатие на сообщение — меню действий\n'
   'Пуш на телефоне приходит и открывает нужный чат', 70)
       ) as v (key, title, details, sort_order)
 where p.key = 'chats'
on conflict (plan_id, key) do update
  set title = excluded.title, details = excluded.details, sort_order = excluded.sort_order;

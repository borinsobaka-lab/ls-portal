-- Картинки из Platrum в базе знаний (решение владельца 2026-12-07).
--
-- При переносе статей из Platrum картинки остались текстом-ссылкой
-- `![](https://….platrum.ru/file/get?id=<id> =ШxВ)`: редактор её не
-- понимает, а файлы лежат в Platrum и пропадут вместе с ним. Перенос —
-- разовым инструментом администратора баз знаний в «Управление» →
-- «Знания» (components/kb/platrum-images-card.tsx): браузер грузит файлы в
-- kb-media и сам переписывает документы (правка — прежними политиками
-- редактора). Эта функция только находит документы со ссылками на Platrum:
-- опубликованный текст статей, черновики и шаблоны. Только чтение, только
-- администратору баз знаний; RLS действует (security invoker).

create or replace function public.kb_platrum_docs()
returns table (kind text, id uuid, base_id uuid, title text, content jsonb)
language plpgsql
stable
security invoker
set search_path = public
as $$
begin
  if not public.kb_is_admin(auth.uid()) then
    raise exception 'kb_forbidden';
  end if;
  return query
    select 'node'::text, n.id, n.base_id, n.title, n.content
      from public.kb_nodes n
     where n.content::text like '%platrum.ru%'
    union all
    select 'draft'::text, d.node_id, d.base_id, n.title, d.content
      from public.kb_drafts d
      join public.kb_nodes n on n.id = d.node_id
     where d.content::text like '%platrum.ru%'
    union all
    select 'template'::text, t.id, null::uuid, t.title, t.content
      from public.kb_templates t
     where t.content::text like '%platrum.ru%';
end;
$$;

revoke all on function public.kb_platrum_docs() from public, anon;
grant execute on function public.kb_platrum_docs() to authenticated, service_role;

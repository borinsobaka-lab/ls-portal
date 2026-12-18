-- «Уведомления»: фильтр по видам (решение владельца 2026-12-18).
-- notif_list получает p_kinds: раздел (первая часть вида — 'task', 'cal',
-- 'chat', 'company', 'inbox') или вид целиком ('task.overdue'); null —
-- все. Прежняя функция с тремя аргументами удаляется: вызов без p_kinds
-- попадает в новую (у p_kinds значение по умолчанию).
-- Актуальное определение notif_list — здесь.

drop function if exists public.notif_list(timestamptz, integer, boolean);

create or replace function public.notif_list(
  p_before timestamptz default null,
  p_limit integer default 50,
  p_unread_only boolean default false,
  p_kinds text[] default null
)
returns table (
  id uuid, kind text, title text, body text, url text, actor_id uuid,
  actor_name text, actor_avatar text, count integer,
  created_at timestamptz, updated_at timestamptz, read_at timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  select n.id, n.kind, n.title, n.body, n.url, n.actor_id,
         nullif(btrim(p.full_name), ''), p.avatar_url,
         n.count, n.created_at, n.updated_at, n.read_at
    from public.notif_items n
    left join public.profiles p on p.id = n.actor_id
   where n.user_id = auth.uid()
     and n.feed
     and (p_before is null or n.updated_at < p_before)
     and (not p_unread_only or n.read_at is null)
     and (coalesce(cardinality(p_kinds), 0) = 0
          or n.kind = any (p_kinds)
          or split_part(n.kind, '.', 1) = any (p_kinds))
   order by n.updated_at desc
   limit greatest(1, least(coalesce(p_limit, 50), 200))
$$;

revoke all on function public.notif_list(timestamptz, integer, boolean, text[]) from public, anon;
grant execute on function public.notif_list(timestamptz, integer, boolean, text[]) to authenticated;

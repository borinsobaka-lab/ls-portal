-- Телефон клиента в России (перенос клуба из Base40, 2026-12-17).
--
-- В Base40 номер без кода страны считался грузинским мобильным (5XX XX XX XX
-- → 995…). В России номер пишут с «8» или без кода (8 916 123-45-67,
-- 916 123-45-67): для сравнения номеров (`client_phone_key` — запрет
-- одинаковых контактов у двух клиентов, поиск карточки по телефону) это тот
-- же номер, что +7 916 123-45-67. Грузинское правило оставлено: номера
-- старых карточек сравниваются как раньше.
--
-- Вход в приложение по телефону (`phone_login_lookup`, `phone_login_same`)
-- сравнивает номера тем же ключом — раньше там было своё правило «995».

create or replace function public.client_phone_key(p text)
returns text
language sql
immutable
set search_path = public
as $$
  select case
           when d is null or length(d) < 6 then null
           -- 8 916 123-45-67 — российский номер через «8».
           when length(d) = 11 and d like '8%' then '7' || substr(d, 2)
           -- 916 123-45-67 — российский номер без кода страны.
           when length(d) = 10 and d like '9%' then '7' || d
           -- 555 12 34 56 — грузинский мобильный без кода (карточки Base40).
           when length(d) = 9 and d like '5%' then '995' || d
           else d
         end
    from (select nullif(regexp_replace(coalesce(p, ''), '\D', '', 'g'), '') as d) x
$$;

-- Индексы по ключу считаны прежней функцией — пересобрать.
reindex index public.clients_phone_key_idx;
reindex index public.clients_phone2_key_idx;

create or replace function public.phone_login_same(p_card text, p_account text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select length(public.phone_login_digits(p_account)) >= 8
     and public.client_phone_key(p_card) = public.client_phone_key(p_account)
$$;

create or replace function public.phone_login_lookup(p_phone text, p_format text)
returns table(client_id uuid, studio_id uuid, user_id uuid, email text,
              account_email text, account_phone text)
language sql
stable
security definer
set search_path = public
as $$
  with d as (select public.phone_login_digits(p_phone) as v,
                    public.client_phone_key(p_phone) as k)
  select c.id, c.studio_id, c.user_id,
         nullif(lower(trim(c.email)), ''),
         u.email, u.phone
    from public.clients c
    join public.studios s on s.id = c.studio_id and s.format = p_format
    left join auth.users u on u.id = c.user_id
   cross join d
   where length(d.v) >= 8
     and (public.client_phone_key(c.phone) = d.k
          or public.client_phone_key(c.phone2) = d.k)
   order by c.created_at
$$;

revoke all on function public.phone_login_lookup(text, text) from public, anon, authenticated;
grant execute on function public.phone_login_lookup(text, text) to service_role;

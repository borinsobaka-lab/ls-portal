-- Перенесено из портала Base40 (db/migrations/2026-12-10_client_languages.sql) — функции клуба и
-- приложения для LadyFitPro (решение владельца 2026-12-17). Текст — как в Base40.

-- ============================================================================
-- Язык клиентов для выгрузок «Экспорта» (решение владельца 2026-12-10:
-- рассылки и прозвон под акцию — на языке клиента).
--
-- Язык знает только клиентское приложение: app_devices.locale (язык,
-- выбранный в приложении, на последнем устройстве приложения формата клуба
-- карточки), app_devices.device_language (язык телефона) и
-- raw_user_meta_data->>'locale' учётной записи (язык экрана входа при
-- создании). app_devices и auth.users сотрудникам закрыты, поэтому — RPC.
-- Какой язык показать, решает админка (lib/export-contacts.ts,
-- clientLanguage): у приложения английский по умолчанию, поэтому «en» в
-- приложении ещё не выбор клиента — тогда смотрим язык телефона.
--
-- client_languages(p_studio_ids) — клиенты с учётной записью приложения,
-- заведённые в этих клубах (clients.studio_id), только клубы сети
-- вызывающего (auth_network_studio_ids). Ответ — jsonb
-- {client_id: {app, device, signup}}: одним значением, без предела строк
-- PostgREST. Клиентов без приложения в ответе нет — язык неизвестен.
-- Идемпотентно. Выполняет мигратор при старте админки (db/migrate.ts).
-- ============================================================================

create or replace function public.client_languages(p_studio_ids uuid[])
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_allowed uuid[];
begin
  if auth.uid() is null then
    raise exception 'Нет доступа' using errcode = '42501';
  end if;
  v_allowed := public.auth_network_studio_ids();
  return coalesce((
    select jsonb_object_agg(
             c.id,
             jsonb_build_object(
               'app', d.locale,
               'device', d.device_language,
               'signup', u.raw_user_meta_data ->> 'locale'))
      from public.clients c
      join public.studios s on s.id = c.studio_id
      join auth.users u on u.id = c.user_id
      left join lateral (
        select ad.locale, ad.device_language
          from public.app_devices ad
         where ad.user_id = c.user_id and ad.app_format = s.format
         order by ad.last_seen_at desc
         limit 1) d on true
     where c.studio_id = any (p_studio_ids)
       and c.studio_id = any (v_allowed)
  ), '{}'::jsonb);
end;
$$;

revoke all on function public.client_languages(uuid[]) from public;
grant execute on function public.client_languages(uuid[]) to authenticated, service_role;

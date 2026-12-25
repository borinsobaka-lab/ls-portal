/**
 * Фоновые дела открытой вкладки портала (монтируется один раз в каркасе,
 * routes/_authenticated/route.tsx):
 *
 * - пульс «в сети» (portal_ping): раз в минуту и при возврате во вкладку.
 *   «Активна» — вкладка видна и в фокусе: тогда не уходят письма. Пуши идут
 *   всегда (решение владельца 2026-12-16), открытая вкладка подаёт их сама —
 *   use-notif-toasts.tsx. Ушёл с вкладки — сразу portal_leave;
 * - уведомления открытого портала (useNotifToasts): карточка со звуком,
 *   пуш от service worker'а (`portal-push`), системное без подписки;
 * - системные уведомления (пуши) страницы, на которую человек пришёл сам,
 *   убираются с экрана: чат открыт — его пуш больше не висит;
 * - подписка этого браузера на пуши в базе — если разрешение уже дано
 *   (syncPushDevice раз в сутки);
 * - нажатие на пуш при открытом портале: service worker присылает
 *   `portal-open` — переходим без перезагрузки;
 * - `?notif=<id>` в адресе (пуш открыл новое окно) — уведомление прочитано,
 *   параметр убираем;
 * - значок с числом на иконке установленного приложения и число новых в
 *   названии вкладки — «(3) Чаты · LadyFitPro» (решение владельца
 *   2026-12-17): новые сообщения чатов со звуком + непрочитанные
 *   уведомления;
 * - часовой пояс по устройству — в настройки человека (решение владельца
 *   2026-12-23);
 * - звук уведомлений: разрешение по первому нажатию на странице, одна
 *   звучащая вкладка (lib/notifications/sound.ts);
 * - «в сети» коллег (company_presence раз в минуту → в справочник людей);
 * - живое обновление чатов (Realtime, lib/chats/realtime.ts).
 */
import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter, useRouterState } from "@tanstack/react-router";

import { supabase } from "@/integrations/supabase/client";
import { useStaffProfile } from "@/hooks/use-staff-profile";
import {
  useMarkNotifRead,
  useNotifUnread,
  usePortalSettings,
  useSavePortalSettings,
} from "@/lib/notifications/data";
import { deviceTimezone } from "@/lib/notifications/settings-logic";
import { useChatUnread } from "@/lib/chats/data";
import { installSoundUnlock, titleWithCount } from "@/lib/notifications/sound";
import { useChatRealtime } from "@/lib/chats/realtime";
import { pathOf } from "@/lib/notifications/present";
import { openTaskLink } from "@/lib/tasks/task-window";
import { useNotifToasts } from "./use-notif-toasts";
import { useShellCountsTicker } from "@/lib/shell/counts";
import { companyPeopleQuery, companyPresenceQuery, mergePresence } from "@/lib/company";
import { readPushPermission, setAppBadge, syncPushDevice } from "@/lib/notifications/push-client";
import { watchInstall } from "@/lib/notifications/install";

// Для «Установить приложение»: событие браузера приходит рано и один раз.
watchInstall();

const PING_MS = 60_000;

function isActive() {
  return document.visibilityState === "visible" && document.hasFocus();
}

export function PortalBackground() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { data: profile } = useStaffProfile();
  const userId = profile?.id ?? null;
  const unread = useNotifUnread();
  const markRead = useMarkNotifRead();
  const search = useRouterState({ select: (s) => s.location.searchStr });

  // Звук уведомлений: браузер даёт его после нажатия на странице.
  useEffect(() => installSoundUnlock(), []);

  // Живое обновление чатов (личная тема Realtime).
  useChatRealtime(userId);

  // Всплывающие уведомления, пока портал открыт перед глазами.
  useNotifToasts();

  // Счётчики рейки: страховочный опрос и обновление при возврате во вкладку
  // (сами счётчики приходят одним запросом — lib/shell/counts.ts).
  useShellCountsTicker(!!userId);

  // Человек сам пришёл на страницу — её системные уведомления больше не нужны.
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const close = () => {
      if (!isActive()) return;
      void navigator.serviceWorker
        .getRegistration()
        .then((registration) => registration?.getNotifications())
        .then((list) => {
          const here = pathOf(window.location.pathname);
          for (const n of list ?? []) {
            const u = (n.data as { u?: unknown } | null)?.u;
            const target = typeof u === "string" ? pathOf(u) : null;
            if (target === here || here === "/notifications") n.close();
          }
        })
        .catch(() => {});
    };
    close();
    window.addEventListener("focus", close);
    return () => window.removeEventListener("focus", close);
  }, [pathname]);

  // «В сети».
  useEffect(() => {
    if (!userId) return;
    let last = 0;
    let lastActive = false;
    let confirm: number | null = null;
    const send = (active: boolean, left: boolean) =>
      void (
        left ? supabase.rpc("portal_leave") : supabase.rpc("portal_ping", { p_active: active })
      ).then(
        () => {},
        () => {},
      );
    const ping = (force = false) => {
      const active = isActive();
      const changed = active !== lastActive;
      // Не чаще раза в 10 секунд, если состояние не поменялось.
      if (!force && !changed && Date.now() - last < 10_000) return;
      last = Date.now();
      // Ушёл с вкладки — «не смотрит» сразу, а не через минуту: пуши идут.
      send(active, changed && !active);
      if (confirm) window.clearTimeout(confirm);
      confirm = null;
      // Пришёл из другой вкладки портала: её «ушёл» мог прийти в базу позже
      // нашего «смотрю» — подтверждаем через пару секунд.
      if (changed && active) {
        confirm = window.setTimeout(() => {
          if (isActive()) send(true, false);
        }, 3_000);
      }
      lastActive = active;
    };
    ping(true);
    const timer = window.setInterval(() => ping(true), PING_MS);
    const onChange = () => ping();
    document.addEventListener("visibilitychange", onChange);
    window.addEventListener("focus", onChange);
    window.addEventListener("blur", onChange);
    return () => {
      if (confirm) window.clearTimeout(confirm);
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onChange);
      window.removeEventListener("focus", onChange);
      window.removeEventListener("blur", onChange);
    };
  }, [userId]);

  // «В сети» коллег: лёгкий запрос раз в минуту вписывается в справочник
  // (сам справочник при этом не перезапрашивается и не «молодеет»).
  // Пока справочник никем не загружен (база знаний, «Академия»), вписывать
  // некуда — и опроса нет: подписка на кэш справочника без своего запроса.
  const { data: people } = useQuery({ ...companyPeopleQuery, enabled: false });
  const { data: presence } = useQuery({
    ...companyPresenceQuery,
    enabled: !!userId && !!people,
  });
  useEffect(() => {
    if (!presence) return;
    const state = queryClient.getQueryState(companyPeopleQuery.queryKey);
    if (!state?.data) return;
    queryClient.setQueryData(
      companyPeopleQuery.queryKey,
      (old) => (old ? mergePresence(old, presence) : old),
      { updatedAt: state.dataUpdatedAt },
    );
  }, [presence, queryClient]);

  // Часовой пояс «автоматически»: устройство в другом поясе — записываем его в
  // базу (по нему сервер считает напоминания, «просрочено», тихие часы).
  const { data: settings } = usePortalSettings();
  const saveSettings = useSavePortalSettings();
  const savedTz = settings?.timezone_auto ? settings.timezone : null;
  useEffect(() => {
    if (!userId || !savedTz) return;
    let sent: string | null = null;
    const sync = () => {
      const device = deviceTimezone();
      if (!device || device === savedTz || device === sent || !isActive()) return;
      sent = device;
      // Пояс, которого база не знает, не сохранится — останется прежний.
      void saveSettings({ timezone: device, timezone_auto: true }).catch(() => {});
    };
    sync();
    window.addEventListener("focus", sync);
    return () => window.removeEventListener("focus", sync);
  }, [userId, savedTz, saveSettings]);

  // Подписка этого браузера — у вошедшего, если пуши уже разрешены.
  useEffect(() => {
    if (!userId || readPushPermission() !== "granted") return;
    void syncPushDevice(userId).catch(() => {});
  }, [userId]);

  // Нажатие на пуш при открытом портале.
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; url?: string } | null;
      if (data?.type !== "portal-open" || typeof data.url !== "string") return;
      if (!data.url.startsWith("/") || data.url.startsWith("//")) return;
      // Задача — окном поверх страницы, как в «Задачах».
      if (!openTaskLink(data.url)) router.history.push(data.url);
      // «Перешёл» — иначе service worker перезагрузит окно на эту ссылку.
      event.ports[0]?.postMessage("ok");
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onMessage);
  }, [router]);

  // ?notif=<id> — прочитано, параметр убираем.
  useEffect(() => {
    const params = new URLSearchParams(search);
    const id = params.get("notif");
    if (!id) return;
    params.delete("notif");
    void markRead([id]).catch(() => {});
    const rest = params.toString();
    router.history.replace(
      `${window.location.pathname}${rest ? `?${rest}` : ""}${window.location.hash}`,
    );
  }, [search, markRead, router]);

  // Значок на иконке приложения.
  useEffect(() => {
    setAppBadge(unread);
  }, [unread]);

  // Число новых в названии вкладки. Заголовок ставит роутер на каждом
  // переходе — следим за ним и дописываем число заново.
  const chatUnread = useChatUnread(!!userId);
  const titleCount = (chatUnread.messages ?? chatUnread.chats) + unread;
  useEffect(() => {
    const apply = () => {
      const next = titleWithCount(document.title, titleCount);
      if (document.title !== next) document.title = next;
    };
    apply();
    const observer = new MutationObserver(apply);
    observer.observe(document.head, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      document.title = titleWithCount(document.title, 0);
    };
  }, [titleCount]);

  return null;
}

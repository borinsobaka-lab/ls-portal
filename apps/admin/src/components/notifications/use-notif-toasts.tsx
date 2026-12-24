/**
 * Уведомления в открытом портале (решения владельца 2026-12-14, 2026-12-16,
 * 2026-12-17: «уведомления приходят всегда, звук должен быть всегда — и в
 * этой вкладке, и в другой, и в другом разделе»).
 *
 * Два источника одного уведомления:
 * - событие Realtime `notif` (lib/notifications/live.ts) — сразу;
 * - пуш: service worker спрашивает открытые вкладки портала (`portal-push`
 *   из public/sw.js), прежде чем показать системное уведомление.
 *
 * Звук — `chimeFor` (lib/notifications/sound.ts): по каждому уведомлению,
 * в любой вкладке и разделе, одна вкладка портала, один раз на уведомление.
 * Прозвучал — системное уведомление показывается без своего звука, не
 * прозвучал (браузер не дал: на странице не было нажатия) — со звуком
 * системы.
 *
 * Вид — `notifDelivery` (lib/notifications/present.ts): смотрит на портал —
 * карточка в углу; не смотрит — пуш, а если этот браузер на пуши не
 * подписан — системное уведомление страницы, без разрешения — карточка до
 * нажатия. Число новых — в названии вкладки (portal-background.tsx).
 */
import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { toast } from "sonner";

import { audioReady } from "@/lib/chats/calls";
import { useMarkNotifRead } from "@/lib/notifications/data";
import { onNotifEvent } from "@/lib/notifications/live";
import { openTaskLink } from "@/lib/tasks/task-window";
import {
  notifBodyWithActor,
  notifDelivery,
  pathOf,
  type NotifLiveEvent,
} from "@/lib/notifications/present";
import { hasPushSubscription, readPushPermission } from "@/lib/notifications/push-client";
import { chimeFor, soundKey } from "@/lib/notifications/sound";
import { NotifToast } from "./notif-toast-card";

/** Карточка, пока человек смотрит на портал. */
const SHOW_MS = 15_000;

type PushMessage = {
  type: "portal-push";
  push?: {
    t?: string;
    b?: string;
    u?: string | null;
    g?: string;
    n?: string;
    i?: string;
    k?: string;
    d?: string;
  };
};

/** Ответ вкладки service worker'у. */
type PushAnswer = "shown" | "skip" | "sounded" | "none";

/** Пуш из service worker → событие, как из Realtime (текст уже с «кто»). */
function eventFromPush(push: NonNullable<PushMessage["push"]>): NotifLiveEvent {
  return {
    kind: push.k ?? "",
    title: push.t || "Портал",
    body: push.b ?? null,
    actor_name: null,
    url: push.u ?? null,
    id: push.n ?? null,
    feed: true,
    actor_id: null,
    actor_avatar: null,
    toast: true,
  };
}

const keyOfSound = (event: NotifLiveEvent) => soundKey(event.id, pathOf(event.url), event.kind);

export function useNotifToasts() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const markRead = useMarkNotifRead();

  useEffect(() => {
    let pushHere = false;
    const refreshPushHere = () =>
      void hasPushSubscription().then((v) => {
        pushHere = v;
      });
    refreshPushHere();

    const looking = () => document.visibilityState === "visible" && document.hasFocus();
    const toastIdOf = (event: NotifLiveEvent) =>
      `notif:${pathOf(event.url) ?? event.id ?? event.kind}`;

    const showToast = (event: NotifLiveEvent, persistent: boolean) => {
      const toastId = toastIdOf(event);
      const open = () => {
        toast.dismiss(toastId);
        if (event.id && event.feed) void markRead([event.id]).catch(() => {});
        if (openTaskLink(event.url)) return;
        if (event.url && pathOf(event.url)) router.history.push(event.url);
      };
      toast.custom(
        () => <NotifToast event={event} onOpen={open} onClose={() => toast.dismiss(toastId)} />,
        {
          id: toastId,
          duration: persistent ? Infinity : SHOW_MS,
          // Фон, рамка и тень — у самой карточки: у обёртки sonner они
          // прямоугольнее и торчали из-под скругления по углам.
          classNames: { toast: "bg-transparent! border-0! shadow-none!" },
        },
      );
    };

    // Системное уведомление этого браузера (пуши здесь не подписаны).
    const showSystem = (event: NotifLiveEvent, silent: boolean) => {
      const url = event.url && pathOf(event.url) ? event.url : "/notifications";
      const options: NotificationOptions & { renotify?: boolean } = {
        body: notifBodyWithActor(event),
        tag: toastIdOf(event),
        renotify: !silent,
        silent,
        lang: "ru",
        icon: "/icon-192.png",
        badge: "/badge-96.png?v=1",
        data: { u: url, n: event.feed ? (event.id ?? null) : null },
      };
      void navigator.serviceWorker
        ?.getRegistration()
        .then((registration) => {
          if (!registration) throw new Error("no sw");
          return registration.showNotification(event.title, options);
        })
        .catch(() => showToast(event, true));
    };

    const offEvent = onNotifEvent((event) => {
      // Лента — сразу; счётчик рейки обновляет приём события
      // (lib/chats/realtime.ts, общий запрос счётчиков каркаса).
      if (event.feed) void queryClient.invalidateQueries({ queryKey: ["notif_items", "feed"] });
      if (!event.toast || event.kind === "chat.call") return;
      // Звук — всегда (одна вкладка, один раз; открытый чат — тоже).
      const sounded = chimeFor(keyOfSound(event));
      const mode = notifDelivery(event, {
        visible: document.visibilityState === "visible",
        focused: document.hasFocus(),
        pushHere,
        canNotify: readPushPermission() === "granted",
        pathname: window.location.pathname,
      });
      if (mode === "toast") showToast(event, !looking());
      else if (mode === "system") void sounded.then((ok) => showSystem(event, ok));
    });

    // Пуш: service worker спрашивает, показать ли системное и со звуком ли.
    const onMessage = (message: MessageEvent) => {
      const data = message.data as PushMessage | null;
      if (data?.type !== "portal-push" || !data.push) return;
      const reply = (answer: PushAnswer) => message.ports[0]?.postMessage(answer);
      const event = eventFromPush(data.push);
      // Звонок звонит своим окном (components/chats/call-layer.tsx): перед
      // глазами системное не нужно, в фоне — без своего звука поверх мелодии.
      if (event.kind === "chat.call") {
        const ringing = !!data.push.d && audioReady();
        return reply(!ringing ? "none" : looking() ? "skip" : "sounded");
      }
      const sounded = chimeFor(keyOfSound(event));
      if (!looking()) {
        void sounded.then((ok) => reply(ok ? "sounded" : "none"));
        return;
      }
      const mode = notifDelivery(event, {
        visible: true,
        focused: true,
        pushHere: true,
        canNotify: true,
        pathname: window.location.pathname,
      });
      if (mode === "toast") showToast(event, false);
      // Звук не прозвучал (не было нажатия на странице) — пусть будет
      // системное уведомление со звуком.
      void sounded.then((ok) => reply(!ok ? "none" : mode === "toast" ? "shown" : "skip"));
    };
    navigator.serviceWorker?.addEventListener("message", onMessage);
    window.addEventListener("focus", refreshPushHere);

    return () => {
      offEvent();
      navigator.serviceWorker?.removeEventListener("message", onMessage);
      window.removeEventListener("focus", refreshPushHere);
    };
  }, [router, queryClient, markRead]);
}

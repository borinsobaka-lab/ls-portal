/**
 * Уведомления в открытом портале (решения владельца 2026-12-14, 2026-12-16:
 * «уведомления должны приходить всегда, со звуком — и когда вкладка
 * открыта, и когда закрыта»).
 *
 * Два источника одного уведомления:
 * - событие Realtime `notif` (lib/notifications/live.ts) — сразу;
 * - пуш, который service worker отдал этой вкладке вместо системного
 *   уведомления (`portal-push` из public/sw.js: Chrome / Edge, вкладка в
 *   фокусе). Вкладка отвечает, показала ли она его со звуком; нет —
 *   service worker показывает системное (со звуком системы).
 *
 * Как подать — `notifDelivery` (lib/notifications/present.ts): человек
 * смотрит на портал — карточка в углу со звуком; не смотрит и пуш на этот
 * браузер не подписан — системное уведомление этого браузера, а без
 * разрешения — карточка, которая висит до нажатия, звук и мигающий
 * заголовок вкладки. Одна карточка на чат или задачу, звук одного
 * уведомления из двух источников — один раз.
 */
import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { toast } from "sonner";

import { playNotifChime } from "@/lib/chats/calls";
import { useMarkNotifRead } from "@/lib/notifications/data";
import { notifSoundEnabled, onNotifEvent } from "@/lib/notifications/live";
import {
  notifBodyWithActor,
  notifDelivery,
  pathOf,
  type NotifLiveEvent,
} from "@/lib/notifications/present";
import { hasPushSubscription, readPushPermission } from "@/lib/notifications/push-client";
import { NotifToast } from "./notif-toast-card";

/** Карточка, пока человек смотрит на портал. */
const SHOW_MS = 15_000;
/** Одно уведомление из двух источников (Realtime и пуш) — один звук. */
const SAME_SOUND_MS = 4_000;
const BLINK_MS = 1_000;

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
  };
};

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
    const sounded = new Map<string, number>();
    let stopBlink: (() => void) | null = null;

    const looking = () => document.visibilityState === "visible" && document.hasFocus();

    // Заголовок вкладки мигает, пока человек не вернётся на неё.
    const blinkTitle = (title: string) => {
      stopBlink?.();
      const original = document.title;
      let on = false;
      const timer = window.setInterval(() => {
        on = !on;
        document.title = on ? `● ${title}` : original;
      }, BLINK_MS);
      const stop = () => {
        window.clearInterval(timer);
        document.title = original;
        window.removeEventListener("focus", stop);
        stopBlink = null;
      };
      window.addEventListener("focus", stop);
      stopBlink = stop;
    };

    const keyOf = (event: NotifLiveEvent) => `notif:${pathOf(event.url) ?? event.id ?? event.kind}`;

    /** Звук — один на уведомление; `true` — прозвучал или выключен человеком. */
    const chime = (key: string): boolean => {
      if (!notifSoundEnabled()) return true;
      const now = Date.now();
      for (const [k, at] of sounded) if (now - at > SAME_SOUND_MS) sounded.delete(k);
      if (sounded.has(key)) return true;
      if (!playNotifChime()) return false;
      sounded.set(key, now);
      return true;
    };

    const showToast = (event: NotifLiveEvent, persistent: boolean): boolean => {
      const toastId = keyOf(event);
      const open = () => {
        toast.dismiss(toastId);
        if (event.id && event.feed) void markRead([event.id]).catch(() => {});
        if (event.url && pathOf(event.url)) router.history.push(event.url);
      };
      toast.custom(
        () => <NotifToast event={event} onOpen={open} onClose={() => toast.dismiss(toastId)} />,
        { id: toastId, duration: persistent ? Infinity : SHOW_MS },
      );
      if (persistent) blinkTitle(event.title);
      return chime(toastId);
    };

    // Системное уведомление этого браузера (пуши здесь не подписаны).
    const showSystem = (event: NotifLiveEvent) => {
      const url = event.url && pathOf(event.url) ? event.url : "/notifications";
      const options: NotificationOptions & { renotify?: boolean } = {
        body: notifBodyWithActor(event),
        tag: keyOf(event),
        renotify: true,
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
      const mode = notifDelivery(event, {
        visible: document.visibilityState === "visible",
        focused: document.hasFocus(),
        pushHere,
        canNotify: readPushPermission() === "granted",
        pathname: window.location.pathname,
      });
      if (mode === "toast") showToast(event, !looking());
      else if (mode === "system") showSystem(event);
    });

    // Пуш, отданный service worker'ом этой вкладке.
    const onMessage = (message: MessageEvent) => {
      const data = message.data as PushMessage | null;
      if (data?.type !== "portal-push" || !data.push) return;
      const reply = (answer: "shown" | "skip" | "system") => message.ports[0]?.postMessage(answer);
      if (!looking()) return reply("system");
      const event = eventFromPush(data.push);
      if (event.kind === "chat.call") return reply("system");
      const mode = notifDelivery(event, {
        visible: true,
        focused: true,
        pushHere: true,
        canNotify: true,
        pathname: window.location.pathname,
      });
      if (mode === "none") return reply("skip");
      // Звук не сыграл (человек ещё не нажимал на странице) — пусть будет
      // системное уведомление со звуком.
      reply(showToast(event, false) ? "shown" : "system");
    };
    navigator.serviceWorker?.addEventListener("message", onMessage);
    window.addEventListener("focus", refreshPushHere);

    return () => {
      offEvent();
      stopBlink?.();
      navigator.serviceWorker?.removeEventListener("message", onMessage);
      window.removeEventListener("focus", refreshPushHere);
    };
  }, [router, queryClient, markRead]);
}

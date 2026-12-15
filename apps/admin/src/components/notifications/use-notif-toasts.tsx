/**
 * Всплывающие уведомления открытого портала (решение владельца 2026-12-14).
 * Пока человек смотрит на портал, пуш ему не приходит — раньше новое было
 * видно только по счётчику в меню. Теперь в углу экрана появляется карточка:
 * аватарка и имя написавшего, что случилось, раздел; нажатие ведёт прямо в
 * чат, задачу или встречу и отмечает уведомление прочитанным.
 *
 * Источник — событие Realtime `notif` (lib/notifications/live.ts). Правила
 * показа — `shouldToast` (lib/notifications/present.ts): выключенные виды,
 * «Не беспокоить», открытый чат и звонки не всплывают.
 */
import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { toast } from "sonner";

import { playNotifChime } from "@/lib/chats/calls";
import { useMarkNotifRead } from "@/lib/notifications/data";
import { notifSoundEnabled, onNotifEvent } from "@/lib/notifications/live";
import { pathOf, shouldToast } from "@/lib/notifications/present";
import { hasPushSubscription } from "@/lib/notifications/push-client";
import { NotifToast } from "./notif-toast-card";

const SHOW_MS = 7_000;

export function useNotifToasts() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const markRead = useMarkNotifRead();

  useEffect(() => {
    let pushHere = false;
    void hasPushSubscription().then((v) => {
      pushHere = v;
    });
    let lastSound = 0;

    return onNotifEvent((event) => {
      // Лента — сразу; счётчик рейки обновляет приём события
      // (lib/chats/realtime.ts, общий запрос счётчиков каркаса).
      if (event.feed) void queryClient.invalidateQueries({ queryKey: ["notif_items", "feed"] });
      const show = shouldToast(event, {
        visible: document.visibilityState === "visible",
        focused: document.hasFocus(),
        pushHere,
        pathname: window.location.pathname,
      });
      if (!show) return;

      // Одна карточка на чат или задачу: новое сообщение заменяет прежнее.
      const toastId = `notif:${pathOf(event.url) ?? event.id ?? event.kind}`;
      const open = () => {
        toast.dismiss(toastId);
        if (event.id && event.feed) void markRead([event.id]).catch(() => {});
        if (event.url && pathOf(event.url)) router.history.push(event.url);
      };
      toast.custom(
        () => <NotifToast event={event} onOpen={open} onClose={() => toast.dismiss(toastId)} />,
        { id: toastId, duration: SHOW_MS },
      );
      if (notifSoundEnabled() && Date.now() - lastSound > 1_500) {
        lastSound = Date.now();
        playNotifChime();
      }
    });
  }, [router, queryClient, markRead]);
}

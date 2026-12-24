/*
 * Service worker портала — ради установки как приложения (PWA), страницы
 * «нет сети» и пушей сотрудникам. Приложение он НЕ кэширует: скрипты, стили
 * и запросы к Supabase идут в сеть как обычно, поэтому после выкладки сразу
 * открывается свежая версия. Перехватываются только переходы по страницам:
 * нет сети — отдаём offline.html из кэша. Меняя offline.html, подними VERSION.
 *
 * Пуш (src/lib/notifications/push-payload.ts): { t: заголовок, b: текст,
 * u: путь в портале, g: метка группы, n: id уведомления, c: непрочитанных,
 * i: аватарка автора — значок уведомления (видно, кто написал), k: вид
 * уведомления }. Видеозвонок (`chat.call`) висит на экране, пока на него не
 * нажмут или не смахнут (Android, компьютер; iOS так не умеет). Пока звонят,
 * пуш приходит раз в 9 с (`d` — id доставки) — телефон звучит снова; кнопки
 * «Ответить» (портал открывается с #answer=<звонок>) и «Отклонить» (без
 * открытия портала, /api/call-decline). Не ответили — на его месте
 * «Пропущенный видеозвонок». Свою мелодию пушу задать нельзя — звук
 * уведомлений телефона; мелодия — только у открытого портала.
 * Уведомления одной группы (одного чата) заменяют друг друга. По нажатию —
 * открытое окно портала переходит по ссылке (или открывается новое), а
 * уведомление в ленте отмечается прочитанным (параметр ?notif= — его
 * снимает страница, src/components/notifications/notif-url-reader.tsx).
 *
 * Уведомления приходят всегда и со звуком (решения владельца 2026-12-16,
 * 2026-12-17). Пуш уходит и тогда, когда портал открыт. Прежде чем показать
 * его, service worker спрашивает открытые вкладки портала (`portal-push`,
 * src/components/notifications/use-notif-toasts.tsx), каждая отвечает:
 * "shown" — вкладка в фокусе показала карточку и прозвучала, "skip" —
 * человек смотрит в этот чат (прозвучала), "sounded" — вкладка в фоне
 * прозвучала, "none" — нет. Chrome / Edge при "shown" / "skip" системное не
 * показывают; прозвучала вкладка — системное без своего звука (звук один);
 * никто — системное со звуком. Safari (iPhone, Mac) и Firefox — системное
 * всегда: без него Safari отзывает подписку.
 */
const VERSION = "v8";
const CACHE = `offline-${VERSION}`;
const OFFLINE_URL = "/offline.html";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.add(new Request(OFFLINE_URL, { cache: "reload" })))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  if (event.request.mode !== "navigate") return;
  event.respondWith(
    fetch(event.request).catch(() =>
      caches.match(OFFLINE_URL).then((cached) => cached ?? Response.error()),
    ),
  );
});

// Ответы открытых вкладок портала (см. шапку): { hide, silent }.
async function askPages(data) {
  const windows = (await self.clients.matchAll({ type: "window" })).filter(
    (w) => new URL(w.url).origin === self.location.origin,
  );
  const answers = await Promise.all(
    windows.map(
      (win) =>
        new Promise((resolve) => {
          const channel = new MessageChannel();
          const timer = setTimeout(() => resolve("none"), 1200);
          channel.port1.onmessage = (e) => {
            clearTimeout(timer);
            resolve(typeof e.data === "string" ? e.data : "none");
          };
          try {
            win.postMessage({ type: "portal-push", push: data }, [channel.port2]);
          } catch {
            clearTimeout(timer);
            resolve("none");
          }
        }),
    ),
  );
  const shown = answers.some((a) => a === "shown" || a === "skip");
  // Не показать уведомление можно только в Chromium и только при вкладке в
  // фокусе (её ответ "shown" / "skip"); Safari за такой пуш отзывает подписку.
  const hide = shown && "userAgentData" in self.navigator;
  const silent = shown || answers.includes("sounded");
  return { hide, silent };
}

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { t: event.data ? event.data.text() : "" };
  }
  const title = data.t || "Портал";
  const ringing = data.k === "chat.call" && typeof data.d === "string";
  const show = askPages(data)
    .catch(() => ({ hide: false, silent: false }))
    .then(async ({ hide, silent }) => {
      // Повтор звонка: прежнее уведомление убираем сами — не везде метка
      // (tag) заменяет его, и на экране копилась бы стопка.
      if (data.k === "chat.call" && data.g) {
        const old = await self.registration.getNotifications({ tag: data.g }).catch(() => []);
        old.forEach((n) => n.close());
      }
      return hide
        ? undefined
        : self.registration.showNotification(title, {
            body: data.b || "",
            tag: data.g || undefined,
            lang: "ru",
            requireInteraction: ringing,
            ...(ringing
              ? {
                  actions: [
                    { action: "answer", title: "Ответить" },
                    { action: "decline", title: "Отклонить" },
                  ],
                }
              : {}),
            // Звук: портал уже прозвучал сам — без звука системы (один
            // звук), иначе — со звуком и вибрацией; новое сообщение той же
            // группы — снова со звуком, а не молча.
            silent,
            vibrate: silent
              ? undefined
              : ringing
                ? [800, 400, 800, 400, 800, 400, 800, 400, 800]
                : [200, 100, 200],
            renotify: Boolean(data.g) && !silent,
            icon:
              typeof data.i === "string" && data.i.startsWith("https://")
                ? data.i
                : "/icon-192.png",
            timestamp: Date.now(),
            // Значок в строке состояния Android — только форма (белое LFP на
            // прозрачном): непрозрачная иконка там превращается в белый квадрат.
            badge: "/badge-96.png?v=1",
            data: { u: data.u || "/notifications", n: data.n || null, d: ringing ? data.d : null },
          });
    });
  const badge =
    typeof data.c === "number" && "setAppBadge" in self.navigator
      ? (data.c > 0 ? self.navigator.setAppBadge(data.c) : self.navigator.clearAppBadge()).catch(
          () => {},
        )
      : Promise.resolve();
  event.waitUntil(Promise.all([show, badge]));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const { u, n, d } = event.notification.data || {};
  if (event.action === "decline" && d) {
    event.waitUntil(fetch("/api/call-decline", { method: "POST", body: d }).catch(() => {}));
    return;
  }
  const path =
    typeof u === "string" && u.startsWith("/") && !u.startsWith("//") ? u : "/notifications";
  const target = new URL(path, self.location.origin);
  if (n) target.searchParams.set("notif", n);
  // Нажали «Ответить» — звонок примется сам; просто на уведомление —
  // откроется окно звонка с «Принять / Отклонить».
  const call = target.searchParams.get("call");
  if (event.action === "answer" && call) target.hash = `answer=${call}`;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(async (windows) => {
      const same = windows.filter((w) => new URL(w.url).origin === self.location.origin);
      const win = same.find((w) => w.focused) || same[0];
      if (win) {
        await win.focus().catch(() => {});
        // Окно само переходит по ссылке (без перезагрузки портала) и
        // отвечает «перешёл». Нет ответа за 1,5 с (iPhone будит свёрнутое
        // приложение не сразу, старая вкладка без обработчика) —
        // переходим перезагрузкой окна, а не оставляем человека не там.
        const url = target.pathname + target.search + target.hash;
        const handled = await new Promise((resolve) => {
          const channel = new MessageChannel();
          const timer = setTimeout(() => resolve(false), 1500);
          channel.port1.onmessage = () => {
            clearTimeout(timer);
            resolve(true);
          };
          try {
            win.postMessage({ type: "portal-open", url }, [channel.port2]);
          } catch {
            clearTimeout(timer);
            resolve(false);
          }
        });
        if (handled) return;
        if ("navigate" in win) {
          const moved = await win.navigate(target.href).catch(() => null);
          if (moved) return;
        }
      }
      await self.clients.openWindow(target.href);
    }),
  );
});

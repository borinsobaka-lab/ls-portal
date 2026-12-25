import { startAccessSync } from "./lib/access/sync.server";
import { kickAnalyticsJob, startAnalyticsJobs } from "./lib/analytics/server/jobs.server";
import { kickOnecWorker, startOnecWorker } from "./lib/analytics/server/onec.server";
import { runGoogleSync, startCalendarGoogleSync } from "./lib/calendar/google-sync.server";
import { startCalendarTelemostSync } from "./lib/calendar/telemost-sync.server";
import { startCalendarZoomSync } from "./lib/calendar/zoom-sync.server";
import { startMessengerBot } from "./lib/messengers/worker.server";
import { startChatCallSweep } from "./lib/chats/calls-sweep.server";
import { startChatScheduledWorker } from "./lib/chats/scheduled.server";
import { errorResponse } from "./lib/error-page";
import { startKbTrashPurge } from "./lib/kb/trash-purge.server";
import { startPortalEmailWorker } from "./lib/notifications/portal-email-worker.server";
import { startPortalPushWorker } from "./lib/notifications/portal-push-worker.server";
import { runPushQueue, startPushWorker } from "./lib/push/push-worker.server";
import { startStorageCleanup } from "./lib/storage-cleanup.server";
import { startTaskWorker } from "./lib/tasks/worker.server";
import { startMcpHousekeeping } from "./lib/mcp/housekeeping.server";
import { startTelemetryHousekeeping } from "./lib/telemetry/housekeeping.server";
import { startWorkerKicks } from "./lib/worker-kicks.server";

// Серверная точка входа (vite.config: tanstackStart({ server: { entry: "server" } })).
// Обёртка ловит то, что не дошло до errorMiddleware в start.ts.

// Рассылка пуш-уведомлений — фоновый цикл этого же процесса (без сервис-ключа
// Supabase не запускается).
startPushWorker();
// Пуши сотрудникам (чаты, задачи, упоминания) — своя очередь, проход раз в 2 с.
startPortalPushWorker();
// Уведомления портала на почту (у вида включена «Почта») — раз в 10 с.
startPortalEmailWorker();
// Задачи: срок через час, просрочка, напоминания, сводка; календарь.
startTaskWorker();
// Календарь ↔ Google Календарь у тех, кто подключил (раз в 15 с — кому пора).
startCalendarGoogleSync();
// Звонки событий в Zoom: создать, обновить и удалить встречи (раз в 10 с).
startCalendarZoomSync();
// Звонки событий в Яндекс Телемосте: создать ссылки (раз в 10 с), продлить ключи.
startCalendarTelemostSync();
// Видеозвонки чатов: сроки звонков и удаление комнат Kinescope.
startChatCallSweep();
startChatScheduledWorker();
// Чаты ↔ Telegram и MAX: приём событий ботов и отправка сообщений чатов.
startMessengerBot();
// Корзина базы знаний: истёкшее — навсегда, файлы удалённого — из бакета.
startKbTrashPurge();
// Файлы удалённого (чаты, задачи, проекты, аватарки, клубы, «Аналитика»)
// — из хранилища, если на них больше ничто не ссылается.
startStorageCleanup();
startTelemetryHousekeeping();
// ИИ-агенты (MCP): просроченные токены и журнал вызовов старше 90 дней.
startMcpHousekeeping();
// Сроки ролей и «Доступ до»: доступ включается и выключается сам.
startAccessSync();
// «Аналитика»: сборщики модулей и служебные задачи (ANALYTICS_PLAN.md).
startAnalyticsJobs();
// «Обработка 1С» — отдельным процессом, когда в очереди есть запуск.
startOnecWorker();
// Сайт и фоновые задачи в разных контейнерах (DEPLOY.md, шаг 19): просьбы
// сайта «сделай сейчас» забирает контейнер фоновых задач.
startWorkerKicks((key) => {
  if (key === "push") void runPushQueue();
  else if (key === "onec") kickOnecWorker();
  else if (key === "calgoogle") void runGoogleSync();
  else if (key.startsWith("an:")) void kickAnalyticsJob(key.slice(3));
});

type ServerEntry = {
  fetch: (request: Request, env: unknown, ctx: unknown) => Promise<Response> | Response;
};

let serverEntryPromise: Promise<ServerEntry> | undefined;

function getServerEntry(): Promise<ServerEntry> {
  serverEntryPromise ??= import("@tanstack/react-start/server-entry").then(
    (m) => (m.default ?? m) as ServerEntry,
  );
  return serverEntryPromise;
}

// h3 превращает исключение внутри обработчика в обычный 500 с телом
// {"unhandled":true,"message":"HTTPError"} — try/catch его не видит. Сам h3
// исключение уже залогировал; здесь только подменяем ответ на понятный.
async function normalizeUnhandledResponse(request: Request, response: Response) {
  if (response.status < 500) return response;
  if (!(response.headers.get("content-type") ?? "").includes("application/json")) return response;
  const body = await response.clone().text();
  if (!body.includes('"unhandled":true')) return response;
  return errorResponse(request);
}

// Страницу согласия «Подключить ИИ-агента» нельзя показывать внутри чужой
// страницы: «Разрешить» там выдаёт доступ к порталу от имени человека.
function forbidFraming(request: Request, response: Response): Response {
  if (new URL(request.url).pathname !== "/oauth/authorize") return response;
  const headers = new Headers(response.headers);
  headers.set("X-Frame-Options", "DENY");
  headers.set("Content-Security-Policy", "frame-ancestors 'none'");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export default {
  async fetch(request: Request, env: unknown, ctx: unknown) {
    try {
      const handler = await getServerEntry();
      const response = await handler.fetch(request, env, ctx);
      return forbidFraming(request, await normalizeUnhandledResponse(request, response));
    } catch (error) {
      console.error(error);
      return errorResponse(request);
    }
  },
};

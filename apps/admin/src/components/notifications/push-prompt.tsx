/**
 * Подсказка в углу экрана: «Включите уведомления» (или на iPhone — «Добавьте
 * портал на экран „Домой“»). Шаги и правила — lib/notifications/push-prompt.ts.
 * Монтируется один раз в каркасе (routes/_authenticated/route.tsx); на
 * странице настроек уведомлений не показывается — там всё то же подробно.
 */
import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useRouterState } from "@tanstack/react-router";
import { Bell, Download, Loader2, Share, X } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { useStaffProfile } from "@/hooks/use-staff-profile";
import { pushDevicesQuery } from "@/lib/notifications/data";
import { promptInstall, useCanInstall } from "@/lib/notifications/install";
import {
  enablePush,
  hasPushSubscription,
  isInstalledApp,
  isIos,
  usePushPermission,
} from "@/lib/notifications/push-client";
import { DISMISS_STORAGE, dismissUntil, pushPromptStep } from "@/lib/notifications/push-prompt";

function readDismissed(): number | null {
  try {
    const v = Number(window.localStorage.getItem(DISMISS_STORAGE));
    return Number.isFinite(v) && v > 0 ? v : null;
  } catch {
    return null;
  }
}

export function PushPrompt() {
  const permission = usePushPermission();
  const { data: profile } = useStaffProfile();
  const queryClient = useQueryClient();
  const canInstall = useCanInstall();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const [subscribed, setSubscribed] = useState<boolean | null>(null);
  const [dismissed, setDismissed] = useState<number | null>(null);
  const [env, setEnv] = useState<{ ios: boolean; installed: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [howTo, setHowTo] = useState(false);

  useEffect(() => {
    setEnv({ ios: isIos(), installed: isInstalledApp() });
    setDismissed(readDismissed());
  }, []);
  useEffect(() => {
    void hasPushSubscription().then(setSubscribed);
  }, [permission]);

  if (!env || !profile || pathname.startsWith("/notifications/settings")) return null;
  const step = pushPromptStep({
    permission,
    subscribed,
    ios: env.ios,
    installed: env.installed,
    dismissedUntil: dismissed,
    now: Date.now(),
  });
  if (!step) return null;

  const later = () => {
    const until = dismissUntil(Date.now());
    try {
      window.localStorage.setItem(DISMISS_STORAGE, String(until));
    } catch {
      // приватный режим — спрячем до перезагрузки
    }
    setDismissed(until);
  };

  const enable = async () => {
    setBusy(true);
    try {
      const res = await enablePush(profile.id);
      if (res.permission === "denied") {
        toast.error("Уведомления запрещены. Разрешить можно в настройках браузера или телефона");
      } else if (res.error === "no-worker") {
        toast.error("Пуши работают только в рабочей версии портала");
      } else if (res.error) {
        toast.error("Не удалось включить уведомления. Попробуйте ещё раз");
      } else if (res.subscribed) {
        toast.success("Уведомления включены: сообщения, задачи и встречи придут на это устройство");
      }
      setSubscribed(res.subscribed);
      void queryClient.invalidateQueries({ queryKey: pushDevicesQuery.queryKey });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-label="Уведомления портала"
      // На телефоне — внизу над жестовой полосой; с md — справа сверху, не
      // поверх «Сообщить об ошибке» и действий страницы в нижнем углу.
      className="fixed inset-x-3 bottom-[calc(var(--mobile-tabbar-h,env(safe-area-inset-bottom,0px))+0.75rem)] z-50 rounded-xl border bg-background p-4 shadow-lg md:inset-x-auto md:top-16 md:right-4 md:bottom-auto md:w-96"
    >
      <button
        type="button"
        aria-label="Позже"
        className="absolute top-2 right-2 rounded-md p-1 text-muted-foreground hover:bg-muted"
        onClick={later}
      >
        <X className="size-4" />
      </button>
      <div className="flex gap-3 pr-5">
        <Bell className="mt-0.5 size-5 shrink-0 text-brand" />
        <div className="min-w-0 space-y-2 text-sm">
          {step === "install-ios" ? (
            <>
              <p className="font-medium">Уведомления на iPhone — в приложении портала</p>
              <p className="text-muted-foreground">
                Добавьте портал на экран «Домой»: сообщения чатов, задачи и встречи будут приходить,
                как в обычном приложении.
              </p>
              {howTo && (
                <ol className="list-decimal space-y-1 pl-5">
                  <li>
                    Нажмите <b>«Поделиться»</b>{" "}
                    <Share className="inline size-4 align-text-bottom" /> внизу Safari (в iOS 26 —
                    сначала «…»).
                  </li>
                  <li>
                    Выберите <b>«На экран „Домой“»</b> → <b>«Добавить»</b>.
                  </li>
                  <li>Откройте портал значком с экрана «Домой» и нажмите «Включить».</li>
                </ol>
              )}
              <div className="flex flex-wrap gap-2 pt-1">
                {!howTo && (
                  <Button size="sm" onClick={() => setHowTo(true)}>
                    Как добавить
                  </Button>
                )}
                <Button size="sm" variant="ghost" onClick={later}>
                  Позже
                </Button>
              </div>
            </>
          ) : (
            <>
              <p className="font-medium">Включите уведомления</p>
              <p className="text-muted-foreground">
                Кто написал в чате, кто поставил задачу, напоминания о сроках и встречах — сразу на
                это устройство, даже когда портал закрыт.
              </p>
              <div className="flex flex-wrap gap-2 pt-1">
                <Button size="sm" disabled={busy} onClick={() => void enable()}>
                  {busy && <Loader2 className="animate-spin" />} Включить
                </Button>
                {canInstall && !env.installed && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      void promptInstall().then(
                        (ok) => ok && toast.success("Приложение портала устанавливается"),
                      )
                    }
                  >
                    <Download /> Установить
                  </Button>
                )}
                <Button size="sm" variant="ghost" asChild>
                  <Link to="/notifications/settings">Настроить</Link>
                </Button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

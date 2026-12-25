import { lazy, Suspense, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { watchInstall } from "@/lib/notifications/install";
import {
  detectPlatform,
  isInstalledDisplay,
  needsInstallBanner,
  STANDALONE_DISPLAY_QUERY,
} from "@/lib/pwa-install";

// Ловим разрешение Chrome на установку сразу, до открытия инструкции.
watchInstall();

// Инструкция со скриншотами — отдельным чанком: грузится по нажатию.
const loadGuide = () => import("@/components/install/install-guide");
const InstallGuide = lazy(() => loadGuide().then((m) => ({ default: m.InstallGuide })));

function subscribeDisplay(onChange: () => void) {
  const query = window.matchMedia?.(STANDALONE_DISPLAY_QUERY);
  query?.addEventListener?.("change", onChange);
  return () => query?.removeEventListener?.("change", onChange);
}

/** Телефон или планшет, портал открыт в браузере. На сервере — нет. */
function usePhoneBrowser(): boolean {
  return useSyncExternalStore(
    subscribeDisplay,
    () =>
      needsInstallBanner({
        platform: detectPlatform(window.navigator.userAgent, window.navigator.maxTouchPoints),
        installedDisplay: isInstalledDisplay(),
      }),
    () => false,
  );
}

/**
 * Плашка «Установите портал» в самом верху экрана телефона (решение владельца
 * 2026-12-25): пока портал открыт в браузере, а не со значка. «Установить»
 * открывает инструкцию по шагам. Закрыть или скрыть плашку нельзя: уберут раз —
 * и забудут про установку. Нет её только в портале, открытом со значка. Стоит
 * в каркасе и на экране входа; высота — `--install-banner-h` для страниц высотой по экрану.
 */
export function InstallBanner() {
  const visible = usePhoneBrowser();
  const ref = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!visible || !el) return;
    const root = document.documentElement;
    const measure = () => root.style.setProperty("--install-banner-h", `${el.offsetHeight}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--install-banner-h");
    };
  }, [visible]);

  return (
    <>
      {visible && (
        <div
          ref={ref}
          role="region"
          aria-label="Установка портала"
          className="flex shrink-0 items-center gap-2 bg-[#1a2027] px-3 pt-[calc(0.375rem+env(safe-area-inset-top,0px))] pb-1.5 text-white"
        >
          <img src="/icon-192.png?v=7" alt="" className="size-7 shrink-0" />
          <p className="min-w-0 flex-1 truncate text-sm font-semibold max-[359px]:text-xs">
            Установите приложение
          </p>
          <Button
            size="xs"
            variant="secondary"
            aria-haspopup="dialog"
            className="shrink-0"
            onClick={() => setOpen(true)}
            onPointerDown={() => void loadGuide()}
            onFocus={() => void loadGuide()}
          >
            Установить
          </Button>
        </div>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="h-[92dvh] sm:h-auto">
          <DialogHeader>
            <DialogTitle>Установите портал</DialogTitle>
            <DialogDescription>Это займёт минуту.</DialogDescription>
          </DialogHeader>
          <DialogBody className="pb-[calc(1rem+env(safe-area-inset-bottom,0px))]">
            <Suspense
              fallback={
                <div className="flex justify-center py-16">
                  <Loader2 className="size-6 animate-spin text-muted-foreground" />
                </div>
              }
            >
              <InstallGuide />
            </Suspense>
          </DialogBody>
        </DialogContent>
      </Dialog>
    </>
  );
}

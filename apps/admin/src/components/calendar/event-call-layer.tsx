/**
 * Окно звонка события календаря: конференция Kinescope Speak во весь экран
 * (или свёрнутая в угол), «Открыть в новой вкладке», «Выйти из звонка».
 * Комната — одна на событие (lib/calendar/call.functions.ts).
 */
import { Copy, ExternalLink, Maximize, Minimize, PhoneOff } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { copyText } from "@/lib/copy-text";
import { patchEventCall, setEventCall, useEventCall } from "@/lib/calendar/event-call";
import { cn } from "@/lib/utils";

export function EventCallLayer() {
  const call = useEventCall();
  if (!call) return null;
  const min = call.minimized;
  return (
    <div
      role="dialog"
      aria-label="Звонок встречи"
      className={cn(
        "fixed z-50 flex flex-col overflow-hidden bg-neutral-950 text-white shadow-2xl",
        min
          ? "right-3 bottom-[calc(var(--mobile-tabbar-h,0px)+0.75rem)] h-56 w-[min(22rem,calc(100vw-1.5rem))] rounded-xl sm:right-5 sm:bottom-[calc(var(--mobile-tabbar-h,0px)+1.25rem)]"
          : "inset-0",
      )}
    >
      <div className="flex shrink-0 items-center gap-2 px-3 py-2 max-sm:gap-1">
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold">{call.title}</span>
          <span className="block truncate text-xs text-white/60">Звонок встречи</span>
        </span>
        <Button
          variant="ghost"
          size="icon"
          className="text-white hover:bg-white/10 hover:text-white max-sm:size-9"
          aria-label="Скопировать ссылку на звонок"
          title="Скопировать ссылку на звонок"
          onClick={() =>
            void copyText(call.link).then((ok) =>
              ok
                ? toast.success("Ссылка на звонок скопирована")
                : toast.error("Браузер не дал скопировать ссылку"),
            )
          }
        >
          <Copy className="size-4" />
        </Button>
        {!call.external && (
          <Button
            variant="ghost"
            size="icon"
            className="text-white hover:bg-white/10 hover:text-white max-sm:size-9"
            aria-label="Открыть в новой вкладке"
            title="Открыть в новой вкладке"
            onClick={() => {
              window.open(call.link, "_blank", "noopener");
              patchEventCall({ external: true, minimized: true });
            }}
          >
            <ExternalLink className="size-4" />
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon"
          className="text-white hover:bg-white/10 hover:text-white max-sm:size-9"
          aria-label={min ? "Развернуть" : "Свернуть"}
          title={min ? "Развернуть" : "Свернуть"}
          onClick={() => patchEventCall({ minimized: !min })}
        >
          {min ? <Maximize className="size-4" /> : <Minimize className="size-4" />}
        </Button>
        <Button
          variant="destructive"
          size={min ? "icon" : "default"}
          className={cn("shrink-0", min ? "max-sm:size-9" : "max-sm:h-9 max-sm:px-3")}
          aria-label="Выйти из звонка"
          title="Выйти из звонка"
          onClick={() => setEventCall(null)}
        >
          <PhoneOff />
          {!min && (
            <>
              Выйти<span className="max-sm:hidden"> из звонка</span>
            </>
          )}
        </Button>
      </div>
      <div className="relative min-h-0 flex-1 bg-black">
        {call.external ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 p-4 text-center text-sm text-white/70">
            <p>Звонок открыт в отдельной вкладке.</p>
            <Button
              variant="outline"
              size="sm"
              className="border-white/30 bg-transparent text-white hover:bg-white/10 hover:text-white"
              onClick={() => patchEventCall({ external: false })}
            >
              Вернуть сюда
            </Button>
          </div>
        ) : (
          <iframe
            title="Видеоконференция"
            src={call.link}
            className="size-full border-0"
            allow="camera; microphone; display-capture; fullscreen; autoplay; clipboard-write; speaker-selection"
            allowFullScreen
          />
        )}
      </div>
    </div>
  );
}

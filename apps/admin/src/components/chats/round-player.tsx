/**
 * Кружочек в ленте: первый кадр (~10 КБ) и «Смотреть»; само видео грузится
 * только по нажатию — лента с десятком кружочков не съедает трафик и память
 * телефона. Нажатие — со звуком, ещё раз — пауза; по краю — кольцо хода.
 * Звучит одно сообщение за раз (lib/chats/playback.ts). Пока играет, кружочек
 * крупный; пауза или конец — прежний размер (решение владельца 2026-12-25).
 */
import { useEffect, useRef, useState } from "react";
import { Download, Loader2, Play } from "lucide-react";
import { toast } from "sonner";

import { downloadChatFile, useChatFileUrl, useChatTileUrl } from "@/lib/chats/files";
import { claimPlayback, releasePlayback } from "@/lib/chats/playback";
import type { ChatAttachment } from "@/lib/chats/types";
import { formatVoiceTime } from "@/lib/chats/voice";
import { cn } from "@/lib/utils";

/** Кольцо хода: у плеера и у записи (note-recording.tsx). */
export function ProgressRing({ share, className }: { share: number; className?: string }) {
  return (
    <svg
      viewBox="0 0 100 100"
      aria-hidden
      className={cn("pointer-events-none absolute inset-0 size-full -rotate-90", className)}
    >
      <circle
        cx="50"
        cy="50"
        r="48.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
        pathLength={1}
        strokeDasharray="1"
        strokeDashoffset={1 - Math.min(1, Math.max(0, share))}
        className="transition-[stroke-dashoffset] duration-200 ease-linear"
      />
    </svg>
  );
}

export function RoundPlayer({ file }: { file: ChatAttachment }) {
  const { data: url, isError } = useChatFileUrl(file.path);
  const poster = useChatTileUrl(file.thumb ? file : null);
  const video = useRef<HTMLVideoElement>(null);
  const box = useRef<HTMLButtonElement>(null);
  const [state, setState] = useState<"idle" | "loading" | "playing" | "paused">("idle");
  const [time, setTime] = useState(0);
  const [broken, setBroken] = useState(false);
  const duration = file.duration ?? 0;

  useEffect(() => {
    const el = video.current;
    return () => {
      if (el) releasePlayback(el, true);
    };
  }, []);

  // Подгрузка посреди просмотра размер не меняет.
  const large = state === "playing" || state === "loading";

  // Растёт вниз — у нижнего края ленты ушёл бы под поле ввода: пока меняется
  // размер, держим кружочек на экране целиком. Кадр ждём, чтобы лента успела
  // учесть новую высоту сообщения.
  useEffect(() => {
    const el = box.current;
    if (!large || !el || typeof ResizeObserver === "undefined") return;
    let frame = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => el.scrollIntoView({ block: "nearest" }));
    });
    ro.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
    };
  }, [large]);

  const toggle = async () => {
    const el = video.current;
    if (!el || !url) return;
    if (!el.paused) {
      el.pause();
      return;
    }
    claimPlayback(el);
    setState("loading");
    try {
      await el.play();
    } catch (e) {
      setState("idle");
      // Прервали паузой — не ошибка.
      if ((e as DOMException).name === "NotSupportedError") setBroken(true);
    }
  };

  if (broken || isError)
    return (
      <button
        type="button"
        onClick={() =>
          void downloadChatFile(file).catch((e: Error) =>
            toast.error(`Не удалось скачать: ${e.message}`),
          )
        }
        className="flex size-52 flex-col items-center justify-center gap-2 rounded-full bg-muted p-6 text-center text-sm text-muted-foreground"
      >
        <Download className="size-5" />
        Здесь не открывается — скачать
      </button>
    );

  const started = state !== "idle";
  return (
    <button
      ref={box}
      type="button"
      onClick={() => void toggle()}
      aria-label={
        state === "playing" ? "Пауза" : `Смотреть видеосообщение, ${Math.round(duration)} с`
      }
      className={cn(
        "relative block aspect-square max-w-full scroll-my-10 rounded-full bg-muted text-chat-accent transition-[width] duration-300 ease-out focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none",
        // Крупный — по размеру ленты (cq — контейнер ленты в chat-view.tsx).
        large ? "w-[max(15rem,min(28rem,85cqw,75cqh))]" : "w-52 sm:w-60",
      )}
    >
      <span className="absolute inset-1.5 overflow-hidden rounded-full bg-neutral-800">
        <video
          ref={video}
          src={url ?? undefined}
          poster={poster}
          // Без первого кадра (не загрузился) — кадр из самого файла.
          preload={file.thumb ? "none" : "metadata"}
          playsInline
          disablePictureInPicture
          className="size-full object-cover"
          onPlaying={() => setState("playing")}
          onPause={() => setState((s) => (s === "idle" ? s : "paused"))}
          onWaiting={() => setState("loading")}
          onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
          onError={() => url && setBroken(true)}
          onEnded={(e) => {
            releasePlayback(e.currentTarget);
            setState("idle");
            setTime(0);
            // Снова первый кадр, а не застывший последний.
            e.currentTarget.load();
          }}
        />
      </span>
      {started && duration > 0 && <ProgressRing share={time / duration} />}
      {state !== "playing" && (
        <span className="absolute inset-0 m-auto flex size-14 items-center justify-center rounded-full bg-black/45 text-white">
          {state === "loading" || !url ? (
            <Loader2 className="size-6 animate-spin" />
          ) : (
            <Play className="ml-1 size-6 fill-current" />
          )}
        </span>
      )}
      <span className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-black/45 px-2 py-0.5 text-xs text-white tabular-nums">
        {formatVoiceTime(started ? Math.max(0, duration - time) : duration)}
      </span>
    </button>
  );
}

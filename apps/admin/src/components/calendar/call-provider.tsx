/**
 * Выбор звонка в форме события: LadyFit Meet (окно портала) или Zoom
 * (решение владельца 2026-12-25).
 */
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { CallProviderIcon } from "@/components/calendar/call-provider-icon";
import { ChoiceCard } from "@/components/ui/choice-card";
import { zoomAccountQuery, zoomConfigQuery } from "@/lib/calendar/data";
import { CALL_PROVIDER_LABEL, calErrorText } from "@/lib/calendar/logic";
import type { CallProvider } from "@/lib/calendar/types";
import { ZOOM_CHANNEL, ZOOM_RESULT_TEXT } from "@/lib/calendar/zoom";
import { startZoomConnect } from "@/lib/calendar/zoom.functions";
import { cn } from "@/lib/utils";

/**
 * Две кнопки под «Звонком». Zoom ещё не подключён — вход открывается отдельным
 * окном, форма остаётся на месте; вошёл — Zoom выбран. `keepZoom` — в событии
 * уже Zoom (возможно, коллеги): подключать свой не нужно.
 */
export function CallProviderPicker({
  value,
  keepZoom,
  meetEnabled,
  onChange,
}: {
  value: CallProvider;
  keepZoom: boolean;
  meetEnabled: boolean;
  onChange: (v: CallProvider) => void;
}) {
  const qc = useQueryClient();
  const [waiting, setWaiting] = useState(false);
  const config = useQuery(zoomConfigQuery);
  const account = useQuery({
    ...zoomAccountQuery,
    // Окно входа на телефоне сообщить о себе не всегда может — спрашиваем сами.
    refetchInterval: waiting ? 3_000 : false,
  });
  const connected = account.data?.status === "ok";
  const enabled = config.data?.enabled ?? false;

  const done = useRef(onChange);
  useEffect(() => {
    done.current = onChange;
  });
  useEffect(() => {
    if (!waiting) return;
    if (connected) {
      setWaiting(false);
      toast.success(ZOOM_RESULT_TEXT.ok);
      done.current("zoom");
      return;
    }
    if (typeof BroadcastChannel === "undefined") return;
    const ch = new BroadcastChannel(ZOOM_CHANNEL);
    ch.onmessage = (e) => {
      if (e.data === "ok") void qc.invalidateQueries({ queryKey: ["cal", "zoom", "account"] });
      else {
        setWaiting(false);
        toast.error(ZOOM_RESULT_TEXT[String(e.data)] ?? ZOOM_RESULT_TEXT.failed);
      }
    };
    return () => ch.close();
  }, [waiting, connected, qc]);

  const pickZoom = async () => {
    if (keepZoom || connected) return onChange("zoom");
    // Окно открываем сразу, в самом нажатии: после ответа сервера его закрыл бы браузер.
    const win = window.open("", "_blank", "width=640,height=760");
    try {
      const { url } = await startZoomConnect({ data: { popup: true } });
      if (!win)
        throw new Error("Браузер не дал открыть окно входа Zoom — разрешите всплывающие окна");
      win.location.href = url;
      setWaiting(true);
    } catch (e) {
      win?.close();
      toast.error(calErrorText(e));
    }
  };

  const zoomHint = keepZoom
    ? "Встреча уже в Zoom"
    : waiting
      ? "Войдите в Zoom в открывшемся окне"
      : config.isPending || account.isPending
        ? " "
        : connected
          ? (account.data?.email ?? "Подключён")
          : enabled
            ? "Нужно один раз войти в Zoom"
            : "Ещё не настроен на сервере портала";
  const card = (p: CallProvider) =>
    cn("min-w-0 p-3 sm:p-3", value === p && "border-primary ring-1 ring-primary");

  return (
    <div className="grid gap-2 sm:grid-cols-2" role="group" aria-label="Где звонок">
      <ChoiceCard
        aria-pressed={value === "meet"}
        className={card("meet")}
        media={<CallProviderIcon provider="meet" className="size-8" />}
        title={CALL_PROVIDER_LABEL.meet}
        description={meetEnabled ? "Прямо в портале" : "Ещё не настроен на сервере портала"}
        onClick={() => {
          setWaiting(false);
          onChange("meet");
        }}
      />
      <ChoiceCard
        aria-pressed={value === "zoom"}
        className={card("zoom")}
        disabled={!keepZoom && !connected && !enabled}
        media={
          waiting ? (
            <Loader2 className="size-8 animate-spin p-1 text-muted-foreground" />
          ) : (
            <CallProviderIcon provider="zoom" className="size-8" />
          )
        }
        title={CALL_PROVIDER_LABEL.zoom}
        description={<span className="break-words">{zoomHint}</span>}
        onClick={() => void pickZoom()}
      />
    </div>
  );
}

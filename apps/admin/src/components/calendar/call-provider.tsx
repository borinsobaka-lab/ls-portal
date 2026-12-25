/**
 * Выбор звонка в форме события: LadyFitPro (окно портала), Zoom или Яндекс
 * Телемост (решения владельца 2026-12-25).
 */
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { CallProviderIcon } from "@/components/calendar/call-provider-icon";
import { ChoiceCard } from "@/components/ui/choice-card";
import { CALL_ACCOUNTS, type ExternalProvider } from "@/lib/calendar/call-accounts";
import { CALL_PROVIDER_LABEL, calErrorText } from "@/lib/calendar/logic";
import type { CallProvider } from "@/lib/calendar/types";
import { cn } from "@/lib/utils";

const cardClass = (active: boolean) =>
  cn("min-w-0 p-3 sm:p-3", active && "border-primary ring-1 ring-primary");

/**
 * Кнопки под «Звонком». `keep` — сервис, в котором встреча события уже есть
 * (возможно, у коллеги): подключать свой для него не нужно.
 */
export function CallProviderPicker({
  value,
  keep,
  meetEnabled,
  onChange,
}: {
  value: CallProvider;
  keep: CallProvider | null;
  meetEnabled: boolean;
  onChange: (v: CallProvider) => void;
}) {
  // Входить можно только в один сервис сразу; выбрали другое — вход не ждём.
  const [waiting, setWaiting] = useState<ExternalProvider | null>(null);
  const service = (provider: ExternalProvider) => (
    <ServiceCard
      provider={provider}
      active={value === provider}
      keep={keep === provider}
      waiting={waiting === provider}
      onWaiting={(on) => setWaiting(on ? provider : null)}
      onPick={() => {
        setWaiting(null);
        onChange(provider);
      }}
    />
  );
  return (
    <div className="grid gap-2 sm:grid-cols-3" role="group" aria-label="Где звонок">
      <ChoiceCard
        aria-pressed={value === "meet"}
        className={cardClass(value === "meet")}
        media={<CallProviderIcon provider="meet" className="size-8" />}
        title={CALL_PROVIDER_LABEL.meet}
        description={meetEnabled ? "Прямо в портале" : "Ещё не настроен на сервере портала"}
        onClick={() => {
          setWaiting(null);
          onChange("meet");
        }}
      />
      {service("zoom")}
      {service("telemost")}
    </div>
  );
}

/**
 * Zoom или Телемост. Ещё не подключён — вход открывается отдельным окном, форма
 * остаётся на месте; вошёл — сервис выбран.
 */
function ServiceCard({
  provider,
  active,
  keep,
  waiting,
  onWaiting,
  onPick,
}: {
  provider: ExternalProvider;
  active: boolean;
  keep: boolean;
  waiting: boolean;
  onWaiting: (on: boolean) => void;
  onPick: () => void;
}) {
  const qc = useQueryClient();
  const { config, account, channel, resultText, start, login } = CALL_ACCOUNTS[provider];
  const { data: settings, isPending: configPending } = useQuery(config);
  const { data: mine, isPending: accountPending } = useQuery({
    ...account,
    // Окно входа на телефоне сообщить о себе не всегда может — спрашиваем сами.
    refetchInterval: waiting ? 3_000 : false,
  });
  const connected = mine?.status === "ok";
  const enabled = settings?.enabled ?? false;

  const handlers = useRef({ onWaiting, onPick });
  useEffect(() => {
    handlers.current = { onWaiting, onPick };
  });
  useEffect(() => {
    if (!waiting) return;
    if (connected) {
      toast.success(resultText.ok);
      handlers.current.onPick();
      return;
    }
    if (typeof BroadcastChannel === "undefined") return;
    const ch = new BroadcastChannel(channel);
    ch.onmessage = (e) => {
      if (e.data === "ok") void qc.invalidateQueries({ queryKey: ["cal", provider, "account"] });
      else {
        handlers.current.onWaiting(false);
        toast.error(resultText[String(e.data)] ?? resultText.failed);
      }
    };
    return () => ch.close();
  }, [waiting, connected, qc, channel, provider, resultText]);

  const pick = async () => {
    if (keep || connected) return onPick();
    // Окно открываем сразу, в самом нажатии: после ответа сервера его закрыл бы браузер.
    const win = window.open("", "_blank", "width=640,height=760");
    try {
      const { url } = await start(true);
      if (!win) throw new Error("Браузер не дал открыть окно входа — разрешите всплывающие окна");
      win.location.href = url;
      onWaiting(true);
    } catch (e) {
      win?.close();
      toast.error(calErrorText(e));
    }
  };

  const hint = keep
    ? "Встреча уже создана"
    : waiting
      ? "Войдите в открывшемся окне"
      : configPending || accountPending
        ? " "
        : connected
          ? (mine?.email ?? "Подключён")
          : enabled
            ? `Нужно один раз войти в ${login}`
            : "Ещё не настроен на сервере портала";

  return (
    <ChoiceCard
      aria-pressed={active}
      className={cardClass(active)}
      disabled={!keep && !connected && !enabled}
      media={
        waiting ? (
          <Loader2 className="size-8 animate-spin p-1 text-muted-foreground" />
        ) : (
          <CallProviderIcon provider={provider} className="size-8" />
        )
      }
      title={CALL_PROVIDER_LABEL[provider]}
      description={<span className="break-words">{hint}</span>}
      onClick={() => void pick()}
    />
  );
}

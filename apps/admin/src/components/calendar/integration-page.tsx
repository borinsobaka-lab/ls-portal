/**
 * «Календарь» → «Интеграция» (решение владельца 2026-12-16): подключить свой
 * Google Календарь и выбрать, что и в какую сторону переносить:
 * - «Из Google в портал» — события выбранных календарей Google видны на
 *   сетке портала (только вам, только чтение);
 * - «Из портала в Google» — события, которые вы видите в своём календаре
 *   портала, появляются в Google: в отдельном календаре «LadyFitPro» или в
 *   основном.
 * И свои Zoom и Яндекс Телемост (решения владельца 2026-12-25): после этого в
 * «Звонке» события можно выбрать их.
 * Google синхронизирует сервер (lib/calendar/google-sync.server.ts): из Google —
 * раз в 5 минут, в Google — через несколько секунд после изменения.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowLeft, Loader2, Plus, RefreshCw } from "lucide-react";
import { toast } from "sonner";

import { AdminShell } from "@/components/admin-shell";
import { CallProviderIcon } from "@/components/calendar/call-provider-icon";
import { useConfirm } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { CheckboxOption, InfoNote, SwitchRow } from "@/components/ui/form-field";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusChip } from "@/components/ui/status-chip";
import { PORTAL_NAME } from "@/lib/brand";
import { calendarsQuery, googleAccountQuery, saveGoogleSettings } from "@/lib/calendar/data";
import {
  GOOGLE_RESULT_TEXT,
  googleColor,
  type GoogleAccount,
  type GoogleCalendarInfo,
} from "@/lib/calendar/google";
import {
  disconnectGoogleCalendar,
  getGoogleCalendarConfig,
  startGoogleCalendarConnect,
  syncGoogleCalendarNow,
} from "@/lib/calendar/google.functions";
import { CALL_PROVIDER_LABEL, calColor, calErrorText } from "@/lib/calendar/logic";
import { CALL_ACCOUNTS, type ExternalProvider } from "@/lib/calendar/call-accounts";
import { CALENDAR_URL } from "@/lib/nav-sections";
import { useTaskClock } from "@/lib/tasks/data";
import { formatMoment } from "@/lib/tasks/logic";

type Draft = Pick<
  GoogleAccount,
  | "import_enabled"
  | "import_calendar_ids"
  | "export_enabled"
  | "export_target"
  | "export_personal"
  | "export_invites"
  | "export_shared"
>;

const draftOf = (a: GoogleAccount): Draft => ({
  import_enabled: a.import_enabled,
  import_calendar_ids: a.import_calendar_ids,
  export_enabled: a.export_enabled,
  export_target: a.export_target,
  export_personal: a.export_personal,
  export_invites: a.export_invites,
  export_shared: a.export_shared,
});

const sameDraft = (a: Draft, b: Draft) =>
  JSON.stringify({
    ...a,
    import_calendar_ids: [...a.import_calendar_ids].sort(),
    export_shared: [...a.export_shared].sort(),
  }) ===
  JSON.stringify({
    ...b,
    import_calendar_ids: [...b.import_calendar_ids].sort(),
    export_shared: [...b.export_shared].sort(),
  });

const toggle = (list: string[], id: string, on: boolean) =>
  on ? [...new Set([...list, id])] : list.filter((x) => x !== id);

export function CalendarIntegrationPage({
  result,
  callResult,
  clearResult,
}: {
  result: string | null;
  /** Итог входа Zoom или Телемоста. */
  callResult: { provider: ExternalProvider; result: string } | null;
  clearResult: () => void;
}) {
  const qc = useQueryClient();
  const config = useQuery({
    queryKey: ["cal", "google", "config"],
    queryFn: () => getGoogleCalendarConfig(),
    staleTime: 5 * 60_000,
  });
  const account = useQuery({
    ...googleAccountQuery,
    // Пока идёт синхронизация — следим за итогом.
    refetchInterval: (q) => (q.state.data?.syncing ? 5_000 : 60_000),
  });

  // Итог входа — сообщением (один раз), адрес очищаем.
  const callProvider = callResult?.provider ?? null;
  const callProviderResult = callResult?.result ?? null;
  const shown = useRef<string | null>(null);
  useEffect(() => {
    const value = result ?? callProviderResult;
    if (!value || shown.current === value) return;
    shown.current = value;
    const texts = callProvider ? CALL_ACCOUNTS[callProvider].resultText : GOOGLE_RESULT_TEXT;
    const text = texts[value] ?? texts.failed;
    if (value === "ok") toast.success(text);
    else toast.error(text);
    void qc.invalidateQueries({ queryKey: ["cal", callProvider ?? "google"] });
    clearResult();
  }, [result, callProvider, callProviderResult, clearResult, qc]);

  const [connecting, setConnecting] = useState(false);
  const connect = async () => {
    setConnecting(true);
    try {
      const { url } = await startGoogleCalendarConnect();
      window.location.href = url;
    } catch (e) {
      toast.error(calErrorText(e));
      setConnecting(false);
    }
  };

  const enabled = config.data?.enabled ?? false;
  const loading = config.isPending || account.isPending;

  return (
    <AdminShell
      title="Интеграция календаря"
      actions={
        <Button variant="outline" asChild>
          <Link to={CALENDAR_URL}>
            <ArrowLeft className="size-4" /> К календарю
          </Link>
        </Button>
      }
    >
      <div className="mx-auto max-w-3xl space-y-4">
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Интеграции</CardTitle>
            <CardDescription>
              Google Календарь — события видны и там, и в {PORTAL_NAME}. Zoom и Телемост — звонок в
              событии можно проводить в вашем аккаунте. Подключения личные: их видите только вы.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {loading ? (
              <Skeleton className="h-20" />
            ) : (
              <GoogleRow
                account={account.data ?? null}
                enabled={enabled}
                connecting={connecting}
                onConnect={() => void connect()}
              />
            )}
            <CallAccountRow provider="zoom" />
            <CallAccountRow provider="telemost" />
          </CardContent>
        </Card>

        {!loading && account.data && <GoogleSettings account={account.data} />}
      </div>
    </AdminShell>
  );
}

/** Логотип Google Календаря (`public/logos/google-calendar.png`). */
function GoogleMark() {
  return (
    <img
      src="/logos/google-calendar.png"
      alt=""
      aria-hidden
      width={40}
      height={40}
      className="size-10 shrink-0 select-none object-contain"
      draggable={false}
    />
  );
}

function GoogleRow({
  account,
  enabled,
  connecting,
  onConnect,
}: {
  account: GoogleAccount | null;
  enabled: boolean;
  connecting: boolean;
  onConnect: () => void;
}) {
  const qc = useQueryClient();
  const { tz } = useTaskClock();
  const [syncing, setSyncing] = useState(false);
  const [disconnect, setDisconnect] = useState(false);

  const syncNow = async () => {
    setSyncing(true);
    try {
      await syncGoogleCalendarNow();
      toast.success("Синхронизация запущена");
      void qc.invalidateQueries({ queryKey: ["cal", "google"] });
    } catch (e) {
      toast.error(calErrorText(e));
    } finally {
      setSyncing(false);
    }
  };

  let status: ReactNode = null;
  if (account?.status === "revoked")
    status = <StatusChip tone="negative">Нужно переподключить</StatusChip>;
  else if (account?.status === "error") status = <StatusChip tone="warning">Ошибка</StatusChip>;
  else if (account?.syncing) status = <StatusChip tone="info">Синхронизация…</StatusChip>;
  else if (account) status = <StatusChip tone="positive">Подключён</StatusChip>;

  return (
    <div className="space-y-3 rounded-lg border p-3 sm:p-4">
      <div className="flex flex-wrap items-center gap-3">
        <GoogleMark />
        <div className="min-w-0 flex-1 max-sm:basis-[calc(100%-4rem)]">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold">Google Календарь</span>
            {status}
          </div>
          <p className="text-xs break-words text-muted-foreground">
            {account
              ? (account.google_email ?? "Аккаунт Google")
              : "События из Google — в портале, события портала — в Google."}
          </p>
        </div>
        {!account ? (
          <Button disabled={!enabled || connecting} onClick={onConnect}>
            {connecting ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />}
            Подключить
          </Button>
        ) : (
          <div className="flex flex-wrap gap-2">
            {account.status === "revoked" ? (
              <Button disabled={!enabled || connecting} onClick={onConnect}>
                {connecting && <Loader2 className="size-4 animate-spin" />} Переподключить
              </Button>
            ) : (
              <Button
                variant="outline"
                disabled={!enabled || syncing}
                onClick={() => void syncNow()}
              >
                <RefreshCw className={syncing ? "size-4 animate-spin" : "size-4"} />
                Синхронизировать
              </Button>
            )}
            <Button variant="ghost" onClick={() => setDisconnect(true)}>
              Отключить
            </Button>
          </div>
        )}
      </div>
      {!enabled && (
        <InfoNote variant="warning">
          Интеграция с Google ещё не настроена на сервере портала — обратитесь к администратору
          портала.
        </InfoNote>
      )}
      {account && (
        <div className="grid gap-1 text-xs text-muted-foreground sm:grid-cols-2">
          <span>
            Из Google:{" "}
            {account.import_enabled
              ? `${account.imported_count} событий · ${account.last_import_at ? formatMoment(account.last_import_at, tz) : "ещё не было"}`
              : "выключено"}
          </span>
          <span>
            В Google:{" "}
            {account.export_enabled
              ? `${account.exported_count} событий · ${account.last_export_at ? formatMoment(account.last_export_at, tz) : "ещё не было"}`
              : "выключено"}
          </span>
        </div>
      )}
      {account?.last_error && account.status !== "ok" && (
        <InfoNote variant="warning">{account.last_error}</InfoNote>
      )}
      <DisconnectDialog open={disconnect} onClose={() => setDisconnect(false)} account={account} />
    </div>
  );
}

/** Zoom или Телемост: подключить заранее, переподключить, отключить. */
function CallAccountRow({ provider }: { provider: ExternalProvider }) {
  const service = CALL_ACCOUNTS[provider];
  const label = CALL_PROVIDER_LABEL[provider];
  const qc = useQueryClient();
  const config = useQuery(service.config);
  const { data: account, isPending } = useQuery(service.account);
  const { confirm, confirmDialog } = useConfirm();
  const [busy, setBusy] = useState(false);
  if (isPending || config.isPending) return <Skeleton className="h-20" />;
  const enabled = config.data?.enabled ?? false;
  const revoked = account?.status === "revoked";

  const connect = async () => {
    setBusy(true);
    try {
      const { url } = await service.start(false);
      window.location.href = url;
    } catch (e) {
      toast.error(calErrorText(e));
      setBusy(false);
    }
  };
  const disconnect = async () => {
    const ok = await confirm({
      title: `Отключить ${label}?`,
      description: account?.upcoming
        ? `Звонки в событиях (${account.upcoming}) останутся: ${service.keepsAfterDisconnect}.`
        : `В новых событиях ${label} можно будет выбрать после повторного подключения.`,
      confirmLabel: "Отключить",
    });
    if (!ok) return;
    setBusy(true);
    try {
      await service.disconnect();
      toast.success(`${label} отключён`);
      void qc.invalidateQueries({ queryKey: ["cal"] });
    } catch (e) {
      toast.error(calErrorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3 rounded-lg border p-3 sm:p-4">
      <div className="flex flex-wrap items-center gap-3">
        <CallProviderIcon provider={provider} className="size-10" />
        <div className="min-w-0 flex-1 max-sm:basis-[calc(100%-4rem)]">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold">{label}</span>
            {account && (
              <StatusChip tone={revoked ? "negative" : "positive"}>
                {revoked ? "Нужно переподключить" : "Подключён"}
              </StatusChip>
            )}
          </div>
          <p className="text-xs break-words text-muted-foreground">
            {account ? (account.email ?? "Аккаунт подключён") : service.about}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {(!account || revoked) && (
            <Button disabled={!enabled || busy} onClick={() => void connect()}>
              {busy ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                !account && <Plus className="size-4" />
              )}
              {account ? "Переподключить" : "Подключить"}
            </Button>
          )}
          {account && (
            <Button variant="ghost" disabled={busy} onClick={() => void disconnect()}>
              Отключить
            </Button>
          )}
        </div>
      </div>
      {!enabled && (
        <InfoNote variant="warning">
          {label} ещё не настроен на сервере портала — обратитесь к администратору портала.
        </InfoNote>
      )}
      {confirmDialog}
    </div>
  );
}

function DisconnectDialog({
  open,
  onClose,
  account,
}: {
  open: boolean;
  onClose: () => void;
  account: GoogleAccount | null;
}) {
  const qc = useQueryClient();
  const [remove, setRemove] = useState(true);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      await disconnectGoogleCalendar({ data: { removeExported: remove } });
      toast.success("Google Календарь отключён");
      void qc.invalidateQueries({ queryKey: ["cal"] });
      onClose();
    } catch (e) {
      toast.error(calErrorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Отключить Google Календарь?</DialogTitle>
          <DialogDescription>
            События Google пропадут из портала, портал перестанет передавать события в Google.
          </DialogDescription>
        </DialogHeader>
        {!!account?.exported_count && (
          <CheckboxOption checked={remove} onCheckedChange={setRemove}>
            Убрать из Google события, перенесённые из портала ({account.exported_count})
          </CheckboxOption>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            Отмена
          </Button>
          <Button variant="destructive" disabled={busy} onClick={() => void run()}>
            {busy && <Loader2 className="size-4 animate-spin" />} Отключить
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function GoogleSettings({ account }: { account: GoogleAccount }) {
  const qc = useQueryClient();
  const { data: calendars = [] } = useQuery(calendarsQuery);
  const shared = calendars.filter((c) => c.kind === "shared");
  const base = useMemo(() => draftOf(account), [account]);
  const [draft, setDraft] = useState<Draft>(base);
  const [saving, setSaving] = useState(false);
  // Пришли новые данные с сервера, а правок нет — показываем их.
  const [touched, setTouched] = useState(false);
  useEffect(() => {
    if (!touched) setDraft(base);
  }, [base, touched]);

  const set = (patch: Partial<Draft>) => {
    setTouched(true);
    setDraft((d) => ({ ...d, ...patch }));
  };
  const changed = !sameDraft(draft, base);
  const googleCals = account.google_calendars.filter((c) => !c.own);

  const save = async () => {
    setSaving(true);
    try {
      await saveGoogleSettings(qc, draft);
      setTouched(false);
      toast.success("Сохранено. Синхронизация — в течение минуты");
    } catch (e) {
      toast.error(calErrorText(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">Что синхронизировать</CardTitle>
        <CardDescription>
          Выберите направления и календари. Изменения вступают в силу после «Сохранить».
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="space-y-3">
          <SwitchRow
            title="Из Google в портал"
            hint="События Google видны на сетке портала — только вам. Править их — в Google."
            checked={draft.import_enabled}
            onCheckedChange={(v) => set({ import_enabled: v })}
          />
          {draft.import_enabled && (
            <div className="space-y-2 pl-1">
              <p className="text-sm font-medium">Календари Google</p>
              {googleCals.length === 0 ? (
                <InfoNote>Список календарей появится после первой синхронизации.</InfoNote>
              ) : (
                googleCals.map((c) => (
                  <GoogleCalendarOption
                    key={c.id}
                    c={c}
                    checked={draft.import_calendar_ids.includes(c.id)}
                    onChange={(on) =>
                      set({ import_calendar_ids: toggle(draft.import_calendar_ids, c.id, on) })
                    }
                  />
                ))
              )}
            </div>
          )}
        </div>

        <div className="space-y-3">
          <SwitchRow
            title="Из портала в Google"
            hint="События портала появятся в Google Календаре и в его напоминаниях на телефоне. Изменения и отмены переносятся сами."
            checked={draft.export_enabled}
            onCheckedChange={(v) => set({ export_enabled: v })}
          />
          {draft.export_enabled && (
            <div className="space-y-4 pl-1">
              <div className="space-y-2">
                <p className="text-sm font-medium">Куда в Google</p>
                <RadioGroup
                  value={draft.export_target}
                  onValueChange={(v) => set({ export_target: v as Draft["export_target"] })}
                  className="gap-2"
                >
                  <RadioRow
                    value="own"
                    title={`Отдельный календарь «${PORTAL_NAME}» (рекомендуем)`}
                    hint="Портал создаст его в Google сам: события портала можно скрыть или показать одной галочкой."
                  />
                  <RadioRow
                    value="primary"
                    title="Основной календарь Google"
                    hint={account.google_email ?? undefined}
                  />
                </RadioGroup>
              </div>
              <div className="space-y-2">
                <p className="text-sm font-medium">Что переносить</p>
                <CheckboxOption
                  checked={draft.export_personal}
                  onCheckedChange={(v) => set({ export_personal: v })}
                >
                  События моего календаря
                </CheckboxOption>
                <CheckboxOption
                  checked={draft.export_invites}
                  onCheckedChange={(v) => set({ export_invites: v })}
                >
                  Встречи, куда меня пригласили (кроме отклонённых)
                </CheckboxOption>
                {shared.length > 0 && (
                  <>
                    <p className="pt-2 text-xs text-muted-foreground">Общие календари</p>
                    {shared.map((c) => (
                      <label key={c.id} className="flex cursor-pointer items-center gap-2 text-sm">
                        <Checkbox
                          checked={draft.export_shared.includes(c.id)}
                          onCheckedChange={(v) =>
                            set({ export_shared: toggle(draft.export_shared, c.id, v === true) })
                          }
                        />
                        <span
                          aria-hidden
                          className="size-2.5 shrink-0 rounded-full"
                          style={{ background: calColor(c.color) }}
                        />
                        <span className="min-w-0 truncate">{c.name}</span>
                      </label>
                    ))}
                  </>
                )}
              </div>
            </div>
          )}
        </div>

        {(draft.import_enabled || draft.export_enabled) && (
          <InfoNote>
            Из Google события подтягиваются раз в 5 минут, в Google уходят через несколько секунд
            после изменения. События, перенесённые из портала, обратно не загружаются — дублей не
            будет.
          </InfoNote>
        )}

        <div className="flex justify-end gap-2">
          {changed && (
            <Button
              variant="outline"
              disabled={saving}
              onClick={() => {
                setTouched(false);
                setDraft(base);
              }}
            >
              Отменить
            </Button>
          )}
          <Button disabled={!changed || saving} onClick={() => void save()}>
            {saving && <Loader2 className="size-4 animate-spin" />} Сохранить
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function GoogleCalendarOption({
  c,
  checked,
  onChange,
}: {
  c: GoogleCalendarInfo;
  checked: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-center gap-2 text-sm">
      <Checkbox checked={checked} onCheckedChange={(v) => onChange(v === true)} />
      <span
        aria-hidden
        className="size-2.5 shrink-0 rounded-full"
        style={{ background: googleColor(c.color) }}
      />
      <span className="min-w-0 truncate">{c.name}</span>
      {c.primary && <span className="text-xs text-muted-foreground">· основной</span>}
    </label>
  );
}

function RadioRow({ value, title, hint }: { value: string; title: string; hint?: string }) {
  const id = `google-target-${value}`;
  return (
    <label htmlFor={id} className="flex cursor-pointer items-start gap-2 text-sm">
      <RadioGroupItem id={id} value={value} className="mt-0.5" />
      <span className="min-w-0">
        <span className="block">{title}</span>
        {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
      </span>
    </label>
  );
}

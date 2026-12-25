/**
 * Окно события календаря: создать или изменить (TASKS_CHATS_PLAN.md, этап
 * 2, раздел 4 брифа). Повторение серии правится «только это» (отдельное
 * событие) или «все» (время серии сдвигается на столько же). Проверки
 * прав — у базы (db/migrations/2026-11-08_zzzzzzzzzzz_calendar.sql).
 */
import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, Loader2, Plus, Trash2, X } from "lucide-react";
import { toast } from "sonner";

import { CallProviderPicker } from "@/components/calendar/call-provider";
import { useConfirm } from "@/components/confirm-dialog";
import { ColorGrid } from "@/components/color-grid";
import { DescriptionField } from "@/components/description-field";
import { PeopleField } from "@/components/tasks/task-bits";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogForm,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FormField, InfoNote, SwitchRow } from "@/components/ui/form-field";
import { fieldTriggerClass } from "@/components/ui/field-styles";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useStaffProfile } from "@/hooks/use-staff-profile";
import { calendarsQuery, deleteEvent, saveEvent, saveOccurrence } from "@/lib/calendar/data";
import {
  calColor,
  calErrorText,
  durationLabel,
  durationOptions,
  eventColorOf,
  formWhenText,
  eventToForm,
  formPayload,
  formProblem,
  FREQ_OPTIONS,
  normalizeMonthdays,
  newEventForm,
  REMINDERS_ALL_DAY,
  REMINDERS_TIMED,
  reminderLabel,
  WEEKDAYS,
  WORKDAYS_OPTION,
  type EventForm,
} from "@/lib/calendar/logic";
import type { CalEvent, RRuleFreq } from "@/lib/calendar/types";
import { CALL_ACCOUNTS, eventMeeting } from "@/lib/calendar/call-accounts";
import { useChatCallsEnabled } from "@/lib/chats/calls-config";
import { usePeople } from "@/lib/chats/people";
import { absenceOn, absenceText } from "@/lib/people-calendar";
import { useAbsences, useTodayISO } from "@/lib/people-calendar-data";
import { useTaskClock } from "@/lib/tasks/data";
import { cn } from "@/lib/utils";

export type EventDraft =
  | {
      mode: "new";
      calendarId?: string;
      pick?: { day: string; time?: string; endDay?: string; endTime?: string; allDay?: boolean };
    }
  | { mode: "edit"; event: CalEvent; scope: "one" | "all" };

const TIPS = {
  calendar:
    "Кто увидит событие: личный календарь — только вы и участники, общий — все, кому он открыт.",
  attendees:
    "Им придёт приглашение «Приду / Не приду» и напоминания. Встреча будет и в их календаре.",
  reminders: "Придут уведомлением в портале и пушем. Участник может поменять свои.",
  video:
    "Видеовстреча: у события появится кнопка «Подключиться» — у вас и у приглашённых. LadyFitPro открывается в портале, Zoom и Телемост — в своём приложении или в браузере.",
  color: "Каким цветом событие видно в календаре. По умолчанию — цвет календаря.",
};

// Редактор описания (TipTap) — отдельным чанком, грузится с окном события.

export function EventFormDialog({
  draft,
  onClose,
  onSaved,
}: {
  draft: EventDraft | null;
  onClose: () => void;
  onSaved?: (id: string, calendarId: string) => void;
}) {
  return (
    <Dialog open={!!draft} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex flex-col gap-0 p-0 sm:max-w-xl">
        {draft && (
          <EventFormBody
            key={draft.mode === "new" ? "new" : `${draft.event.id}:${draft.scope}`}
            draft={draft}
            onClose={onClose}
            onSaved={onSaved}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function EventFormBody({
  draft,
  onClose,
  onSaved,
}: {
  draft: EventDraft;
  onClose: () => void;
  onSaved?: (id: string, calendarId: string) => void;
}) {
  const qc = useQueryClient();
  const { tz } = useTaskClock();
  const { data: me } = useStaffProfile();
  const { data: calendars = [] } = useQuery(calendarsQuery);
  const callsEnabled = useChatCallsEnabled();
  const editing = draft.mode === "edit" ? draft.event : null;
  const scope = draft.mode === "edit" ? draft.scope : null;
  const organizer = editing?.organizer_id ?? me?.id ?? null;
  const personal = calendars.find((c) => c.kind === "personal");
  const writable = calendars.filter((c) => c.level === "edit" || c.level === "manage");

  const [f, setF] = useState<EventForm>(() => {
    if (editing) {
      const form = eventToForm(editing, tz);
      return { ...form, attendees: form.attendees.filter((id) => id !== editing.organizer_id) };
    }
    const calId =
      (draft.mode === "new" && draft.calendarId && writable.some((c) => c.id === draft.calendarId)
        ? draft.calendarId
        : personal?.id) ?? "";
    return newEventForm(calId, tz, new Date(), draft.mode === "new" ? draft.pick : undefined);
  });
  const [busy, setBusy] = useState(false);
  // Что не так в форме — под своим полем, а не всплывающим сообщением.
  const [problem, setProblem] = useState<string | null>(null);
  const set = (patch: Partial<EventForm>) => {
    setProblem(null);
    setF((x) => {
      const next = { ...x, ...patch };
      // Числа месяца ещё не выбирали — следуют за датой начала.
      if (patch.dayFrom && x.freq !== "monthly" && !patch.monthdays)
        next.monthdays = [Number(patch.dayFrom.slice(8, 10))];
      return next;
    });
  };
  const titleProblem = problem === "Напишите название" ? problem : null;
  const repeatProblem =
    problem === "Выберите дни недели" ||
    problem === "Выберите числа месяца" ||
    problem === "Повтор заканчивается раньше начала"
      ? problem
      : null;
  const timeProblem = problem && !titleProblem && !repeatProblem ? problem : null;
  // Серия целиком — с повтором; одно повторение и отдельное событие серии — без.
  const recurrenceShown = !editing || (!editing.series_id && scope !== "one");
  const calendarLocked = !!editing?.series_id || scope === "one";
  const currentCal = calendars.find((c) => c.id === f.calendarId);
  const calOptions = useMemo(() => {
    const list = [...writable];
    if (currentCal && !list.some((c) => c.id === currentCal.id)) list.unshift(currentCal);
    if (editing && !currentCal) {
      list.unshift({
        id: editing.calendar.id,
        kind: editing.calendar.kind,
        name: editing.calendar.name,
        color: editing.calendar.color,
        description: null,
        owner_id: null,
        level: "view",
      });
    }
    return list;
  }, [writable, currentCal, editing]);

  const submit = async () => {
    const found = formProblem(f, tz);
    if (found) {
      setProblem(found);
      return;
    }
    setBusy(true);
    try {
      let id: string;
      if (!editing) {
        id = await saveEvent(qc, null, formPayload(f, tz));
        toast.success(
          f.attendees.length ? "Встреча создана, приглашения отправлены" : "Событие создано",
        );
      } else if (editing.rrule && scope === "one") {
        const p = formPayload(f, tz);
        delete p.rrule;
        delete p.calendar_id;
        id = await saveOccurrence(qc, editing.id, editing.occ_start, p);
        toast.success("Это повторение изменено");
      } else if (editing.rrule) {
        id = await saveEvent(
          qc,
          editing.id,
          formPayload(f, tz, {
            occStart: editing.occ_start,
            occEnd: editing.occ_end,
            seriesStart: editing.starts_at,
            seriesEnd: editing.ends_at,
          }),
        );
        toast.success("Все повторения изменены");
      } else {
        const p = formPayload(f, tz);
        if (editing.series_id) {
          delete p.rrule;
          delete p.calendar_id;
        }
        id = await saveEvent(qc, editing.id, p);
        toast.success("Сохранено");
      }
      if (f.video && f.callProvider !== "meet") {
        // Ссылка на встречу — сразу; не вышло — причина будет в карточке события.
        const service = CALL_ACCOUNTS[f.callProvider];
        const { url } = await service.sync(id).catch(() => ({ url: null }));
        if (!url)
          toast.warning(
            `Встреча в ${service.where} пока не создана — подробности в карточке события`,
          );
        void qc.invalidateQueries({ queryKey: ["cal", "event"] });
      }
      onSaved?.(id, f.calendarId);
      onClose();
    } catch (e) {
      toast.error(calErrorText(e));
    } finally {
      setBusy(false);
    }
  };

  // «Удалить» — и при правке (в карточке события — такая же кнопка).
  const { confirm, confirmDialog } = useConfirm();
  const remove = async () => {
    if (!editing) return;
    const one = !!editing.rrule && scope === "one";
    const ok = await confirm({
      title: one
        ? `Удалить это повторение «${editing.title}»?`
        : editing.rrule
          ? `Удалить «${editing.title}» со всеми повторениями?`
          : `Удалить «${editing.title}»?`,
      description:
        editing.attendees.length > 1 ? "Участники получат уведомление об отмене." : undefined,
      confirmLabel: "Удалить",
    });
    if (!ok) return;
    setBusy(true);
    try {
      await deleteEvent(qc, editing.id, one ? editing.occ_start : null);
      toast.success(one ? "Это повторение отменено" : "Удалено");
      onClose();
    } catch (e) {
      toast.error(calErrorText(e));
    } finally {
      setBusy(false);
    }
  };

  const title = !editing
    ? "Новое событие"
    : editing.rrule && scope === "one"
      ? "Это повторение"
      : editing.rrule
        ? "Все повторения"
        : "Событие";

  return (
    <>
      <DialogForm onSubmit={submit}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {editing?.rrule && scope === "all"
              ? "Смена времени или повтора сбросит изменённые и отменённые отдельно повторения."
              : "Встреча, планёрка, акция или напоминание себе."}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-4">
          <FormField label="Название" required htmlFor="cal-title" error={titleProblem}>
            <Input
              id="cal-title"
              autoFocus={!editing}
              maxLength={200}
              value={f.title}
              placeholder="Например: Планёрка отдела маркетинга"
              onChange={(e) => set({ title: e.target.value })}
            />
          </FormField>

          <div className="flex items-start gap-3">
            <FormField label="Календарь" required tip={TIPS.calendar} className="min-w-0 flex-1">
              <Select
                value={f.calendarId}
                disabled={calendarLocked}
                onValueChange={(v) => set({ calendarId: v })}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Календарь" />
                </SelectTrigger>
                <SelectContent>
                  {calOptions.map((c) => (
                    <SelectItem key={c.id} value={c.id} disabled={c.level === "view"}>
                      <span className="inline-flex items-center gap-2">
                        <span
                          className="size-2.5 shrink-0 rounded-full"
                          style={{ backgroundColor: calColor(c.color) }}
                        />
                        {c.name}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </FormField>
            <FormField label="Цвет" htmlFor={null} tip={TIPS.color} className="shrink-0">
              <ColorPicker
                value={f.color}
                calendarColor={currentCal?.color ?? editing?.calendar.color}
                onChange={(color) => set({ color })}
              />
            </FormField>
          </div>

          <FormField label="Срок" required htmlFor={null} error={timeProblem}>
            <WhenField f={f} tz={tz} set={set} />
          </FormField>

          {recurrenceShown && (
            <div className="space-y-3">
              <FormField label="Повтор" error={repeatProblem}>
                <SegmentedControl
                  aria-label="Повтор"
                  fullWidth
                  value={f.freq}
                  onChange={(v) => set({ freq: v as RRuleFreq | "none" })}
                  options={
                    // «По рабочим дням» больше не предлагаем — только у старого события с ним.
                    f.freq === "workdays"
                      ? [...FREQ_OPTIONS.slice(0, 2), WORKDAYS_OPTION, ...FREQ_OPTIONS.slice(2)]
                      : FREQ_OPTIONS
                  }
                />
              </FormField>
              {f.freq === "monthly" && (
                <div className="space-y-1.5">
                  <div className="grid grid-cols-7 gap-1.5" role="group" aria-label="Числа месяца">
                    {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => {
                      const on = f.monthdays.includes(d);
                      return (
                        <button
                          key={d}
                          type="button"
                          aria-pressed={on}
                          className={cn(
                            "h-9 rounded-full border text-sm font-medium tabular-nums transition-colors",
                            on
                              ? "border-primary bg-primary text-primary-foreground"
                              : "bg-background hover:bg-muted",
                          )}
                          onClick={() =>
                            set({
                              monthdays: normalizeMonthdays(
                                on ? f.monthdays.filter((x) => x !== d) : [...f.monthdays, d],
                              ),
                            })
                          }
                        >
                          {d}
                        </button>
                      );
                    })}
                  </div>
                  {f.monthdays.some((d) => d > 28) && (
                    <p className="text-xs text-muted-foreground">
                      Если в месяце нет такого числа — в последний день месяца.
                    </p>
                  )}
                </div>
              )}
              {f.freq === "weekly" && (
                <div className="flex flex-wrap gap-1.5" role="group" aria-label="Дни недели">
                  {WEEKDAYS.map((d, i) => {
                    const on = f.weekdays.includes(i + 1);
                    return (
                      <button
                        key={d}
                        type="button"
                        aria-pressed={on}
                        className={cn(
                          "size-9 rounded-full border text-sm font-medium transition-colors",
                          on
                            ? "border-primary bg-primary text-primary-foreground"
                            : "bg-background hover:bg-muted",
                        )}
                        onClick={() =>
                          set({
                            weekdays: on
                              ? f.weekdays.filter((x) => x !== i + 1)
                              : [...f.weekdays, i + 1],
                          })
                        }
                      >
                        {d}
                      </button>
                    );
                  })}
                </div>
              )}
              {f.freq !== "none" && (
                <div className="grid grid-cols-2 gap-3">
                  {f.freq !== "workdays" ? (
                    <FormField
                      label="Каждые"
                      htmlFor="cal-interval"
                      hint={intervalUnit(f.freq, f.interval)}
                    >
                      <Input
                        id="cal-interval"
                        type="number"
                        min={1}
                        max={99}
                        value={f.interval}
                        onChange={(e) =>
                          set({ interval: Math.max(1, Number(e.target.value) || 1) })
                        }
                      />
                    </FormField>
                  ) : (
                    <div />
                  )}
                  <FormField label="До" optional htmlFor="cal-until" hint="Пусто — без конца">
                    <Input
                      id="cal-until"
                      type="date"
                      value={f.until}
                      min={f.dayFrom}
                      onChange={(e) => set({ until: e.target.value })}
                    />
                  </FormField>
                </div>
              )}
            </div>
          )}

          <FormField label="Участники" htmlFor={null} tip={TIPS.attendees}>
            <div className="space-y-2">
              {organizer && (
                <p className="text-xs text-muted-foreground">
                  Организатор — {organizer === me?.id ? "вы" : <OrganizerName id={organizer} />}
                </p>
              )}
              <PeopleField
                reach="meet"
                title="Кого пригласить"
                value={f.attendees}
                exclude={organizer ? [organizer] : []}
                onChange={(attendees) => set({ attendees })}
                addLabel="Пригласить"
              />
              <AwayNote ids={f.attendees} from={f.dayFrom} to={f.allDay ? f.dayTo : f.dayFrom} />
            </div>
          </FormField>

          <div className="space-y-2">
            <SwitchRow
              title="Звонок"
              tip={TIPS.video}
              checked={f.video}
              onCheckedChange={(video) => set({ video })}
            />
            {f.video && (
              <CallProviderPicker
                value={f.callProvider}
                keep={
                  editing?.video && eventMeeting(editing)?.state !== "disconnected"
                    ? editing.call_provider
                    : null
                }
                meetEnabled={callsEnabled}
                onChange={(callProvider) => set({ callProvider })}
              />
            )}
          </div>

          <FormField label="Описание" optional htmlFor="cal-description">
            <DescriptionField
              id="cal-description"
              value={f.description}
              onChange={(description) => set({ description })}
            />
          </FormField>

          <FormField label="Напоминания" htmlFor={null} tip={TIPS.reminders}>
            <ReminderPicker
              value={f.reminders}
              allDay={f.allDay}
              onChange={(reminders) => set({ reminders })}
            />
          </FormField>
        </DialogBody>
        <DialogFooter>
          {editing?.can_delete && (
            <Button
              type="button"
              variant="ghost"
              className="text-destructive hover:text-destructive sm:mr-auto"
              disabled={busy}
              onClick={() => void remove()}
            >
              <Trash2 className="size-4" /> Удалить
            </Button>
          )}
          <Button variant="outline" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" disabled={busy}>
            {busy && <Loader2 className="size-4 animate-spin" />}
            {editing ? "Сохранить" : f.attendees.length ? "Пригласить" : "Создать"}
          </Button>
        </DialogFooter>
      </DialogForm>
      {confirmDialog}
    </>
  );
}

function OrganizerName({ id }: { id: string }) {
  const { name } = usePeople();
  return <>{name(id)}</>;
}

/** Кто из приглашённых не на месте в дни встречи. */
function AwayNote({ ids, from, to }: { ids: string[]; from: string; to: string }) {
  const { name } = usePeople();
  const list = useAbsences();
  const today = useTodayISO();
  if (!from) return null;
  const away = ids
    .map((id) => ({ id, a: absenceOn(list, id, from, to < from ? from : to) }))
    .filter((x) => x.a);
  if (away.length === 0) return null;
  return (
    <InfoNote variant="warning">
      {away.map((x, i) => (
        <span key={x.id}>
          {i > 0 && "; "}
          {name(x.id)} — {absenceText(x.a!, today)}
        </span>
      ))}
    </InfoNote>
  );
}

/** Напоминания: чипы и «Добавить». */
export function ReminderPicker({
  value,
  allDay,
  onChange,
  disabled = false,
}: {
  value: number[];
  allDay: boolean;
  onChange: (v: number[]) => void;
  disabled?: boolean;
}) {
  const options = (allDay ? REMINDERS_ALL_DAY : REMINDERS_TIMED).filter((m) => !value.includes(m));
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {[...value]
        .sort((a, b) => a - b)
        .map((m) => (
          <span
            key={m}
            className="inline-flex items-center gap-1 rounded-full border bg-background py-0.5 pr-1 pl-2.5 text-sm"
          >
            {reminderLabel(m, allDay)}
            {!disabled && (
              <button
                type="button"
                aria-label={`Убрать: ${reminderLabel(m, allDay)}`}
                className="tap-area relative rounded-full p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                onClick={() => onChange(value.filter((x) => x !== m))}
              >
                <X className="size-3.5" />
              </button>
            )}
          </span>
        ))}
      {value.length === 0 && <span className="text-sm text-muted-foreground">Без напоминаний</span>}
      {!disabled && value.length < 5 && options.length > 0 && (
        <Select value="" onValueChange={(v) => onChange([...value, Number(v)])}>
          <SelectTrigger
            aria-label="Добавить напоминание"
            fieldSize="sm"
            // Вид — как у «+ Добавить» людей и тегов (Button outline sm).
            className="w-auto gap-1.5 rounded-full bg-background px-3 font-medium hover:bg-accent"
          >
            <Plus className="size-4" />
            <span>Добавить</span>
          </SelectTrigger>
          <SelectContent>
            {options.map((m) => (
              <SelectItem key={m} value={String(m)}>
                {reminderLabel(m, allDay)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </div>
  );
}

function intervalUnit(freq: RRuleFreq | "none", n: number): string {
  const one = n % 10 === 1 && n % 100 !== 11;
  const few = [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100);
  const pick = (a: string, b: string, c: string) => (one ? a : few ? b : c);
  if (freq === "daily") return pick("день", "дня", "дней");
  if (freq === "weekly") return pick("неделю", "недели", "недель");
  if (freq === "monthly") return pick("месяц", "месяца", "месяцев");
  if (freq === "yearly") return pick("год", "года", "лет");
  return "";
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}
function addDaysSafe(day: string, n: number): string {
  const t = Date.parse(`${day}T00:00:00Z`);
  return Number.isNaN(t)
    ? day
    : new Date(t + Math.max(0, n) * 86_400_000).toISOString().slice(0, 10);
}
const pad2 = (n: number) => String(n).padStart(2, "0");
/** Время начала — шагом 15 минут; своё время старого события тоже в списке. */
function timeOptions(current: string): string[] {
  const list = Array.from(
    { length: 96 },
    (_, i) => `${pad2(Math.floor(i / 4))}:${pad2((i % 4) * 15)}`,
  );
  if (current && !list.includes(current)) list.push(current);
  return list.sort();
}

/**
 * «Срок» (решение владельца 2026-12-17): одно поле вместо начала и окончания.
 * Свёрнуто — «Вторник, 10 ноября · 11:00–12:00 (1 ч)»; по нажатию — дата,
 * время и длительность (шаг 15 минут, до 4 часов) или «Весь день» с датами.
 */
function WhenField({
  f,
  tz,
  set,
}: {
  f: EventForm;
  tz: string;
  set: (patch: Partial<EventForm>) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-md border border-input bg-field">
      <button
        type="button"
        aria-expanded={open}
        className="flex min-h-10 w-full items-center gap-2 px-3 py-2 text-left text-sm"
        onClick={() => setOpen((x) => !x)}
      >
        <span className="min-w-0 flex-1">{formWhenText(f, tz)}</span>
        <ChevronDown
          className={cn(
            "size-4 shrink-0 text-muted-foreground transition-transform",
            open && "rotate-180",
          )}
        />
      </button>
      {open && (
        <div className="space-y-3 border-t p-3">
          <SwitchRow
            title="Весь день"
            checked={f.allDay}
            onCheckedChange={(allDay) =>
              set({
                allDay,
                dayTo: f.dayTo < f.dayFrom ? f.dayFrom : f.dayTo,
                reminders: allDay
                  ? f.reminders.filter((m) => REMINDERS_ALL_DAY.includes(m)).length
                    ? f.reminders.filter((m) => REMINDERS_ALL_DAY.includes(m))
                    : [-540]
                  : f.reminders.filter((m) => REMINDERS_TIMED.includes(m)).length
                    ? f.reminders.filter((m) => REMINDERS_TIMED.includes(m))
                    : [15],
              })
            }
          />
          {f.allDay ? (
            <div className="grid grid-cols-2 gap-3">
              <FormField label="С" required htmlFor="cal-day-from">
                <Input
                  id="cal-day-from"
                  type="date"
                  value={f.dayFrom}
                  onChange={(e) => {
                    const dayFrom = e.target.value;
                    // Конец едет вслед за началом.
                    const shift = f.dayTo && f.dayFrom ? daysBetween(f.dayFrom, f.dayTo) : 0;
                    set({ dayFrom, dayTo: dayFrom ? addDaysSafe(dayFrom, shift) : f.dayTo });
                  }}
                />
              </FormField>
              <FormField label="По" required htmlFor="cal-day-to">
                <Input
                  id="cal-day-to"
                  type="date"
                  value={f.dayTo}
                  min={f.dayFrom}
                  onChange={(e) => set({ dayTo: e.target.value })}
                />
              </FormField>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_7rem_9rem]">
              <FormField label="Дата" required htmlFor="cal-day-from">
                <Input
                  id="cal-day-from"
                  type="date"
                  value={f.dayFrom}
                  onChange={(e) => set({ dayFrom: e.target.value, dayTo: e.target.value })}
                />
              </FormField>
              <div className="grid grid-cols-2 gap-3 sm:contents">
                <FormField label="Время" required htmlFor="cal-time-from">
                  <Select value={f.timeFrom} onValueChange={(timeFrom) => set({ timeFrom })}>
                    <SelectTrigger id="cal-time-from">
                      <SelectValue placeholder="Время" />
                    </SelectTrigger>
                    <SelectContent className="max-h-72">
                      {timeOptions(f.timeFrom).map((t) => (
                        <SelectItem key={t} value={t}>
                          {t}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </FormField>
                <FormField label="Длительность" required htmlFor="cal-duration">
                  <Select
                    value={String(f.duration)}
                    onValueChange={(v) => set({ duration: Number(v) })}
                  >
                    <SelectTrigger id="cal-duration">
                      <SelectValue placeholder="Длительность" />
                    </SelectTrigger>
                    <SelectContent className="max-h-72">
                      {durationOptions(f.duration).map((m) => (
                        <SelectItem key={m} value={String(m)}>
                          {durationLabel(m)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </FormField>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Цвет события: кнопка с кружком текущего цвета, по нажатию — палитра портала.
 * «По умолчанию» — цвет календаря.
 */
function ColorPicker({
  value,
  calendarColor,
  onChange,
}: {
  value: string | null;
  calendarColor?: string;
  onChange: (v: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const current = eventColorOf(value);
  const pick = (v: string | null) => {
    onChange(v);
    setOpen(false);
  };
  const dot = (hex: string) => (
    <span className="size-4 shrink-0 rounded-full" style={{ backgroundColor: hex }} />
  );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="Цвет события"
          className={cn(fieldTriggerClass, "w-auto max-w-44")}
        >
          <span className="flex min-w-0 items-center gap-2">
            {dot(current ? current.hex : calColor(calendarColor))}
            <span className="truncate">{current ? current.name : "По умолчанию"}</span>
          </span>
          <ChevronDown className="size-4 shrink-0 opacity-50" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 p-3">
        <ColorGrid value={value} clearLabel="Как у календаря" onChange={pick} />
      </PopoverContent>
    </Popover>
  );
}

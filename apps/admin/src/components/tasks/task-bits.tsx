/**
 * Мелкие части задач: статус, срок (красный — просрочен), срочность, человек
 * строкой, поле выбора людей (исполнитель, соисполнители, наблюдатели).
 */
import { useState, type ComponentType, type ReactNode } from "react";
import { AlertTriangle, CalendarOff, MessageSquare, Pencil, Plus, X } from "lucide-react";

import { MarkIcon } from "@/components/mark-icon";
import { PeopleDialog } from "@/components/people/people-dialog";
import { StaffAvatar } from "@/components/employee-photo";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { StatusChip } from "@/components/ui/status-chip";
import { usePeople } from "@/lib/chats/people";
import { absenceOn, absenceText, localISO } from "@/lib/people-calendar";
import { useAbsences, useTodayISO } from "@/lib/people-calendar-data";
import { PALETTE_TONES, paletteKeyOfHex } from "@/lib/palette";
import { formatDeadline, isOverdue, plural, STATUS_LABEL, STATUS_TONE } from "@/lib/tasks/logic";
import type { ProjectBrief, TaskRow, TaskStatus } from "@/lib/tasks/types";
import type { PickPerson } from "@/lib/people-pick";
import type { Reach } from "@/lib/people-reach";
import { cn } from "@/lib/utils";

/**
 * Карточка задачи — окно (task-card.tsx, решение владельца 2026-12-18):
 * слева разделы через линию (`TASK_SECTION` в контейнере с `divide-y`),
 * справа комментарии.
 */
/**
 * Рамка карточки задачи своей страницей `/tasks/1234`: белая плашка высотой
 * по экрану (шапка портала и поля рабочей области — за её пределами), чтобы
 * комментарии справа были на экране, как в окне задачи.
 */
export const TASK_PAGE_FRAME =
  "flex h-[calc(100dvh-8.5rem)] min-h-[32rem] flex-col overflow-hidden rounded-xl border bg-card shadow-xs";
/** Раздел внутри плашки основной колонки: отступы до и после линии. */
export const TASK_SECTION = "py-5 first:pt-0 last:pb-0 max-md:py-4";
/**
 * Поле карточки задачи (решение владельца 2026-12-17: вместо кнопок
 * «Изменить», «Написать», «+ Чек-лист» — поля с обводкой, нажатие сразу
 * открывает правку): описание, результат, «Добавить пункт», вложения.
 */
export const TASK_FIELD =
  "block w-full rounded-lg border border-input bg-field px-3 py-2 text-left text-sm transition-colors hover:border-foreground/30 focus-visible:border-ring focus-visible:bg-background focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none";

/**
 * «2 новых комментария» — в списках и на карточках досок, пока человек не
 * открыл задачу (решение владельца 2026-12-23). Число — `freshComments`.
 */
export function NewCommentsBadge({
  count,
  short,
  className,
}: {
  count: number;
  /** На узкой карточке доски: «2 новых» — целиком в строку со сроком не входит. */
  short?: boolean;
  className?: string;
}) {
  if (count <= 0) return null;
  const full = `${count} ${plural(count, "новый комментарий", "новых комментария", "новых комментариев")}`;
  return (
    <span
      title={full}
      className={cn(
        "inline-flex w-fit shrink-0 items-center gap-1 rounded-full bg-destructive/10 px-2 py-0.5 text-xs font-semibold whitespace-nowrap text-destructive",
        className,
      )}
    >
      <MessageSquare className="size-3.5 shrink-0" />
      {short ? `${count} ${plural(count, "новый", "новых", "новых")}` : full}
    </span>
  );
}

/** Подпись группы полей сбоку карточки («Сроки», «Люди», «Настройки»). */
export function TaskBlockTitle({ children }: { children: ReactNode }) {
  return <h3 className="text-xs font-semibold text-muted-foreground">{children}</h3>;
}

/**
 * Свойство задачи строкой «значок, подпись — значение» (решение владельца
 * 2026-12-18, компактно, по образцу ClickUp): в карточке — две колонки.
 */
export function PropRow({
  icon: Icon,
  label,
  required = false,
  missing = false,
  children,
}: {
  icon: ComponentType<{ className?: string }>;
  label: string;
  /** Обязательное поле шаблона — красная звёздочка у названия. */
  required?: boolean;
  /** Обязательное, но пустое — после попытки поставить задачу. */
  missing?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className="flex min-h-10 items-start gap-3 py-1 text-sm max-md:gap-2"
      data-missing={missing || undefined}
    >
      <div
        className={cn(
          "flex h-8 w-32 shrink-0 items-center gap-2 text-muted-foreground max-md:w-[8.25rem] max-md:gap-1.5",
          missing && "text-destructive",
        )}
      >
        <Icon className="size-4 shrink-0" />
        {/* Длинное название («Руководитель задачи») — в две строки. */}
        <span className="line-clamp-2 min-w-0 leading-4">
          {label}
          {required && <RequiredMark />}
        </span>
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex min-h-8 min-w-0 items-center">{children}</div>
        {missing && <p className="text-xs text-destructive">Заполните поле</p>}
      </div>
    </div>
  );
}

/** Красная звёздочка обязательного поля — у строк и разделов формы. */
export function RequiredMark() {
  return (
    <span className="ml-0.5 text-destructive" title="Обязательное поле">
      <span aria-hidden="true">*</span>
      <span className="sr-only"> (обязательное поле)</span>
    </span>
  );
}

export function TaskStatusChip({ status, className }: { status: TaskStatus; className?: string }) {
  return (
    <StatusChip tone={STATUS_TONE[status]} className={className}>
      {STATUS_LABEL[status]}
    </StatusChip>
  );
}

export function DeadlineText({
  task,
  tz,
  className,
}: {
  task: Pick<TaskRow, "deadline" | "status">;
  tz: string;
  className?: string;
}) {
  if (!task.deadline)
    return <span className={cn("text-muted-foreground", className)}>без срока</span>;
  const late = isOverdue(task);
  return (
    <span
      className={cn(late && "font-medium text-destructive", className)}
      title={late ? "Просрочена" : undefined}
    >
      {formatDeadline(task.deadline, tz)}
    </span>
  );
}

/** Проект задачи: иконка его цвета и название. */
export function ProjectTag({
  project,
  className,
}: {
  project: Pick<ProjectBrief, "title" | "color" | "icon">;
  className?: string;
}) {
  return (
    <span className={cn("inline-flex max-w-full min-w-0 items-center gap-1.5", className)}>
      <MarkIcon
        icon={project.icon}
        className="size-4 shrink-0"
        style={{ color: project.color ?? "var(--muted-foreground)" }}
      />
      <span className="truncate">{project.title}</span>
    </span>
  );
}

/**
 * Плашка проекта внизу карточки доски (решение владельца 2026-12-25): светлый
 * тон цвета проекта на всю ширину, иконка и название. «Мой план» и «Мои
 * поручения» — там рядом задачи разных проектов.
 */
export function ProjectPlate({
  project,
  className,
}: {
  project: Pick<ProjectBrief, "title" | "color" | "icon">;
  className?: string;
}) {
  const [background, color] = PALETTE_TONES[paletteKeyOfHex(project.color) ?? "gray"];
  return (
    <span
      title={`Проект: ${project.title}`}
      className={cn(
        "flex min-w-0 items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium",
        className,
      )}
      style={{ background, color }}
    >
      <MarkIcon icon={project.icon} className="size-4 shrink-0" />
      {/* Фон светлый и в тёмной теме — текст всегда тёмный. */}
      <span className="truncate text-[#1F2937]">{project.title}</span>
    </span>
  );
}

export function UrgentMark({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full bg-destructive/10 px-2 py-0.5 text-xs font-medium text-destructive",
        className,
      )}
    >
      <AlertTriangle className="size-3" /> Срочно
    </span>
  );
}

export function PersonLine({
  id,
  size = "sm",
  className,
  fallback,
}: {
  id: string | null | undefined;
  /** Имя того, кого нет в справочнике «Компании» (ещё без доступа). */
  fallback?: string;
  size?: "xs" | "sm";
  className?: string;
}) {
  const { name: nameOf, person } = usePeople();
  const name = (uid: string) => (fallback && !person(uid) ? fallback : nameOf(uid));
  if (!id) return <span className="text-muted-foreground">—</span>;
  return (
    <span className={cn("inline-flex max-w-full min-w-0 items-center gap-2", className)}>
      <StaffAvatar
        value={person(id)?.avatar_url ?? null}
        name={name(id)}
        className={size === "xs" ? "size-6 text-xs" : "size-7 text-xs"}
      />
      <span className="truncate" title={name(id)}>
        {name(id)}
      </span>
    </span>
  );
}

/** Выбор людей: чипы и «Добавить» — общее окно выбора (people-dialog.tsx). */
export function PeopleField({
  value,
  onChange,
  single = false,
  exclude = [],
  addLabel = "Добавить",
  disabled = false,
  id,
  people,
  loading,
  reach,
  title,
  lists,
}: {
  value: string[];
  onChange: (ids: string[]) => void;
  /** Свой список людей вместо справочника «Компании» (доступы, аналитика). */
  people?: PickPerson[];
  loading?: boolean;
  /** Для чего выбирают: только те, кому это можно (lib/people-reach.ts). */
  reach?: Reach;
  /** Заголовок окна: «Исполнители», «Участники». */
  title?: string;
  /** Свои списки и при своём списке кандидатов. */
  lists?: boolean;
  single?: boolean;
  exclude?: string[];
  addLabel?: string;
  disabled?: boolean;
  id?: string;
}) {
  const [open, setOpen] = useState(false);
  const { name } = usePeople();
  return (
    <div
      className={cn(
        "flex max-w-full min-w-0 items-center gap-1.5",
        // Один человек и карандаш «Сменить» — всегда одной строкой: имя с троеточием.
        !(single && value.length) && "flex-wrap",
      )}
    >
      {value.map((uid) => (
        <span
          key={uid}
          className="inline-flex h-8 max-w-full min-w-0 items-center gap-1 rounded-full border bg-background pr-1.5 pl-1 text-sm"
        >
          <PersonLine
            id={uid}
            size="xs"
            fallback={people?.find((p) => p.user_id === uid)?.full_name}
          />
          {!disabled && (
            <button
              type="button"
              aria-label={`Убрать: ${name(uid)}`}
              className="tap-area relative rounded-full p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              onClick={() => onChange(value.filter((x) => x !== uid))}
            >
              <X className="size-3.5" />
            </button>
          )}
        </span>
      ))}
      {!disabled && (
        <>
          {single && value.length ? (
            <Button
              id={id}
              variant="outline"
              size="icon-sm"
              title="Сменить"
              aria-label="Сменить"
              aria-haspopup="dialog"
              className="shrink-0"
              onClick={() => setOpen(true)}
            >
              <Pencil />
            </Button>
          ) : (
            <Button
              id={id}
              variant="outline"
              size="sm"
              aria-haspopup="dialog"
              onClick={() => setOpen(true)}
            >
              <Plus />
              {addLabel}
            </Button>
          )}
          <PeopleDialog
            open={open}
            onClose={() => setOpen(false)}
            title={title}
            value={value}
            exclude={exclude}
            people={people}
            lists={lists}
            loading={loading}
            reach={reach}
            single={single}
            onSubmit={(ids) => {
              setOpen(false);
              onChange(ids);
            }}
          />
        </>
      )}
    </div>
  );
}

/**
 * Чем отличаются «одна общая» и «отдельная каждому» — под переключателем: без
 * пояснения массовую задачу собственникам ставили одной общей, и первый, кто
 * её закрыл, закрывал её за всех.
 */
export function SeveralModeHint({ mode, count }: { mode: "shared" | "separate"; count: number }) {
  return (
    <p className="text-xs text-muted-foreground">
      {mode === "shared"
        ? "Одна задача на всех — например, для сотрудников одного отдела: первый в списке — исполнитель, остальные — соисполнители. Завершит один — задача закрыта для всех."
        : `Задач будет ${count} — у каждого своя: свой статус, срок и результат. Кто сделал, а кто нет, видно в «Моих поручениях» одной карточкой «сдали N из ${count}».`}
    </p>
  );
}

/**
 * Кто из выбранных людей не на месте с сегодня до срока (бриф 8.8: «при
 * постановке задачи видеть, кто в отпуске»).
 */
export function AbsentNote({
  ids,
  until,
  className,
}: {
  ids: string[];
  /** Срок задачи (ISO) — до какого дня смотреть; нет — только сегодня. */
  until?: string | null;
  className?: string;
}) {
  const { name } = usePeople();
  const today = useTodayISO();
  const list = useAbsences();
  const to = until ? localISO(new Date(until)) : today;
  const away = ids
    .map((id) => ({ id, a: absenceOn(list, id, today, to < today ? today : to) }))
    .filter((x) => x.a);
  if (away.length === 0) return null;
  return (
    <div
      className={cn(
        "flex items-start gap-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200",
        className,
      )}
    >
      <CalendarOff className="mt-0.5 size-4 shrink-0" />
      <span>
        {away.map((x, i) => (
          <span key={x.id}>
            {i > 0 && "; "}
            {name(x.id)} — {absenceText(x.a!, today)}
          </span>
        ))}
      </span>
    </div>
  );
}

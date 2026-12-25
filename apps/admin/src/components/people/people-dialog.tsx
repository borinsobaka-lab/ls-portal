/**
 * Окно выбора людей — одно на весь портал (решения владельца 2026-12-24).
 * Слева — откуда выбирать: все, свои списки, подразделения, роли; посередине —
 * поиск и люди; справа — кого выбрали: убрать лишних, сохранить списком. На
 * телефоне это три вкладки. Один человек (`single`) — нажали и готово.
 *
 * `reach` — для чего выбирают: окно показывает только тех, кому это можно
 * (роли и личные запреты, lib/people-reach.ts), решает всё равно база.
 * `people` — свой список кандидатов (доступы, «Академия», аналитика): правила
 * к нему не применяются. Поля форм — `PersonSelect` (people-picker.tsx),
 * `PeopleField` (tasks/task-bits.tsx), `PersonFilter`. Тренеры и
 * администраторы клуба — другой справочник (`trainers`), их выбирают
 * `StaffOption`.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Building2,
  Check,
  Info,
  ListChecks,
  Loader2,
  Pencil,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { toast } from "sonner";

import { useConfirm } from "@/components/confirm-dialog";
import { RoleDot } from "@/components/access/parts";
import { StaffAvatar } from "@/components/employee-photo";
import { PersonCardDialog } from "@/components/people/person-card";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SearchInput } from "@/components/ui/search-input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { usePeople } from "@/lib/chats/people";
import {
  companyRolesQuery,
  companyStructureQuery,
  isOnline,
  type CompanyRole,
} from "@/lib/company";
import {
  deletePeopleList,
  peopleListErrorText,
  peopleListsQuery,
  savePeopleList,
  type PeopleList,
} from "@/lib/people-lists";
import {
  filterRows,
  NO_UNIT,
  pickRows,
  roleOptions,
  unavailableOf,
  unitOptions,
  type PickPerson,
  type PickRow,
} from "@/lib/people-pick";
import { canReach, knownPerson, REACH_DENIED, REACH_NOTE, type Reach } from "@/lib/people-reach";
import { cn } from "@/lib/utils";

type Scope = { type: "all" } | { type: "unit" | "role" | "list"; id: string };

export type PeopleDialogProps = {
  title?: string;
  description?: ReactNode;
  /** Кто уже выбран. */
  value?: string[];
  onSubmit: (ids: string[]) => void;
  single?: boolean;
  /** Для чего выбирают; нет — все, кого человек знает (фильтры). */
  reach?: Reach;
  exclude?: string[];
  /** Свой список людей вместо справочника «Компании». */
  people?: PickPerson[];
  loading?: boolean;
  /** Свои списки людей; по умолчанию — когда выбирают из справочника. */
  lists?: boolean;
  submitLabel?: string;
  /** Идёт запись: кнопка и строки ждут. */
  busy?: boolean;
  /** Кого открываем (личный чат): у строки — индикатор. */
  busyId?: string | null;
  /** Строка над списком («Автор — кто опубликовал»). */
  before?: ReactNode;
};

export function PeopleDialog({
  open,
  onClose,
  ...props
}: PeopleDialogProps & { open: boolean; onClose: () => void }) {
  const changed = useRef(false);
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className={cn(
          "h-[92dvh] sm:h-[min(85dvh,44rem)]",
          props.single ? "sm:max-w-3xl" : "sm:max-w-3xl lg:max-w-5xl",
        )}
        aria-describedby={undefined}
        // Набрали людей и нажали мимо окна — выбор не теряется.
        onInteractOutside={(e) => changed.current && e.preventDefault()}
      >
        <PeopleDialogBody {...props} changed={changed} onClose={onClose} />
      </DialogContent>
    </Dialog>
  );
}

function PeopleDialogBody({
  title,
  description,
  value = [],
  onSubmit,
  single = false,
  reach,
  exclude,
  people: own,
  loading: ownLoading = false,
  lists: withLists = !own,
  submitLabel = "Выбрать",
  busy = false,
  busyId = null,
  before,
  changed,
  onClose,
}: PeopleDialogProps & { changed: React.RefObject<boolean>; onClose: () => void }) {
  const { people: company, byId, loading: companyLoading } = usePeople();
  const { data: units = [], isPending: unitsPending } = useQuery(companyStructureQuery);
  const { data: roles = [] } = useQuery(companyRolesQuery);
  const { data: lists = [] } = useQuery({ ...peopleListsQuery, enabled: withLists });
  const [selected, setSelectedState] = useState<string[]>(value);
  const [q, setQ] = useState("");
  const [scope, setScope] = useState<Scope>({ type: "all" });
  const [tab, setTab] = useState<"people" | "groups" | "selected">("people");
  const [cardOf, setCardOf] = useState<string | null>(null);

  // Окно открыли заново — правок ещё нет.
  useEffect(() => {
    changed.current = false;
  }, [changed]);
  const setSelected = (ids: string[]) => {
    changed.current = ids.join() !== value.join();
    setSelectedState(ids);
  };

  const rows = useMemo(
    () =>
      own
        ? pickRows(company, own)
        : pickRows(company.filter((p) => (reach ? canReach(p, reach) : knownPerson(p)))),
    [company, own, reach],
  );
  const restricted = !own && rows.length < company.length;
  const list = scope.type === "list" ? lists.find((l) => l.id === scope.id) : undefined;
  const role = scope.type === "role" ? roles.find((r) => r.id === scope.id) : undefined;
  const found = useMemo(
    () =>
      filterRows(rows, units, {
        query: q,
        unit: scope.type === "unit" ? scope.id : null,
        only: scope.type === "list" ? (list?.user_ids ?? []) : null,
        role: scope.type === "role" ? (role?.user_ids ?? []) : null,
        exclude,
      }),
    [rows, units, q, scope, list, role, exclude],
  );
  const visible = found.slice(0, 200);
  const chosen = useMemo(() => new Set(selected), [selected]);
  const denied = list ? unavailableOf(list.user_ids, rows, exclude) : [];
  const loading = own ? ownLoading : companyLoading;
  const rowById = useMemo(() => new Map(rows.map((r) => [r.user_id, r])), [rows]);
  const nameOf = (id: string) =>
    rowById.get(id)?.full_name ?? byId.get(id)?.full_name ?? "Бывший сотрудник";

  const toggle = (id: string) => {
    if (single) {
      onSubmit([id]);
      return;
    }
    const on = chosen.has(id);
    setSelected(on ? selected.filter((x) => x !== id) : [...selected, id]);
    // Нашли одного и выбрали — поиск очищается: следующего набирают сразу.
    if (!on && q && found.length === 1) setQ("");
  };
  const narrowed = scope.type !== "all" || q.trim().length > 1;
  const allOn = found.length > 0 && found.every((r) => chosen.has(r.user_id));
  const toggleAll = () => {
    const ids = found.map((r) => r.user_id);
    const inFound = new Set(ids);
    setSelected(
      allOn
        ? selected.filter((id) => !inFound.has(id))
        : [...selected, ...ids.filter((id) => !chosen.has(id))],
    );
  };
  const go = (next: Scope) => {
    setScope(next);
    setTab("people");
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{title ?? (single ? "Выберите сотрудника" : "Выберите людей")}</DialogTitle>
        {description && <DialogDescription>{description}</DialogDescription>}
      </DialogHeader>
      <div className="border-b px-4 py-2 sm:hidden">
        <SegmentedControl
          aria-label="Что показать"
          fullWidth
          value={tab}
          onChange={setTab}
          options={[
            { value: "people", label: "Люди" },
            { value: "groups", label: "Группы" },
            ...(single
              ? []
              : [
                  {
                    value: "selected" as const,
                    label: selected.length ? `Выбраны · ${selected.length}` : "Выбраны",
                  },
                ]),
          ]}
        />
      </div>
      <div className="flex min-h-0 flex-1">
        <ScopePane
          className={cn(tab !== "groups" && "max-sm:hidden")}
          scope={scope}
          onScope={go}
          rows={rows}
          exclude={exclude}
          units={units}
          unitsPending={unitsPending}
          roles={roles}
          lists={withLists ? lists : null}
          canCreate={!single}
        />
        <section
          aria-label="Люди"
          className={cn("flex min-w-0 flex-1 flex-col", tab !== "people" && "max-sm:hidden")}
        >
          <div className="space-y-2 border-b px-4 py-3">
            <SearchInput
              value={q}
              onChange={setQ}
              placeholder="Имя, должность, отдел, город"
              autoFocus
              onKeyDown={(e) => {
                if (e.key !== "Enter") return;
                e.preventDefault();
                if (found.length === 1 && !busyId && !busy) toggle(found[0].user_id);
              }}
            />
            {scope.type === "unit" && (
              <ScopeLine
                icon={Building2}
                name={
                  scope.id === NO_UNIT
                    ? "Без подразделения"
                    : (units.find((u) => u.id === scope.id)?.name ?? "")
                }
                onReset={() => setScope({ type: "all" })}
              />
            )}
            {role && (
              <ScopeLine
                icon={ShieldCheck}
                name={role.name}
                onReset={() => setScope({ type: "all" })}
              />
            )}
            {list && (
              <ListLine
                key={list.id}
                list={list}
                onReset={() => setScope({ type: "all" })}
                selected={single ? null : selected}
              />
            )}
            {!single && narrowed && found.length > 0 && (
              <button
                type="button"
                role="checkbox"
                aria-checked={allOn}
                className="flex w-full items-center gap-2 rounded-md px-1 py-1 text-left text-sm font-medium hover:bg-muted"
                onClick={toggleAll}
              >
                <Mark on={allOn} />
                {allOn ? "Снять всех" : "Выбрать всех"} ({found.length})
              </button>
            )}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {before && <div className="border-b px-2 py-1">{before}</div>}
            {loading ? (
              <div className="flex h-24 items-center justify-center">
                <Loader2 className="size-4 animate-spin text-muted-foreground" />
              </div>
            ) : visible.length === 0 ? (
              <p className="p-6 text-center text-sm text-muted-foreground">
                {list && !q && list.user_ids.length === 0
                  ? "В списке пока никого нет."
                  : list && !q && denied.length > 0
                    ? "Никого из этого списка выбрать здесь нельзя."
                    : "Никого не нашли."}
              </p>
            ) : (
              visible.map((p, i) => (
                <PersonRow
                  key={p.user_id}
                  person={p}
                  header={p.group && p.group !== visible[i - 1]?.group ? p.group : null}
                  on={chosen.has(p.user_id)}
                  single={single}
                  waiting={busy || !!busyId}
                  loading={busyId === p.user_id}
                  onToggle={() => toggle(p.user_id)}
                  onCard={byId.has(p.user_id) ? () => setCardOf(p.user_id) : undefined}
                />
              ))
            )}
            {found.length > visible.length && (
              <p className="px-4 py-3 text-xs text-muted-foreground">
                Показаны первые {visible.length} из {found.length} — уточните поиск, подразделение
                или роль.
              </p>
            )}
            {denied.length > 0 && (
              <p className="border-t px-4 py-3 text-xs text-muted-foreground">
                Из списка здесь недоступны
                {reach ? ` (${REACH_DENIED[reach].toLowerCase()})` : ""}:{" "}
                {denied.map(nameOf).join(", ")}.
              </p>
            )}
            {restricted && !list && (
              <p className="border-t px-4 py-3 text-xs text-muted-foreground">
                {REACH_NOTE[reach ?? "see"]}.
              </p>
            )}
          </div>
        </section>
        {!single && (
          <SelectedPane
            className={cn(tab !== "selected" ? "max-lg:hidden" : "max-sm:flex sm:max-lg:hidden")}
            selected={selected}
            onChange={setSelected}
            rowById={rowById}
            nameOf={nameOf}
            avatarOf={(id) => rowById.get(id)?.avatar_url ?? byId.get(id)?.avatar_url ?? null}
            canSave={withLists}
            onSaved={(id) => setScope({ type: "list", id })}
          />
        )}
      </div>
      {!single && (
        <DialogFooter className="items-center">
          {/* Между телефоном и широким экраном третья колонка не влезает. */}
          <span className="mr-auto text-sm text-muted-foreground max-sm:hidden lg:hidden">
            Выбрано: {selected.length}
          </span>
          <Button variant="outline" onClick={onClose}>
            Отмена
          </Button>
          <Button disabled={busy} onClick={() => onSubmit(selected)}>
            {busy && <Loader2 className="animate-spin" />}
            {submitLabel}
            {selected.length > 0 && ` (${selected.length})`}
          </Button>
        </DialogFooter>
      )}
      <PersonCardDialog userId={cardOf} onClose={() => setCardOf(null)} />
    </>
  );
}

function Mark({ on }: { on: boolean }) {
  return (
    <span
      className={cn(
        "flex size-5 shrink-0 items-center justify-center rounded-full border bg-background",
        on && "border-selected bg-selected text-selected-foreground",
      )}
    >
      {on && <Check className="size-3.5" />}
    </span>
  );
}

function PersonRow({
  person: p,
  header,
  on,
  single,
  waiting,
  loading,
  onToggle,
  onCard,
}: {
  person: PickRow;
  header: string | null;
  on: boolean;
  single: boolean;
  waiting: boolean;
  loading: boolean;
  onToggle: () => void;
  onCard?: () => void;
}) {
  return (
    <>
      {header && (
        <p className="px-4 pt-3 pb-1 text-xs font-medium text-muted-foreground">{header}</p>
      )}
      <div className={cn("flex items-center hover:bg-muted", on && "bg-muted/60")}>
        <button
          type="button"
          aria-pressed={on}
          disabled={waiting}
          onClick={onToggle}
          className={cn(
            "flex min-w-0 flex-1 items-center gap-3 py-2 pl-4 text-left",
            waiting && !loading && "opacity-50",
          )}
        >
          {!single && <Mark on={on} />}
          <span className="relative shrink-0">
            <StaffAvatar value={p.avatar_url} name={p.full_name} className="size-9 text-xs" />
            {isOnline(p.lastSeen) && (
              <span
                title="В сети"
                className="absolute right-0 bottom-0 size-2.5 rounded-full border-2 border-background bg-emerald-500"
              />
            )}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium">{p.full_name}</span>
            {(p.subtitle || p.units) && (
              <span className="block truncate text-xs text-muted-foreground">
                {p.subtitle}
                {p.units && (
                  <span className={cn(p.subtitle && "md:hidden")}>
                    {p.subtitle && " · "}
                    {p.units}
                  </span>
                )}
              </span>
            )}
          </span>
          {p.subtitle && p.units && (
            <span
              title={p.units}
              className="w-36 shrink-0 truncate text-xs text-muted-foreground max-md:hidden"
            >
              {p.units}
            </span>
          )}
          {loading && <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground" />}
          {single && on && <Check className="size-4 shrink-0" />}
        </button>
        {onCard ? (
          <button
            type="button"
            aria-label={`Карточка: ${p.full_name}`}
            title="Карточка сотрудника"
            onClick={onCard}
            className="mx-2 inline-flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-background hover:text-foreground"
          >
            <Info className="size-4" />
          </button>
        ) : (
          <span className="w-4 shrink-0" />
        )}
      </div>
    </>
  );
}

/** Откуда выбирать: все, свои списки, дерево подразделений, роли. */
function ScopePane({
  className,
  scope,
  onScope,
  rows,
  exclude,
  units,
  unitsPending,
  roles,
  lists,
  canCreate,
}: {
  className?: string;
  scope: Scope;
  onScope: (s: Scope) => void;
  rows: PickRow[];
  exclude?: string[];
  units: Parameters<typeof unitOptions>[0];
  unitsPending: boolean;
  roles: CompanyRole[];
  lists: PeopleList[] | null;
  canCreate: boolean;
}) {
  const free = useMemo(() => {
    const out = new Set(exclude);
    return rows.filter((r) => !out.has(r.user_id));
  }, [rows, exclude]);
  const options = useMemo(() => unitOptions(units, free), [units, free]);
  const byRole = useMemo(() => roleOptions(roles, free), [roles, free]);
  const noUnit = free.filter((r) => r.unitIds.length === 0 && !r.hidden).length;
  const row = (s: Scope, name: string, count: number, depth = 0, dot?: ReactNode) => {
    const on =
      scope.type === s.type && (s.type === "all" || (scope as { id?: string }).id === s.id);
    return (
      <button
        key={s.type === "all" ? "all" : s.id}
        type="button"
        aria-pressed={on}
        onClick={() => onScope(s)}
        style={{ paddingLeft: `${16 + depth * 14}px` }}
        className={cn(
          "flex w-full items-center gap-2 py-1.5 pr-3 text-left text-sm hover:bg-muted max-sm:py-2.5",
          on && "bg-muted font-medium",
        )}
      >
        {dot}
        <span className="min-w-0 flex-1 truncate" title={name}>
          {name}
        </span>
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{count}</span>
      </button>
    );
  };
  return (
    <nav
      aria-label="Списки, подразделения и роли"
      className={cn("w-full shrink-0 overflow-y-auto border-r py-2 sm:w-56", className)}
    >
      {row({ type: "all" }, "Все", free.length)}
      {lists && (
        <>
          <PaneTitle icon={ListChecks}>Мои списки</PaneTitle>
          {lists.map((l) => row({ type: "list", id: l.id }, l.name, l.user_ids.length))}
          {lists.length === 0 && (
            <p className="px-4 py-1 text-xs text-muted-foreground">
              {canCreate
                ? "Выберите людей и сохраните их списком — в следующий раз он будет здесь."
                : "Списков пока нет: их сохраняют там, где выбирают сразу нескольких."}
            </p>
          )}
        </>
      )}
      <PaneTitle icon={Building2}>Подразделения</PaneTitle>
      {unitsPending ? (
        <Loader2 className="mx-auto my-3 size-4 animate-spin text-muted-foreground" />
      ) : (
        <>
          {options.map((o) => row({ type: "unit", id: o.id }, o.name, o.count, o.depth))}
          {noUnit > 0 && row({ type: "unit", id: NO_UNIT }, "Без подразделения", noUnit)}
        </>
      )}
      {byRole.length > 0 && (
        <>
          <PaneTitle icon={ShieldCheck}>Роли</PaneTitle>
          {byRole.map((r) =>
            row({ type: "role", id: r.id }, r.name, r.count, 0, <RoleDot color={r.color} />),
          )}
        </>
      )}
    </nav>
  );
}

function PaneTitle({ icon: Icon, children }: { icon: typeof Users; children: ReactNode }) {
  return (
    <p className="flex items-center gap-1.5 px-4 pt-4 pb-1 text-xs font-medium text-muted-foreground">
      <Icon className="size-3.5" /> {children}
    </p>
  );
}

function ScopeLine({
  icon: Icon,
  name,
  onReset,
  children,
}: {
  icon: typeof Users;
  name: string;
  onReset: () => void;
  children?: ReactNode;
}) {
  return (
    <div className="flex items-center gap-1 text-sm">
      <Icon className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate font-medium" title={name}>
        {name}
      </span>
      {children}
      <Button variant="ghost" size="icon-sm" aria-label="Показать всех" onClick={onReset}>
        <X />
      </Button>
    </div>
  );
}

/** Открытый список: переименовать, заменить состав выбранными, удалить. */
function ListLine({
  list,
  selected,
  onReset,
}: {
  list: PeopleList;
  selected: string[] | null;
  onReset: () => void;
}) {
  const qc = useQueryClient();
  const { confirm, confirmDialog } = useConfirm();
  const [renaming, setRenaming] = useState(false);
  const [busy, setBusy] = useState(false);
  const run = async (what: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await what();
      toast.success(done);
      return true;
    } catch (e) {
      toast.error(peopleListErrorText(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const same =
    !selected ||
    (selected.length === list.user_ids.length &&
      selected.every((id) => list.user_ids.includes(id)));
  if (renaming)
    return (
      <NameForm
        initial={list.name}
        busy={busy}
        onCancel={() => setRenaming(false)}
        onSave={async (name) => {
          const ok = await run(() => savePeopleList(qc, { ...list, name }), "Список переименован");
          if (ok) setRenaming(false);
        }}
      />
    );
  return (
    <ScopeLine icon={ListChecks} name={list.name} onReset={onReset}>
      {!same && selected && selected.length > 0 && (
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={busy}
          title={`Заменить состав списка выбранными (${selected.length})`}
          aria-label="Заменить состав списка выбранными"
          onClick={async () => {
            const ok = await confirm({
              title: `Обновить список «${list.name}»?`,
              description: `Сейчас в нём ${list.user_ids.length} чел. Станет ${selected.length} — те, кто сейчас выбран.`,
              confirmLabel: "Обновить",
              destructive: false,
            });
            if (ok)
              await run(
                () => savePeopleList(qc, { ...list, user_ids: selected }),
                "Состав списка обновлён",
              );
          }}
        >
          <RefreshCw />
        </Button>
      )}
      <Button
        variant="ghost"
        size="icon-sm"
        disabled={busy}
        title="Переименовать список"
        aria-label="Переименовать список"
        onClick={() => setRenaming(true)}
      >
        <Pencil />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        disabled={busy}
        title="Удалить список"
        aria-label="Удалить список"
        onClick={async () => {
          const ok = await confirm({
            title: `Удалить список «${list.name}»?`,
            description: "Удалится только сам список. Задачи и чаты с этими людьми не изменятся.",
          });
          if (ok && (await run(() => deletePeopleList(qc, list.id), "Список удалён"))) onReset();
        }}
      >
        <Trash2 />
      </Button>
      {confirmDialog}
    </ScopeLine>
  );
}

function NameForm({
  initial = "",
  busy,
  onSave,
  onCancel,
}: {
  initial?: string;
  busy: boolean;
  onSave: (name: string) => void | Promise<void>;
  onCancel: () => void;
}) {
  const [name, setName] = useState(initial);
  const ok = name.trim().length > 0 && !busy;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Input
        value={name}
        autoFocus
        maxLength={60}
        aria-label="Название списка"
        placeholder="Название списка"
        className="min-w-32 flex-1"
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            if (ok) void onSave(name);
          }
        }}
      />
      <Button size="sm" disabled={!ok} onClick={() => void onSave(name)}>
        {busy && <Loader2 className="animate-spin" />} Сохранить
      </Button>
      <Button size="sm" variant="ghost" onClick={onCancel}>
        Отмена
      </Button>
    </div>
  );
}

/** Кого выбрали: убрать лишних, очистить, сохранить списком. */
function SelectedPane({
  className,
  selected,
  onChange,
  rowById,
  nameOf,
  avatarOf,
  canSave,
  onSaved,
}: {
  className?: string;
  selected: string[];
  onChange: (ids: string[]) => void;
  rowById: Map<string, PickRow>;
  nameOf: (id: string) => string;
  avatarOf: (id: string) => string | null;
  canSave: boolean;
  onSaved: (id: string) => void;
}) {
  const qc = useQueryClient();
  const [naming, setNaming] = useState(false);
  const [busy, setBusy] = useState(false);
  const save = async (name: string) => {
    setBusy(true);
    try {
      const id = await savePeopleList(qc, { id: null, name, user_ids: selected });
      toast.success("Список сохранён — он слева, в «Моих списках»");
      setNaming(false);
      onSaved(id);
    } catch (e) {
      toast.error(peopleListErrorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <aside
      aria-label="Выбранные"
      className={cn("flex w-full shrink-0 flex-col sm:border-l lg:w-72", className)}
    >
      <div className="flex min-h-12 items-center gap-2 border-b px-4 py-2">
        <h3 className="flex-1 text-sm font-semibold">Выбрано: {selected.length}</h3>
        {selected.length > 0 && (
          <Button variant="ghost" size="sm" onClick={() => onChange([])}>
            Очистить
          </Button>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto py-1">
        {selected.length === 0 ? (
          <p className="p-6 text-center text-sm text-muted-foreground">
            Отметьте людей в списке — они появятся здесь.
          </p>
        ) : (
          selected.map((id) => (
            <div key={id} className="flex items-center gap-2 px-4 py-1.5">
              <StaffAvatar value={avatarOf(id)} name={nameOf(id)} className="size-7 text-xs" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm">{nameOf(id)}</span>
                {rowById.get(id)?.subtitle && (
                  <span className="block truncate text-xs text-muted-foreground">
                    {rowById.get(id)?.subtitle}
                  </span>
                )}
              </span>
              <button
                type="button"
                aria-label={`Убрать: ${nameOf(id)}`}
                title="Убрать"
                className="tap-area relative rounded-full p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                onClick={() => onChange(selected.filter((x) => x !== id))}
              >
                <X className="size-4" />
              </button>
            </div>
          ))
        )}
      </div>
      {canSave && selected.length > 0 && (
        <div className="border-t p-3">
          {naming ? (
            <NameForm busy={busy} onSave={save} onCancel={() => setNaming(false)} />
          ) : (
            <Button variant="outline" size="sm" className="w-full" onClick={() => setNaming(true)}>
              <ListChecks /> Сохранить как список
            </Button>
          )}
        </div>
      )}
    </aside>
  );
}

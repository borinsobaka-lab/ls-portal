/**
 * Выбор людей — один на весь портал (решение владельца 2026-12-24): поиск и
 * кнопка «Фильтры» с оргструктурой (подразделение вместе с нижними, «Без
 * подразделения»). Список — справочник «Компании» или свой (`people`: доступы,
 * «Академия», аналитика). Виды: `PeoplePicker` — сам список (в окне или
 * всплывающей панели), `PersonSelect` — поле формы с одним человеком,
 * `PeopleField` (tasks/task-bits.tsx) — чипы и «Добавить», `PersonFilter`
 * (tasks/person-filter.tsx) — фильтр. Тренеры и администраторы клуба — другой
 * справочник (`trainers`), их выбирают `StaffOption`.
 */
import { useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, ChevronDown, Loader2, SlidersHorizontal, Users, X } from "lucide-react";

import { StaffAvatar } from "@/components/employee-photo";
import { Button } from "@/components/ui/button";
import { useFieldAria, useFieldId } from "@/components/ui/field-context";
import { fieldTriggerClass } from "@/components/ui/field-styles";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { InputClearButton, SearchInput } from "@/components/ui/search-input";
import { usePeople } from "@/lib/chats/people";
import { companyStructureQuery } from "@/lib/company";
import { filterRows, NO_UNIT, pickRows, unitOptions, type PickPerson } from "@/lib/people-pick";
import { cn } from "@/lib/utils";

export function PeoplePicker({
  selected,
  onToggle,
  exclude,
  people: own,
  loading: ownLoading = false,
  single = false,
  autoFocus = true,
  busyId = null,
  onAddMany,
  before,
  emptyText = "Никого не нашли",
}: {
  selected: string[];
  onToggle: (id: string) => void;
  exclude?: string[];
  /** Свой список людей вместо справочника «Компании». */
  people?: PickPerson[];
  /** Свой список ещё грузится. */
  loading?: boolean;
  single?: boolean;
  /** Курсор в поиск. В форме с названием — нет: курсор стоит в названии. */
  autoFocus?: boolean;
  /** Кого открываем (личный чат): у строки — индикатор, остальные ждут. */
  busyId?: string | null;
  /**
   * Добавить сразу всех найденных (поиском или фильтром по отделу) — кнопка
   * под поиском. Без него выбирают по одному.
   */
  onAddMany?: (ids: string[]) => void;
  /** Строка над списком («Автор — кто опубликовал»). */
  before?: ReactNode;
  emptyText?: string;
}) {
  const { people: company, loading: companyLoading } = usePeople();
  const [q, setQ] = useState("");
  const [unit, setUnit] = useState<string | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const { data: units = [], isPending: unitsPending } = useQuery({
    ...companyStructureQuery,
    enabled: filtersOpen || !!unit,
  });
  const rows = useMemo(() => pickRows(company, own), [company, own]);
  const found = useMemo(
    () => filterRows(rows, units, { query: q, unit, exclude }),
    [rows, units, q, unit, exclude],
  );
  const list = found.slice(0, 200);
  const rest = found.filter((p) => !selected.includes(p.user_id)).map((p) => p.user_id);
  const canAddMany = !!onAddMany && !single && (q.trim().length > 1 || !!unit) && rest.length > 1;
  const loading = own ? ownLoading : companyLoading;
  const unitName =
    unit === NO_UNIT ? "Без подразделения" : (units.find((u) => u.id === unit)?.name ?? "");
  const choose = (id: string | null) => {
    setUnit(id);
    setFiltersOpen(false);
  };
  return (
    <div className="min-w-0 space-y-2">
      {/* Поиск и фильтр — не правка формы: закрытие окна о них не спросит. */}
      <div className="space-y-2" data-unsaved-ignore>
        <div className="flex items-center gap-2">
          <SearchInput
            value={q}
            onChange={setQ}
            placeholder="Имя, должность, отдел, город"
            autoFocus={autoFocus}
            wrapperClassName="min-w-0 flex-1"
          />
          <Button
            type="button"
            variant="outline"
            aria-expanded={filtersOpen}
            aria-label="Фильтры"
            title="Фильтр по оргструктуре"
            className={cn("h-10 shrink-0 px-3", (filtersOpen || unit) && "bg-muted")}
            onClick={() => setFiltersOpen((o) => !o)}
          >
            <SlidersHorizontal className="size-4" />
            <span className="max-sm:hidden">Фильтры</span>
          </Button>
        </div>
        {unit && !filtersOpen && (
          <span className="inline-flex max-w-full items-center gap-1 rounded-full border bg-muted/60 py-0.5 pr-1 pl-2.5 text-sm">
            <span className="truncate">{unitName}</span>
            <button
              type="button"
              aria-label="Сбросить фильтр по подразделению"
              className="rounded-full p-0.5 text-muted-foreground hover:bg-background hover:text-foreground"
              onClick={() => choose(null)}
            >
              <X className="size-3.5" />
            </button>
          </span>
        )}
        {filtersOpen && (
          <UnitFilter
            pending={unitsPending}
            options={unitOptions(units, rows)}
            total={rows.length}
            noUnit={rows.filter((r) => r.unitIds.length === 0).length}
            value={unit}
            onChange={choose}
          />
        )}
      </div>
      {canAddMany && !filtersOpen && (
        <button
          type="button"
          className="flex w-full items-center gap-2 rounded-md border border-dashed px-3 py-2 text-left text-sm font-medium hover:bg-muted"
          onClick={() => onAddMany?.(rest)}
        >
          <Users className="size-4 shrink-0 text-muted-foreground" />
          Выбрать всех найденных ({rest.length})
        </button>
      )}
      {!filtersOpen && before}
      <div className={cn("max-h-80 overflow-y-auto rounded-md border", filtersOpen && "hidden")}>
        {loading ? (
          <div className="flex h-24 items-center justify-center">
            <Loader2 className="size-4 animate-spin text-muted-foreground" />
          </div>
        ) : list.length === 0 ? (
          <p className="p-4 text-center text-sm text-muted-foreground">{emptyText}</p>
        ) : (
          list.map((p, i) => {
            const on = selected.includes(p.user_id);
            return (
              <div key={p.user_id}>
                {p.group && p.group !== list[i - 1]?.group && (
                  <p className="px-3 pt-2 pb-1 text-xs font-medium text-muted-foreground">
                    {p.group}
                  </p>
                )}
                <button
                  type="button"
                  aria-pressed={on}
                  onClick={() => {
                    onToggle(p.user_id);
                    // Нашли одного и выбрали — поиск очищается: следующего набирают сразу.
                    if (!single && !on && list.length === 1) setQ("");
                  }}
                  disabled={!!busyId}
                  className={cn(
                    "flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-muted",
                    on && "bg-muted",
                    busyId && busyId !== p.user_id && "opacity-50",
                  )}
                >
                  <StaffAvatar value={p.avatar_url} name={p.full_name} className="size-8 text-xs" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{p.full_name}</span>
                    {p.subtitle && (
                      <span className="block truncate text-xs text-muted-foreground">
                        {p.subtitle}
                      </span>
                    )}
                  </span>
                  {busyId === p.user_id && (
                    <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground" />
                  )}
                  {single && on && <Check className="size-4 shrink-0" />}
                  {!single && (
                    <span
                      className={cn(
                        "flex size-5 shrink-0 items-center justify-center rounded-full border",
                        on && "border-selected bg-selected text-selected-foreground",
                      )}
                    >
                      {on && <Check className="size-3.5" />}
                    </span>
                  )}
                </button>
              </div>
            );
          })
        )}
        {found.length > list.length && (
          <p className="px-3 py-2 text-xs text-muted-foreground">
            Показаны первые {list.length} из {found.length} — уточните поиск или фильтр.
          </p>
        )}
      </div>
    </div>
  );
}

/** Панель «Фильтры»: дерево оргструктуры с числом людей. */
function UnitFilter({
  pending,
  options,
  total,
  noUnit,
  value,
  onChange,
}: {
  pending: boolean;
  options: ReturnType<typeof unitOptions>;
  total: number;
  noUnit: number;
  value: string | null;
  onChange: (id: string | null) => void;
}) {
  const row = (id: string | null, name: string, count: number, depth = 0) => (
    <button
      key={id ?? "all"}
      type="button"
      aria-pressed={value === id}
      onClick={() => onChange(id)}
      style={{ paddingLeft: `${12 + depth * 16}px` }}
      className={cn(
        "flex w-full items-center gap-2 py-2 pr-3 text-left text-sm hover:bg-muted",
        value === id && "bg-muted font-medium",
      )}
    >
      <span className="min-w-0 flex-1 truncate" title={name}>
        {name}
      </span>
      {value === id && <Check className="size-4 shrink-0" />}
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{count}</span>
    </button>
  );
  return (
    <div className="rounded-md border">
      <p className="border-b px-3 py-2 text-xs font-medium text-muted-foreground">
        Подразделение — вместе с теми, что ниже
      </p>
      <div className="max-h-80 overflow-y-auto">
        {row(null, "Вся компания", total)}
        {pending ? (
          <div className="flex h-16 items-center justify-center">
            <Loader2 className="size-4 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <>
            {options.map((o) => row(o.id, o.name, o.count, o.depth))}
            {noUnit > 0 && row(NO_UNIT, "Без подразделения", noUnit)}
          </>
        )}
      </div>
    </div>
  );
}

/** Поле формы: один человек (вид — как у обычного выбора, внутри — общий список). */
export function PersonSelect({
  value,
  onChange,
  people,
  loading,
  exclude,
  placeholder = "Выберите сотрудника",
  onClear,
  disabled,
  id,
}: {
  value: string;
  onChange: (id: string) => void;
  people?: PickPerson[];
  loading?: boolean;
  exclude?: string[];
  placeholder?: string;
  /** Если задан — у выбранного появляется крестик «очистить». */
  onClear?: () => void;
  disabled?: boolean;
  id?: string;
}) {
  const fieldId = useFieldId(id);
  const aria = useFieldAria(fieldId);
  const [open, setOpen] = useState(false);
  const { byId } = usePeople();
  const label = people?.find((p) => p.user_id === value)?.full_name ?? byId.get(value)?.full_name;
  return (
    // modal: поле стоит в окнах — без него список не листается колесом.
    <Popover open={open} onOpenChange={setOpen} modal>
      <div className="relative">
        <PopoverTrigger asChild>
          <button
            type="button"
            id={fieldId}
            {...aria}
            aria-haspopup="dialog"
            aria-expanded={open}
            disabled={disabled}
            data-field=""
            className={cn(fieldTriggerClass, onClear && value && "pr-16")}
          >
            <span className={cn("truncate", !label && "text-muted-foreground")}>
              {label ?? placeholder}
            </span>
            <ChevronDown className="h-4 w-4 shrink-0 opacity-50" />
          </button>
        </PopoverTrigger>
        {onClear && value && !disabled && (
          <InputClearButton onClear={onClear} className="right-8" />
        )}
      </div>
      <PopoverContent align="start" className="w-[min(24rem,calc(100vw-2rem))] p-3">
        <PeoplePicker
          single
          people={people}
          loading={loading}
          exclude={exclude}
          selected={value ? [value] : []}
          onToggle={(uid) => {
            onChange(uid);
            setOpen(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

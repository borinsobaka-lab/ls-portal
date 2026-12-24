/**
 * Кого выбрать в «Кому можно» и в личных запретах: сотрудники, подразделения
 * целиком (с нижними) или роли — вкладками, сколько угодно сразу. Рядом —
 * итог: кто именно войдёт и откуда (reach-result.tsx), меняется с галочками;
 * на телефоне — второй вкладкой.
 */
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Building2, Check } from "lucide-react";

import { RoleChip } from "@/components/access/parts";
import { ReachResultList } from "@/components/access/reach-result";
import { StaffAvatar } from "@/components/employee-photo";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { SearchInput } from "@/components/ui/search-input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { useReachResult } from "@/hooks/use-reach-result";
import { accessRoleNamesQuery, accessUsersQuery, orgUnitsQuery } from "@/lib/access/data";
import { pickUsers, unitTree } from "@/lib/access/logic";
import { usePeople } from "@/lib/chats/people";
import { pickRows } from "@/lib/people-pick";
import { targetKey, type ReachTarget } from "@/lib/people-reach";
import { cn } from "@/lib/utils";

type Props = {
  title: string;
  description?: string;
  value: ReachTarget[];
  /** Кого не предлагать (сам человек в своих запретах). */
  excludeUser?: string;
  /** Заголовок итога; по умолчанию — «Итого». */
  resultTitle?: string;
  onSubmit: (targets: ReachTarget[]) => void;
};

export function ReachTargetDialog({
  open,
  onClose,
  ...props
}: Props & { open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="h-[92dvh] sm:h-[min(85dvh,44rem)] sm:max-w-3xl lg:max-w-4xl"
        aria-describedby={undefined}
      >
        <TargetBody {...props} onClose={onClose} />
      </DialogContent>
    </Dialog>
  );
}

const norm = (s: string) => s.toLowerCase().replace(/ё/g, "е");

function TargetBody({
  title,
  description,
  value,
  excludeUser,
  resultTitle = "Итого",
  onSubmit,
  onClose,
}: Props & { onClose: () => void }) {
  const [tab, setTab] = useState<ReachTarget["type"]>("unit");
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState(value);
  const [side, setSide] = useState<"pick" | "result">("pick");
  const result = useReachResult(picked, excludeUser);
  const total = result ? `${result.length} чел.` : "…";
  const { people: company, person } = usePeople();
  const { data: users } = useQuery(accessUsersQuery);
  const { data: units } = useQuery(orgUnitsQuery);
  const { data: roles } = useQuery(accessRoleNamesQuery);
  const keys = useMemo(() => new Set(picked.map(targetKey)), [picked]);
  const words = norm(q).split(/\s+/).filter(Boolean);
  const has = (s: string) => words.every((w) => norm(s).includes(w));
  const rows = useMemo(() => pickRows(company, pickUsers(users)), [company, users]);
  const toggle = (t: ReachTarget) =>
    setPicked((s) =>
      keys.has(targetKey(t)) ? s.filter((x) => targetKey(x) !== targetKey(t)) : [...s, t],
    );
  // Число — текстом: красный счётчик сегмента значит «требует внимания».
  const count = (type: ReachTarget["type"]) => {
    const n = picked.filter((t) => t.type === type).length;
    return n ? ` · ${n}` : "";
  };

  const row = (t: ReachTarget, body: React.ReactNode, depth = 0) => {
    const on = keys.has(targetKey(t));
    return (
      <button
        key={t.id}
        type="button"
        role="checkbox"
        aria-checked={on}
        style={{ paddingLeft: `${16 + depth * 16}px` }}
        className={cn(
          "flex w-full items-center gap-3 py-2 pr-4 text-left text-sm hover:bg-muted",
          on && "bg-muted/60",
        )}
        onClick={() => toggle(t)}
      >
        <span
          className={cn(
            "flex size-5 shrink-0 items-center justify-center rounded-full border bg-background",
            on && "border-selected bg-selected text-selected-foreground",
          )}
        >
          {on && <Check className="size-3.5" />}
        </span>
        {body}
      </button>
    );
  };
  const found =
    tab === "user"
      ? rows
          .filter((r) => r.user_id !== excludeUser && (!q.trim() || r.match(q)))
          .slice(0, 200)
          .map((r) =>
            row(
              { type: "user", id: r.user_id },
              <>
                <StaffAvatar value={r.avatar_url} name={r.full_name} className="size-8 text-xs" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{r.full_name}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {[person(r.user_id)?.position_name ?? r.subtitle, r.units]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </span>
              </>,
            ),
          )
      : tab === "unit"
        ? unitTree(units ?? [])
            .filter((u) => has(u.unit.name))
            .map(({ unit: u, depth }) =>
              row(
                { type: "unit", id: u.id },
                <>
                  <Building2 className="size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">{u.name}</span>
                </>,
                words.length ? 0 : depth,
              ),
            )
        : (roles ?? [])
            .filter((r) => has(r.name))
            .map((r) =>
              row({ type: "role", id: r.id }, <RoleChip name={r.name} color={r.color} plain />),
            );

  return (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        {description && <DialogDescription>{description}</DialogDescription>}
      </DialogHeader>
      <div className="border-b px-4 py-2 sm:hidden">
        <SegmentedControl
          aria-label="Что показать"
          fullWidth
          value={side}
          onChange={setSide}
          options={[
            { value: "pick", label: "Выбор" },
            { value: "result", label: `Итог · ${total}` },
          ]}
        />
      </div>
      <div className="flex min-h-0 flex-1">
        <div className={cn("flex min-w-0 flex-1 flex-col", side !== "pick" && "max-sm:hidden")}>
          <div className="space-y-2 border-b px-4 py-3">
            <SegmentedControl
              aria-label="Кого выбрать"
              fullWidth
              value={tab}
              onChange={(t) => {
                setTab(t);
                setQ("");
              }}
              options={[
                { value: "unit", label: `Отделы${count("unit")}` },
                { value: "role", label: `Роли${count("role")}` },
                { value: "user", label: `Сотрудники${count("user")}` },
              ]}
            />
            <SearchInput
              value={q}
              onChange={setQ}
              placeholder={
                tab === "user" ? "Имя, должность, отдел" : tab === "unit" ? "Подразделение" : "Роль"
              }
            />
            <p className="text-xs text-muted-foreground">
              {tab === "unit"
                ? "Все сотрудники подразделения и тех, что ниже. Придёт новый — добавится сам."
                : tab === "role"
                  ? "Все, у кого эта роль сейчас действует."
                  : "Только эти сотрудники."}
            </p>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto py-1">
            {found.length ? (
              found
            ) : (
              <p className="p-6 text-center text-sm text-muted-foreground">Ничего не нашли.</p>
            )}
          </div>
        </div>
        <aside
          aria-label="Итог"
          className={cn(
            "flex w-full shrink-0 flex-col sm:w-72 sm:border-l lg:w-80",
            side !== "result" && "max-sm:hidden",
          )}
        >
          <div className="border-b px-4 py-3">
            <h3 className="text-sm font-semibold">
              {resultTitle}: {total}
            </h3>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Есть лишние — снимите отдел или роль и отметьте нужных во вкладке «Сотрудники».
            </p>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto py-1">
            <ReachResultList
              rows={result}
              empty="Отметьте подразделения, роли или людей — здесь появится итоговый список."
            />
          </div>
        </aside>
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          Отмена
        </Button>
        <Button onClick={() => onSubmit(picked)}>Готово</Button>
      </DialogFooter>
    </>
  );
}

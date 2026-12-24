/**
 * Итог «Кому можно» — кто именно войдёт и из какого подразделения или роли
 * (решение владельца 2026-12-24). Только просмотр: лишних убирают галочками
 * слева, отдельного человека отсюда не снять — так логика остаётся простой.
 */
import { useContext, useState } from "react";
import { Loader2, Users } from "lucide-react";

import { useTargetName } from "@/components/access/reach-labels";
import { StaffAvatar } from "@/components/employee-photo";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useAccessNames } from "@/hooks/use-access-names";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { ReachPeopleContext, useReachResult, type ReachResultRow } from "@/hooks/use-reach-result";
import { hasRight } from "@/lib/admin-access";
import type { ReachTarget } from "@/lib/people-reach";

const LIMIT = 300;

export function ReachResultList({
  rows,
  empty = "Пока никого.",
}: {
  rows: ReachResultRow[] | null;
  empty?: string;
}) {
  const targetName = useTargetName();
  const names = useAccessNames(false);
  const access = useAdminAccess();
  const ownPeople = useContext(ReachPeopleContext);
  // Управляющий клубами видит в «Пользователях» не всех — и итог у него неполный.
  const partial =
    !ownPeople &&
    !access?.manageAll &&
    !(["portal.admin", "roles.manage", "structure.manage", "audit.view"] as const).some((r) =>
      hasRight(access, r),
    );
  if (!rows) {
    return <Loader2 className="mx-auto my-6 size-5 animate-spin text-muted-foreground" />;
  }
  return (
    <>
      {rows.length === 0 && (
        <p className="p-6 text-center text-sm text-muted-foreground">{empty}</p>
      )}
      <ul>
        {rows.slice(0, LIMIT).map((r) => {
          const from = r.sources
            .map(({ target, via }) =>
              target.type === "user"
                ? "Выбран отдельно"
                : targetName(target) + (via ? ` › ${names.unit.get(via) ?? ""}` : ""),
            )
            .join(", ");
          return (
            <li key={r.user_id} className="flex items-center gap-2.5 px-4 py-1.5">
              <StaffAvatar value={r.avatar} name={r.name} className="size-8 text-xs" />
              <span className="min-w-0">
                <span className="block truncate text-sm">{r.name}</span>
                <span className="block text-xs text-muted-foreground">{from}</span>
              </span>
            </li>
          );
        })}
      </ul>
      {rows.length > LIMIT && (
        <p className="px-4 py-3 text-xs text-muted-foreground">
          Показаны первые {LIMIT} из {rows.length}.
        </p>
      )}
      {partial && (
        <p className="border-t px-4 py-3 text-xs text-muted-foreground">
          Показаны только люди ваших клубов.
        </p>
      )}
    </>
  );
}

/** Итог настройки, не открывая выбор: «Итого: 14 чел.» на странице роли. */
export function ReachResultButton({ title, targets }: { title: string; targets: ReachTarget[] }) {
  const rows = useReachResult(targets);
  const [open, setOpen] = useState(false);
  if (!rows || targets.length === 0) return null;
  return (
    <>
      <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
        <Users /> Итого: {rows.length} чел.
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[85dvh] sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>Итого {rows.length} чел. и откуда каждый</DialogDescription>
          </DialogHeader>
          <div className="min-h-0 flex-1 overflow-y-auto py-1">
            <ReachResultList rows={rows} />
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

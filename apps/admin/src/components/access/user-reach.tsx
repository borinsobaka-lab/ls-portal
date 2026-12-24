/**
 * «Кому можно» в карточке пользователя (решение владельца 2026-12-24): итог
 * по всем его ролям и личные запреты — кого именно ему нельзя видеть, кому
 * писать, ставить задачи, кого звать на встречи. Запрет сильнее любой роли.
 */
import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { AccessSection } from "@/components/access/parts";
import { REACH_LABEL, useTargetName } from "@/components/access/reach-labels";
import { ReachTargetDialog } from "@/components/access/reach-target-dialog";
import { StaffAvatar } from "@/components/employee-photo";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { InfoNote } from "@/components/ui/form-field";
import {
  accessRpc,
  accessUserReachPeopleQuery,
  accessUserReachQuery,
  invalidateAccess,
  type UserReach,
} from "@/lib/access/data";
import { usePeople } from "@/lib/chats/people";
import {
  denyFromRows,
  denyRows,
  REACH_KINDS,
  targetKey,
  type DenyRow,
  type ReachKind,
} from "@/lib/people-reach";

export function UserReachSection({ userId }: { userId: string }) {
  const { data } = useQuery(accessUserReachQuery(userId));
  const [showing, setShowing] = useState<ReachKind | null>(null);
  if (!data) return null;
  return (
    <AccessSection
      title="Кому можно"
      hint="Итог по всем ролям человека и его личным запретам. Разрешения настраиваются в ролях."
    >
      {data.superadmin ? (
        <InfoNote>
          У суперадминистратора ограничений нет: роли и запреты на него не действуют.
        </InfoNote>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
            {REACH_KINDS.map((kind) => {
              const { icon: Icon, title } = REACH_LABEL[kind];
              const r = data.result[kind];
              const all = r.count === data.people;
              return (
                <button
                  key={kind}
                  type="button"
                  className="rounded-md border px-3 py-2 text-left hover:bg-muted"
                  onClick={() => setShowing(kind)}
                >
                  <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Icon className="size-3.5 shrink-0" />
                    <span className="truncate">{title}</span>
                  </span>
                  <span className="block text-sm font-medium">
                    {all ? "Все" : r.count === 0 ? "Никого" : `${r.count} из ${data.people}`}
                  </span>
                </button>
              );
            })}
          </div>
          <DenyEditor key={JSON.stringify(data.deny)} userId={userId} data={data} />
        </>
      )}
      {showing && (
        <ReachPeopleDialog userId={userId} kind={showing} onClose={() => setShowing(null)} />
      )}
    </AccessSection>
  );
}

function DenyEditor({ userId, data }: { userId: string; data: UserReach }) {
  const qc = useQueryClient();
  const targetName = useTargetName();
  const saved = useMemo(() => denyRows(data.deny), [data.deny]);
  const [rows, setRows] = useState<DenyRow[]>(saved);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const flat = (list: DenyRow[]) =>
    list
      .map((r) => `${targetKey(r.target)}=${[...r.kinds].sort().join()}`)
      .sort()
      .join(";");
  const dirty = flat(rows) !== flat(saved);
  const unset = rows.some((r) => r.kinds.size === 0);
  const canEdit = data.can_edit;
  const save = async () => {
    setBusy(true);
    try {
      await accessRpc("access_user_reach_save", { p_user: userId, p_deny: denyFromRows(rows) });
      toast.success("Запреты сохранены — действуют сразу");
      await invalidateAccess(qc);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Не удалось сохранить");
    } finally {
      setBusy(false);
    }
  };
  const toggle = (key: string, kind: ReachKind, on: boolean) =>
    setRows((list) =>
      list.map((r) => {
        if (targetKey(r.target) !== key) return r;
        const kinds = new Set(r.kinds);
        if (on) kinds.add(kind);
        else kinds.delete(kind);
        return { ...r, kinds };
      }),
    );
  if (!canEdit && rows.length === 0) return null;
  return (
    <div className="space-y-2 border-t pt-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold">Личные запреты</h3>
          <p className="text-xs text-muted-foreground">
            Кого этому человеку нельзя, даже если роль разрешает. Отметьте, что именно запрещено.
          </p>
        </div>
        {canEdit && (
          <Button size="sm" variant="outline" onClick={() => setPicking(true)}>
            <Plus /> Добавить
          </Button>
        )}
      </div>
      {rows.length > 0 && (
        <div className="overflow-x-auto rounded-md border">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-xs text-muted-foreground">
                <th className="px-3 py-2 text-left font-medium">Кого нельзя</th>
                {REACH_KINDS.map((k) => (
                  <th key={k} className="px-1.5 py-2 text-center font-medium sm:px-2">
                    {REACH_LABEL[k].short}
                  </th>
                ))}
                {canEdit && <th className="w-8 sm:w-10" />}
              </tr>
            </thead>
            <tbody className="divide-y">
              {rows.map((r) => {
                const key = targetKey(r.target);
                const name = targetName(r.target);
                return (
                  <tr key={key}>
                    <td
                      className="max-w-24 truncate px-3 py-2 font-medium sm:max-w-48"
                      title={name}
                    >
                      {name}
                    </td>
                    {REACH_KINDS.map((k) => (
                      <td key={k} className="px-1 py-2 sm:px-2">
                        <Checkbox
                          className="mx-auto"
                          aria-label={`${name}: нельзя — ${REACH_LABEL[k].short.toLowerCase()}`}
                          checked={r.kinds.has(k)}
                          disabled={!canEdit}
                          onCheckedChange={(v) => toggle(key, k, v === true)}
                        />
                      </td>
                    ))}
                    {canEdit && (
                      <td className="sm:pr-2">
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`Убрать запрет: ${name}`}
                          onClick={() =>
                            setRows((list) => list.filter((x) => targetKey(x.target) !== key))
                          }
                        >
                          <Trash2 />
                        </Button>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {dirty && (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {unset && (
            <span className="mr-auto text-xs text-amber-700 dark:text-amber-300">
              Строка без отметок не сохранится.
            </span>
          )}
          <Button size="sm" variant="outline" onClick={() => setRows(saved)}>
            Отменить
          </Button>
          <Button size="sm" disabled={busy} onClick={() => void save()}>
            {busy && <Loader2 className="animate-spin" />} Сохранить запреты
          </Button>
        </div>
      )}
      {picking && (
        <ReachTargetDialog
          open
          onClose={() => setPicking(false)}
          title="Кого нельзя"
          resultTitle="Запрет затронет"
          description="Дальше отметите, что именно запрещено."
          excludeUser={userId}
          value={rows.map((r) => r.target)}
          onSubmit={(targets) => {
            const old = new Map(rows.map((r) => [targetKey(r.target), r]));
            setRows(
              targets.map(
                (target) => old.get(targetKey(target)) ?? { target, kinds: new Set<ReachKind>() },
              ),
            );
            setPicking(false);
          }}
        />
      )}
    </div>
  );
}

/** Кто в итоге доступен — поимённо. */
function ReachPeopleDialog({
  userId,
  kind,
  onClose,
}: {
  userId: string;
  kind: ReachKind;
  onClose: () => void;
}) {
  const { data } = useQuery(accessUserReachPeopleQuery(userId, kind));
  const { name, person } = usePeople();
  const ids = useMemo(
    () => [...(data ?? [])].sort((a, b) => name(a).localeCompare(name(b), "ru")),
    [data, name],
  );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{REACH_LABEL[kind].title}</DialogTitle>
          <DialogDescription>
            {data ? `Сейчас: ${ids.length} чел.` : "Загружаем…"}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          {!data ? (
            <Loader2 className="mx-auto size-5 animate-spin text-muted-foreground" />
          ) : ids.length === 0 ? (
            <p className="text-center text-sm text-muted-foreground">Никого.</p>
          ) : (
            <ul className="space-y-2">
              {ids.map((id) => (
                <li key={id} className="flex items-center gap-2 text-sm">
                  <StaffAvatar
                    value={person(id)?.avatar_url ?? null}
                    name={name(id)}
                    className="size-7 text-xs"
                  />
                  <span className="min-w-0">
                    <span className="block truncate">{name(id)}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {person(id)?.position_name}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

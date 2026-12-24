/**
 * «Передать задачи сотрудника» (правки перед сдачей 2026-12-09): открытые
 * задачи человека — другому (увольнение, перевод, долгий отпуск). Передают
 * руководитель или заместитель его подразделения и «Администратор задач»
 * (RPC task_transfer_preview / task_transfer_all). Людей без доступа к
 * порталу, у которых остались открытые задачи, нет в справочнике «Компании»
 * — они отдельным списком (task_transfer_sources).
 */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { AbsentNote, PeopleField, PersonLine } from "@/components/tasks/task-bits";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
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
import { FormField } from "@/components/ui/form-field";
import { Label } from "@/components/ui/label";
import { usePeople } from "@/lib/chats/people";
import { remindRequired } from "@/lib/required-fields";
import { invalidateTasks, taskErrorText, taskRpc } from "@/lib/tasks/data";
import { plural } from "@/lib/tasks/logic";

type Role = "assignee" | "creator" | "head" | "coassignee";
type Counts = Record<Role, number>;
type Source = { user_id: string; name: string; open: number };

const ROLES: { key: Role; title: string; hint: string }[] = [
  { key: "assignee", title: "Исполнитель", hint: "новый человек станет исполнителем" },
  { key: "coassignee", title: "Соисполнитель", hint: "новый человек станет соисполнителем" },
  {
    key: "creator",
    title: "Постановщик",
    hint: "новый человек будет принимать работу и править задачи",
  },
  {
    key: "head",
    title: "Руководитель задачи",
    hint: "новый человек станет руководителем задач",
  },
];

const tasksWord = (n: number) => `${n} ${plural(n, "задача", "задачи", "задач")}`;

export function TransferDialog({
  open,
  from,
  onClose,
}: {
  open: boolean;
  /** Чьи задачи — если окно открыто у строки сотрудника. */
  from?: string;
  onClose: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex flex-col gap-0 p-0 sm:max-w-lg">
        {open && <TransferForm key={from ?? "pick"} initialFrom={from} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}

function TransferForm({ initialFrom, onClose }: { initialFrom?: string; onClose: () => void }) {
  const qc = useQueryClient();
  const { person } = usePeople();
  const [from, setFrom] = useState<string | null>(initialFrom ?? null);
  const [to, setTo] = useState<string | null>(null);
  const [roles, setRoles] = useState<Set<Role>>(new Set(["assignee"]));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Пробовали передать, не выбрав людей, — поля красные.
  const [tried, setTried] = useState(false);

  const { data: sources = [] } = useQuery({
    queryKey: ["tasks", "transfer-sources"],
    queryFn: () => taskRpc<Source[]>("task_transfer_sources"),
    staleTime: 60_000,
  });
  const preview = useQuery({
    queryKey: ["tasks", "transfer-preview", from],
    queryFn: () => taskRpc<Counts>("task_transfer_preview", { p_from: from }),
    enabled: !!from,
    retry: false,
  });
  const counts = preview.data;
  const total = counts ? ROLES.reduce((n, r) => n + (roles.has(r.key) ? counts[r.key] : 0), 0) : 0;
  const former = from ? sources.find((s) => s.user_id === from) : undefined;

  return (
    <DialogForm
      onSubmit={async (form) => {
        const empty = [!from && "Чьи задачи", !to && "Кому"].filter((x) => x !== false);
        if (empty.length) {
          setTried(true);
          return remindRequired(form, empty);
        }
        if (total === 0) return setError("Передавать нечего: отметьте роли с задачами");
        setBusy(true);
        try {
          const r = await taskRpc<Counts>("task_transfer_all", {
            p_from: from,
            p_to: to,
            p_roles: [...roles],
          });
          void invalidateTasks(qc);
          toast.success(`Передано: ${tasksWord(ROLES.reduce((n, x) => n + (r[x.key] ?? 0), 0))}`);
          onClose();
        } catch (e) {
          toast.error(taskErrorText(e));
        } finally {
          setBusy(false);
        }
      }}
    >
      <DialogHeader className="border-b px-4 py-4 sm:px-6">
        <DialogTitle>Передать задачи сотрудника</DialogTitle>
        <DialogDescription>
          Открытые задачи человека перейдут другому. Завершённые и отменённые остаются как есть.
        </DialogDescription>
      </DialogHeader>
      <DialogBody className="space-y-4">
        <FormField
          label="Чьи задачи"
          required
          htmlFor={null}
          error={tried && !from && "Выберите, чьи задачи передать"}
        >
          {former ? (
            <div className="flex items-center gap-2 text-sm">
              <span className="font-medium">{former.name}</span>
              <span className="text-muted-foreground">без доступа к порталу</span>
              <Button variant="outline" size="sm" onClick={() => setFrom(null)}>
                Сменить
              </Button>
            </div>
          ) : (
            <PeopleField
              single
              title="Чьи задачи"
              value={from ? [from] : []}
              onChange={(ids) => {
                setFrom(ids[0] ?? null);
                setError(null);
              }}
              addLabel="Выбрать"
            />
          )}
          {!from && sources.length > 0 && (
            <div className="mt-2 space-y-1">
              <p className="text-xs text-muted-foreground">
                Без доступа к порталу, но с открытыми задачами:
              </p>
              <div className="flex flex-wrap gap-1.5">
                {sources.map((s) => (
                  <Button
                    key={s.user_id}
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setFrom(s.user_id);
                      setError(null);
                    }}
                  >
                    {s.name} · {s.open}
                  </Button>
                ))}
              </div>
            </div>
          )}
        </FormField>

        {from && (
          <FormField label="Какие задачи" required htmlFor={null}>
            {preview.isPending ? (
              <Loader2 className="size-4 animate-spin text-muted-foreground" />
            ) : preview.error ? (
              <p className="text-sm text-destructive">{taskErrorText(preview.error)}</p>
            ) : (
              <div className="space-y-2">
                {ROLES.map((r) => {
                  const n = counts?.[r.key] ?? 0;
                  const id = `transfer-${r.key}`;
                  return (
                    <div key={r.key} className="flex items-start gap-2">
                      <Checkbox
                        id={id}
                        className="mt-0.5"
                        disabled={n === 0}
                        checked={n > 0 && roles.has(r.key)}
                        onCheckedChange={(v) => {
                          setError(null);
                          setRoles((prev) => {
                            const next = new Set(prev);
                            if (v === true) next.add(r.key);
                            else next.delete(r.key);
                            return next;
                          });
                        }}
                      />
                      <Label htmlFor={id} className="cursor-pointer font-normal">
                        <span className="font-medium">{r.title}</span> — {tasksWord(n)}
                        {n > 0 && (
                          <span className="block text-xs text-muted-foreground">{r.hint}</span>
                        )}
                      </Label>
                    </div>
                  );
                })}
              </div>
            )}
          </FormField>
        )}

        <FormField
          label="Кому"
          required
          htmlFor={null}
          error={tried && !to && "Выберите, кому передать"}
        >
          <PeopleField
            single
            reach="task"
            title="Кому передать"
            value={to ? [to] : []}
            exclude={from ? [from] : []}
            onChange={(ids) => {
              setTo(ids[0] ?? null);
              setError(null);
            }}
            addLabel="Выбрать"
          />
          {to && <AbsentNote ids={[to]} className="mt-2" />}
        </FormField>

        {from && to && total > 0 && (
          <p className="rounded-md bg-muted px-3 py-2 text-sm">
            {tasksWord(total)} {former ? former.name : (person(from)?.full_name ?? "сотрудника")}{" "}
            {plural(total, "перейдёт", "перейдут", "перейдут")} к{" "}
            <PersonLine id={to} size="xs" className="align-middle font-medium" />. В истории каждой
            задачи останется запись, новому человеку придёт одно уведомление.
          </p>
        )}
        {error && <p className="text-sm text-destructive">{error}</p>}
      </DialogBody>
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          Отмена
        </Button>
        <Button type="submit" disabled={busy || !!preview.error}>
          {busy && <Loader2 className="size-4 animate-spin" />}
          Передать
        </Button>
      </DialogFooter>
    </DialogForm>
  );
}

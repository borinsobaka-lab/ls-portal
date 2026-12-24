/**
 * «Кому можно» в роли (решение владельца 2026-12-24): кого видит, кому пишет
 * и добавляет в чаты, кому ставит задачи, кого зовёт на встречи. «Не задано» —
 * роль на это не влияет. Личные запреты — в карточке пользователя
 * (user-reach.tsx).
 */
import { useState } from "react";
import { Plus, X } from "lucide-react";

import { AccessSection } from "@/components/access/parts";
import { REACH_LABEL, useTargetName } from "@/components/access/reach-labels";
import { ReachResultButton } from "@/components/access/reach-result";
import { ReachTargetDialog } from "@/components/access/reach-target-dialog";
import { Button } from "@/components/ui/button";
import { InfoNote } from "@/components/ui/form-field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  REACH_KINDS,
  targetKey,
  type ReachKind,
  type ReachRule,
  type RoleReach,
} from "@/lib/people-reach";
import { cn } from "@/lib/utils";

export function RoleReachSection({
  value,
  onChange,
  disabled,
  roleName,
}: {
  value: RoleReach;
  onChange: (v: RoleReach) => void;
  disabled: boolean;
  roleName: string;
}) {
  const [picking, setPicking] = useState<ReachKind | null>(null);
  const targetName = useTargetName();
  const set = (kind: ReachKind, rule: ReachRule) => onChange({ ...value, [kind]: rule });
  return (
    <AccessSection title="Кому можно">
      <InfoNote variant="help">
        «Не задано» — роль на это не влияет: если не задано ни в одной роли человека, ему доступны
        все. Задано в нескольких ролях — разрешения складываются. Запретить что-то одному человеку —
        в его карточке, «Личные запреты»: они сильнее ролей. Уже созданные чаты, задачи и встречи не
        меняются.
      </InfoNote>
      <div className="divide-y">
        {REACH_KINDS.map((kind) => {
          const { icon: Icon, title, hint } = REACH_LABEL[kind];
          const rule = value[kind];
          return (
            <div key={kind} className="space-y-2 py-3 first:pt-0 last:pb-0">
              <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                <div className="flex min-w-0 flex-1 basis-64 gap-2">
                  <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                  <div className="min-w-0">
                    <p className="text-sm font-medium">{title}</p>
                    <p className="text-xs text-muted-foreground">{hint}</p>
                  </div>
                </div>
                <div className={cn(disabled && "pointer-events-none opacity-60")} inert={disabled}>
                  <SegmentedControl
                    aria-label={title}
                    value={rule.mode ?? "none"}
                    onChange={(m) => {
                      set(kind, { ...rule, mode: m === "none" ? null : m });
                      if (m === "list" && rule.targets.length === 0) setPicking(kind);
                    }}
                    options={[
                      { value: "none", label: "Не задано" },
                      { value: "all", label: "Все" },
                      { value: "list", label: "Выбранные" },
                    ]}
                  />
                </div>
              </div>
              {rule.mode === "list" && (
                <div className="flex flex-wrap items-center gap-1.5 sm:pl-6">
                  {rule.targets.map((t) => (
                    <TargetChip
                      key={targetKey(t)}
                      name={targetName(t)}
                      onRemove={
                        disabled
                          ? undefined
                          : () =>
                              set(kind, {
                                ...rule,
                                targets: rule.targets.filter((x) => targetKey(x) !== targetKey(t)),
                              })
                      }
                    />
                  ))}
                  {!disabled && (
                    <Button variant="outline" size="sm" onClick={() => setPicking(kind)}>
                      <Plus /> Выбрать
                    </Button>
                  )}
                  <ReachResultButton title={title} targets={rule.targets} />
                  {rule.targets.length === 0 && (
                    <span className="text-sm text-amber-700 dark:text-amber-300">
                      Пока никого — с этой ролью нельзя никого.
                    </span>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {picking && (
        <ReachTargetDialog
          open
          onClose={() => setPicking(null)}
          title={REACH_LABEL[picking].title}
          description={roleName ? `Роль «${roleName}»` : undefined}
          value={value[picking].targets}
          onSubmit={(targets) => {
            set(picking, { mode: "list", targets });
            setPicking(null);
          }}
        />
      )}
    </AccessSection>
  );
}

function TargetChip({ name, onRemove }: { name: string; onRemove?: () => void }) {
  return (
    <span className="inline-flex h-8 max-w-full items-center gap-1 rounded-full border bg-background px-3 text-sm">
      <span className="truncate">{name}</span>
      {onRemove && (
        <button
          type="button"
          aria-label={`Убрать: ${name}`}
          className="tap-area relative -mr-1 rounded-full p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
          onClick={onRemove}
        >
          <X className="size-3.5" />
        </button>
      )}
    </span>
  );
}

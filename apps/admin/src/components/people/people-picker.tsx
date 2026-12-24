/**
 * Поле формы «один сотрудник»: вид — как у обычного выбора, по нажатию —
 * общее окно выбора людей (people-dialog.tsx).
 */
import { useState } from "react";
import { ChevronDown } from "lucide-react";

import { PeopleDialog } from "@/components/people/people-dialog";
import { useFieldAria, useFieldId } from "@/components/ui/field-context";
import { fieldTriggerClass } from "@/components/ui/field-styles";
import { InputClearButton } from "@/components/ui/search-input";
import { usePeople } from "@/lib/chats/people";
import type { PickPerson } from "@/lib/people-pick";
import type { Reach } from "@/lib/people-reach";
import { cn } from "@/lib/utils";

export function PersonSelect({
  value,
  onChange,
  people,
  loading,
  exclude,
  reach,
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
  reach?: Reach;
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
    <>
      <div className="relative">
        <button
          type="button"
          id={fieldId}
          {...aria}
          aria-haspopup="dialog"
          aria-expanded={open}
          disabled={disabled}
          data-field=""
          className={cn(fieldTriggerClass, onClear && value && "pr-16")}
          onClick={() => setOpen(true)}
        >
          <span className={cn("truncate", !label && "text-muted-foreground")}>
            {label ?? placeholder}
          </span>
          <ChevronDown className="h-4 w-4 shrink-0 opacity-50" />
        </button>
        {onClear && value && !disabled && (
          <InputClearButton onClear={onClear} className="right-8" />
        )}
      </div>
      <PeopleDialog
        open={open}
        onClose={() => setOpen(false)}
        single
        people={people}
        loading={loading}
        exclude={exclude}
        reach={reach}
        value={value ? [value] : []}
        onSubmit={([uid]) => {
          onChange(uid);
          setOpen(false);
        }}
      />
    </>
  );
}

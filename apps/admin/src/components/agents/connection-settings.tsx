import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  DialogBody,
  DialogDescription,
  DialogFooter,
  DialogForm,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { type AgentConnection, invalidateAgents, updateAgentConnection } from "@/lib/mcp/data";
import type { McpSection } from "@/lib/mcp/sections";
import { agentErrorText } from "@/lib/mcp/view";

import { AgentAccessFields, type AgentAccess } from "./access-fields";

/** «Настроить»: разделы и режим подключения, название ключа. Действует сразу. */
export function ConnectionSettings({
  connection,
  open,
  onDone,
}: {
  connection: AgentConnection;
  /** Разделы, открытые человеку. */
  open: McpSection[];
  onDone: () => void;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState(connection.name);
  const [access, setAccess] = useState<AgentAccess>({
    sections: connection.sections.filter((s) => open.includes(s)),
    canWrite: connection.can_write,
    compact: connection.compact,
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isKey = connection.kind === "key";

  const save = async () => {
    if (isKey && !name.trim()) return setError("Введите название");
    if (access.sections.length === 0) return toast.error("Выберите хотя бы один раздел");
    setSaving(true);
    try {
      await updateAgentConnection(connection.id, {
        sections: access.sections,
        can_write: access.canWrite,
        compact: access.compact,
        ...(isKey ? { name: name.trim() } : {}),
      });
      await invalidateAgents(qc);
      toast.success("Подключение обновлено");
      onDone();
    } catch (e) {
      toast.error(agentErrorText(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>Настройки подключения</DialogTitle>
        <DialogDescription>
          {isKey ? "Ключ доступа" : `Приложение «${connection.name}»`} — изменения действуют сразу,
          агенту не нужно подключаться заново.
        </DialogDescription>
      </DialogHeader>
      <DialogForm onSubmit={save}>
        <DialogBody>
          <div className="space-y-4">
            {isKey && (
              <FormField label="Название" required error={error}>
                <Input
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                    setError(null);
                  }}
                  maxLength={80}
                />
              </FormField>
            )}
            <AgentAccessFields open={open} value={access} onChange={setAccess} disabled={saving} />
          </div>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={onDone} disabled={saving}>
            Отмена
          </Button>
          <Button type="submit" disabled={saving}>
            {saving && <Loader2 className="animate-spin" />}
            Сохранить
          </Button>
        </DialogFooter>
      </DialogForm>
    </>
  );
}

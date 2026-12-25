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
import { FormField, InfoNote } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { createAgentKey } from "@/lib/mcp/agents.functions";
import { invalidateAgents } from "@/lib/mcp/data";
import type { McpSection } from "@/lib/mcp/sections";
import { agentErrorText, KEY_TERMS, keySnippets } from "@/lib/mcp/view";

import { AgentAccessFields, type AgentAccess } from "./access-fields";
import { CopyBox } from "./copy-box";

const TIPS = {
  name: "Чтобы отличать ключи в списке: где он используется — «Скрипт отчётов», «Cursor на ноутбуке».",
  term: "После этого срока ключ перестанет работать. Отключить его можно в любой момент.",
};

/**
 * «Создать ключ»: ключ доступа для агента, который не умеет входить через
 * портал. Сам ключ показывается один раз — после создания.
 */
export function KeyDialog({
  open,
  serverUrl,
  onDone,
}: {
  /** Разделы, открытые человеку. */
  open: McpSection[];
  serverUrl: string;
  onDone: () => void;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [access, setAccess] = useState<AgentAccess>({
    // «Управление» агенту — только осознанно: отмечают сами.
    sections: open.filter((s) => s !== "manage"),
    canWrite: false,
    compact: true,
  });
  const [term, setTerm] = useState("90");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [key, setKey] = useState<string | null>(null);

  const save = async () => {
    if (!name.trim()) return setError("Введите название");
    if (access.sections.length === 0) return setError("Выберите хотя бы один раздел");
    setError(null);
    setSaving(true);
    try {
      const created = await createAgentKey({
        data: {
          name: name.trim(),
          sections: access.sections,
          canWrite: access.canWrite,
          compact: access.compact,
          expiresDays: KEY_TERMS.find((t) => t.value === term)?.days ?? null,
        },
      });
      setKey(created.key);
      await invalidateAgents(qc);
    } catch (e) {
      toast.error(agentErrorText(e));
    } finally {
      setSaving(false);
    }
  };

  if (key) {
    return (
      <>
        <DialogHeader>
          <DialogTitle>Ключ создан</DialogTitle>
          <DialogDescription>
            Скопируйте ключ сейчас — больше портал его не покажет.
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <div className="space-y-4">
            <CopyBox value={key} label="ключ" />
            <InfoNote variant="warning">
              Ключ даёт доступ к порталу от вашего имени. Не отправляйте его в чаты и не публикуйте;
              потеряли — отключите ключ в списке подключений.
            </InfoNote>
            {keySnippets(serverUrl, key).map((s) => (
              <div key={s.label} className="space-y-1.5">
                <p className="text-sm font-medium">{s.label}</p>
                <CopyBox value={s.text} label={s.label} />
              </div>
            ))}
          </div>
        </DialogBody>
        <DialogFooter>
          <Button onClick={onDone}>Готово</Button>
        </DialogFooter>
      </>
    );
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Новый ключ доступа</DialogTitle>
        <DialogDescription>
          Для агента, который не умеет входить через портал. Ключ передают в заголовке запросов.
        </DialogDescription>
      </DialogHeader>
      <DialogForm onSubmit={save}>
        <DialogBody>
          <div className="space-y-4">
            <FormField label="Название" required tip={TIPS.name} error={error}>
              <Input
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  setError(null);
                }}
                maxLength={80}
                placeholder="Например, «Cursor на ноутбуке»"
              />
            </FormField>
            <AgentAccessFields open={open} value={access} onChange={setAccess} disabled={saving} />
            <FormField label="Срок действия" tip={TIPS.term} htmlFor={null}>
              <Select value={term} onValueChange={setTerm}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {KEY_TERMS.map((t) => (
                    <SelectItem key={t.value} value={t.value}>
                      {t.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </FormField>
          </div>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={onDone} disabled={saving}>
            Отмена
          </Button>
          <Button type="submit" disabled={saving}>
            {saving && <Loader2 className="animate-spin" />}
            Создать ключ
          </Button>
        </DialogFooter>
      </DialogForm>
    </>
  );
}

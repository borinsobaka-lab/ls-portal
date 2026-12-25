import { Checkbox } from "@/components/ui/checkbox";
import { FormField, SwitchRow } from "@/components/ui/form-field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { MCP_SECTION_HINT, MCP_SECTION_LABEL, type McpSection } from "@/lib/mcp/sections";

export type AgentAccess = { sections: McpSection[]; canWrite: boolean; compact: boolean };

/**
 * Что открыть агенту: разделы (из открытых самому человеку), режим и подача
 * инструментов (все сразу или по запросу — lib/mcp/catalog.ts). Общая
 * часть окна ключа, настроек подключения и страницы согласия.
 */
export function AgentAccessFields({
  open,
  value,
  onChange,
  disabled,
}: {
  /** Разделы, открытые человеку в портале. */
  open: McpSection[];
  value: AgentAccess;
  onChange: (next: AgentAccess) => void;
  disabled?: boolean;
}) {
  const toggle = (section: McpSection, on: boolean) =>
    onChange({
      ...value,
      sections: on
        ? open.filter((s) => s === section || value.sections.includes(s))
        : value.sections.filter((s) => s !== section),
    });
  return (
    <>
      <FormField
        label="Разделы"
        required
        htmlFor={null}
        tip="Агент получит инструменты только этих разделов. Внутри раздела он видит и может ровно то же, что вы."
      >
        <ul className="divide-y rounded-lg border">
          {open.map((section) => {
            const id = `agent-section-${section}`;
            return (
              <li key={section}>
                <label htmlFor={id} className="flex cursor-pointer items-start gap-3 px-3 py-2.5">
                  <Checkbox
                    id={id}
                    className="mt-0.5"
                    checked={value.sections.includes(section)}
                    disabled={disabled}
                    onCheckedChange={(v) => toggle(section, v === true)}
                  />
                  <span className="min-w-0">
                    <span className="block text-sm font-medium">{MCP_SECTION_LABEL[section]}</span>
                    <span className="block text-sm text-muted-foreground">
                      {MCP_SECTION_HINT[section]}
                    </span>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      </FormField>
      <FormField
        label="Что можно агенту"
        htmlFor={null}
        hint={
          value.canWrite
            ? "Агент сможет писать сообщения, ставить и принимать задачи, создавать встречи и править то, что можете править вы, — от вашего имени."
            : "Агент только читает: ничего не напишет и не изменит."
        }
      >
        <SegmentedControl
          aria-label="Что можно агенту"
          fullWidth
          value={value.canWrite ? "write" : "read"}
          onChange={(v) => !disabled && onChange({ ...value, canWrite: v === "write" })}
          options={[
            { value: "read", label: "Только чтение" },
            { value: "write", label: "Чтение и действия" },
          ]}
        />
      </FormField>
      <SwitchRow
        title="Инструменты по запросу"
        tip="Портал даёт агенту больше двухсот инструментов — у некоторых приложений (ChatGPT, Cursor) такой список не помещается или мешает работе. Включите — агент получит поиск по инструментам и будет брать нужные сам. Возможности те же."
        hint="Включено по умолчанию: полный список инструментов занимает десятки тысяч токенов в каждом разговоре. Выключайте, только если приложению удобнее видеть все инструменты сразу"
        checked={value.compact}
        disabled={disabled}
        onCheckedChange={(compact) => onChange({ ...value, compact })}
      />
    </>
  );
}

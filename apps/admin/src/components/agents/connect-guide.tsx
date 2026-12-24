import { useState } from "react";

import { SegmentedControl } from "@/components/ui/segmented-control";
import { clientGuides, type GuideKey } from "@/lib/mcp/view";

import { CopyBox } from "./copy-box";

/** «Как подключить»: адрес сервера и шаги для выбранного приложения. */
export function ConnectGuide({ serverUrl }: { serverUrl: string }) {
  const guides = clientGuides(serverUrl);
  const [key, setKey] = useState<GuideKey>("claude");
  const guide = guides.find((g) => g.key === key) ?? guides[0];
  return (
    <section className="space-y-4 rounded-xl border bg-background p-4 sm:p-6">
      <div className="space-y-1">
        <h2 className="text-base font-semibold">Как подключить</h2>
        <p className="text-sm text-muted-foreground">
          Адрес сервера портала — его вставляют в настройки ИИ-агента.
        </p>
      </div>
      <CopyBox value={serverUrl} label="адрес сервера" />
      <div className="overflow-x-auto">
        <SegmentedControl
          aria-label="Приложение"
          value={key}
          onChange={setKey}
          options={guides.map((g) => ({ value: g.key, label: g.label }))}
        />
      </div>
      <ol className="space-y-3">
        {guide.steps.map((step, i) => (
          <li key={i} className="flex gap-3">
            <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium">
              {i + 1}
            </span>
            <div className="min-w-0 flex-1 space-y-2">
              <p className="text-sm">{step.text}</p>
              {step.copy && step.copy !== serverUrl && (
                <CopyBox value={step.copy} label="команду" />
              )}
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

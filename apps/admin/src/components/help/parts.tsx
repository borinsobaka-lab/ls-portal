/**
 * Части инструкций «Справки»: блок с заголовком, шаги, переключатель
 * вариантов, «что это», вопросы и ответы, рамка с примером интерфейса.
 * Инструкции собираются только из них — разделы выглядят одинаково.
 */
import { useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { InfoNote } from "@/components/ui/form-field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { cn } from "@/lib/utils";

export function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <h3 className="text-lg font-semibold">{title}</h3>
      {children}
    </section>
  );
}

/** Порядок действий: нумерованный список. */
export function Steps({ items }: { items: ReactNode[] }) {
  return (
    <ol className="space-y-3">
      {items.map((item, i) => (
        <li key={i} className="flex gap-3 text-sm leading-relaxed">
          <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-blue-100 text-xs font-semibold text-blue-700 dark:bg-blue-400/15 dark:text-blue-300">
            {i + 1}
          </span>
          <span className="min-w-0 pt-0.5">{item}</span>
        </li>
      ))}
    </ol>
  );
}

/** «Название — что это»: список терминов в рамке. */
export function Facts({ items }: { items: [name: ReactNode, text: ReactNode][] }) {
  return (
    <dl className="divide-y rounded-lg border">
      {items.map(([name, text], i) => (
        <div key={i} className="gap-4 px-4 py-3 text-sm sm:grid sm:grid-cols-[11rem_1fr]">
          <dt className="font-medium">{name}</dt>
          <dd className="leading-relaxed text-muted-foreground max-sm:mt-1">{text}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Один и тот же вопрос для разных случаев: переключатель и ответ под ним. */
export function Variants({
  label,
  options,
}: {
  label: string;
  options: { value: string; label: string; content: ReactNode }[];
}) {
  const [value, setValue] = useState(options[0].value);
  return (
    <div className="space-y-4 rounded-lg border p-4">
      <SegmentedControl
        aria-label={label}
        value={value}
        onChange={setValue}
        options={options.map((o) => ({ value: o.value, label: o.label }))}
      />
      <div aria-live="polite" className="space-y-3 text-sm leading-relaxed">
        {options.find((o) => o.value === value)?.content}
      </div>
    </div>
  );
}

/** Уменьшенный кусочек интерфейса: пример, а не настоящие данные. */
export function Demo({
  title,
  children,
  className,
}: {
  title: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <figure className="overflow-hidden rounded-lg border">
      <figcaption className="border-b bg-muted/60 px-4 py-2 text-sm text-muted-foreground">
        <span className="font-medium text-foreground">Пример:</span> {title}
      </figcaption>
      <div className={cn("bg-canvas p-4", className)}>{children}</div>
    </figure>
  );
}

export function Tip({ children }: { children: ReactNode }) {
  return <InfoNote variant="info">{children}</InfoNote>;
}

export function Faq({ items }: { items: [question: string, answer: ReactNode][] }) {
  return (
    <Block title="Частые вопросы">
      <div className="divide-y rounded-lg border">
        {items.map(([question, answer]) => (
          <Collapsible key={question}>
            <CollapsibleTrigger className="group flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left text-sm font-medium hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset">
              {question}
              <ChevronDown className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-180" />
            </CollapsibleTrigger>
            <CollapsibleContent className="px-4 pb-4 text-sm leading-relaxed text-muted-foreground">
              {answer}
            </CollapsibleContent>
          </Collapsible>
        ))}
      </div>
    </Block>
  );
}

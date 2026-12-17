/**
 * Описание с форматированием (событие, проект): Markdown из редактора
 * (`description-editor.tsx`).
 * Старое описание — обычный текст: переводы строк сохраняются (pre-line).
 * Картинки не показываем (браузер сам загрузил бы чужой адрес), ссылки —
 * в новой вкладке без opener.
 */
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

import { cn } from "@/lib/utils";

const DISALLOWED = ["img"];
const COMPONENTS: Components = {
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  ),
};

export function MarkdownDescription({ text, className }: { text: string; className?: string }) {
  return (
    <div className={cn("md-content text-sm break-words [&_p]:whitespace-pre-line", className)}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        disallowedElements={DISALLOWED}
        components={COMPONENTS}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

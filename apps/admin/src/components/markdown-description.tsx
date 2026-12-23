/**
 * Описание с форматированием (событие, проект): Markdown из редактора
 * (`description-editor.tsx`).
 * Старое описание — обычный текст: переводы строк сохраняются (pre-line).
 * Картинки не показываем (браузер сам загрузил бы чужой адрес), ссылки —
 * в новой вкладке без opener. Упоминание `[@Имя](mention:<id>)` (комментарий
 * задачи) — именем, по нажатию — карточка сотрудника.
 */
import ReactMarkdown, { defaultUrlTransform, type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

import { PersonButton } from "@/components/people/person-card";
import { mentionId } from "@/lib/rich-text/mention-md";
import { cn } from "@/lib/utils";

const DISALLOWED = ["img"];
const COMPONENTS: Components = {
  a: ({ href, children }) => {
    const person = mentionId(href);
    if (person)
      return (
        <PersonButton userId={person} className="md-mention">
          {children}
        </PersonButton>
      );
    return (
      <a href={href} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    );
  },
};
/** Адрес упоминания — не веб-ссылка: обычная чистка адресов его стёрла бы. */
const urlTransform = (url: string) => (mentionId(url) ? url : defaultUrlTransform(url));

export function MarkdownDescription({ text, className }: { text: string; className?: string }) {
  return (
    <div className={cn("md-content text-sm break-words [&_p]:whitespace-pre-line", className)}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        disallowedElements={DISALLOWED}
        components={COMPONENTS}
        urlTransform={urlTransform}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

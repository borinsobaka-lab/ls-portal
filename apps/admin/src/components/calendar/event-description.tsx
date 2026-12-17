/**
 * Описание события в карточке: Markdown из редактора (`description-editor.tsx`).
 * Старое описание — обычный текст: переводы строк сохраняются (pre-line).
 * Картинки не показываем (браузер сам загрузил бы чужой адрес), ссылки —
 * в новой вкладке без opener.
 */
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

const DISALLOWED = ["img"];
const COMPONENTS: Components = {
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  ),
};

export function EventDescription({ text }: { text: string }) {
  return (
    <div className="md-content text-sm break-words [&_p]:whitespace-pre-line">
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

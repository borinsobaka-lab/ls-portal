/**
 * Текст статьи, урока, описания задачи, шаблона: при чтении — лёгкий показ
 * (kb-reader.tsx, без редактора), при правке — редактор BlockNote
 * (kb-document.tsx, отдельный кусок около 1 МБ). Редактор грузится только по
 * «Редактировать» (и заранее — `preloadKbEditor`, lib/kb/editor-chunk.ts); пока он грузится, на
 * экране остаётся текст, а не болванка.
 *
 * Страховка: документ, который лёгкий показ не знает (новый тип блока,
 * строчного элемента, стиля — `readerProblem`), и документ, на котором он
 * упал, показывает прежний редактор «только для чтения». Не открыл документ
 * и редактор (блока нет в его схеме) — текст показывается упрощённо
 * (`readerDocumentLoose`: незнакомые блоки абзацами). Ни одна статья не
 * остаётся без текста.
 */
import { Component, lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef } from "react";

import { KbReader } from "@/components/kb/kb-reader";
import { loadKbEditor } from "@/lib/kb/editor-chunk";
import type { KbArticleLink } from "@/components/kb/kb-document";
import type { KbHeading } from "@/lib/kb/document";
import { readerDocument, readerDocumentLoose } from "@/lib/kb/reader-doc";
import { captureKbScroll, restoreKbScroll } from "@/lib/kb/scroll-keep";

const KbDocument = lazy(() => loadKbEditor().then((m) => ({ default: m.KbDocument })));

export type KbContentProps = {
  /** База статьи; без неё (урок «Академии», задача) — без упоминаний «@». */
  baseId?: string;
  nodeId: string;
  /** Куда грузить новые файлы; по умолчанию — папка статьи. */
  filesFolder?: string;
  /** Документ BlockNote (массив блоков); null или пусто — пустой текст. */
  initial: unknown[] | null;
  editable: boolean;
  onChange?: (doc: unknown[]) => void;
  /** Заголовки — для оглавления. */
  onHeadings?: (headings: KbHeading[]) => void;
  onPickArticle?: () => Promise<KbArticleLink | null>;
  onPickHeading?: (headings: KbHeading[]) => Promise<KbArticleLink | null>;
  /** Документ, каким его открыли, — точка отсчёта правок. */
  onReady?: (doc: unknown[]) => void;
  /** Чек-лист у читателя: свои отметки (kb_checks). */
  checks?: { checked: Set<string>; onToggle: (blockId: string) => void };
  /** Что показать, пока грузится редактор, если лёгкий показ документ не берёт. */
  loading?: React.ReactNode;
};

export function KbContent({ loading = null, ...props }: KbContentProps) {
  const { initial, editable, nodeId } = props;
  const parsed = useMemo(() => readerDocument(initial), [initial]);
  useReportProblem(parsed.ok ? null : parsed.problem, nodeId);

  // Прежний показ: редактор «только для чтения»; не открыл и он — упрощённо.
  const legacy = (
    <ReaderBoundary
      key="legacy"
      resetKey={initial}
      label="Редактор не открыл документ — текст показан упрощённо"
      fallback={<LooseReader {...props} />}
    >
      <Suspense fallback={loading}>
        <KeepScroll nodeId={nodeId}>
          <KbDocument {...props} editable={false} />
        </KeepScroll>
      </Suspense>
    </ReaderBoundary>
  );

  if (!editable) {
    if (!parsed.ok) return legacy;
    return (
      <ReaderBoundary
        resetKey={initial}
        label="Лёгкий показ упал — документ открыт редактором"
        fallback={legacy}
      >
        <KeepScroll nodeId={nodeId}>
          <KbReader
            nodeId={nodeId}
            blocks={parsed.blocks}
            source={initial}
            onHeadings={props.onHeadings}
            onReady={props.onReady}
            checks={props.checks}
          />
        </KeepScroll>
      </ReaderBoundary>
    );
  }
  return (
    <Suspense
      key="edit"
      fallback={
        parsed.ok ? (
          // Кусок редактора ещё в пути — текст остаётся на экране.
          <ReaderBoundary
            resetKey={initial}
            label="Лёгкий показ упал — ждём редактор"
            fallback={loading}
          >
            <KeepScroll nodeId={nodeId}>
              <KbReader nodeId={nodeId} blocks={parsed.blocks} source={initial} inert />
            </KeepScroll>
          </ReaderBoundary>
        ) : (
          loading
        )
      }
    >
      <KeepScroll nodeId={nodeId}>
        <KbDocument {...props} />
      </KeepScroll>
    </Suspense>
  );
}

/**
 * Последняя страховка: документ не взял ни лёгкий показ, ни редактор. Весь
 * текст — на экране, незнакомые блоки — абзацами, сверху — пояснение.
 */
function LooseReader({ initial, nodeId, onHeadings, onReady, checks }: KbContentProps) {
  const blocks = useMemo(() => readerDocumentLoose(initial), [initial]);
  return (
    <ReaderBoundary
      resetKey={initial}
      label="Упрощённый показ упал"
      fallback={
        <p className="py-6 text-sm text-muted-foreground">
          Не удалось показать текст. Сообщите об ошибке — кнопка в правом нижнем углу.
        </p>
      }
    >
      <p className="mb-3 rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground">
        Часть содержимого показана упрощённо: в тексте есть блоки, которые портал не знает.
      </p>
      <KbReader
        nodeId={nodeId}
        blocks={blocks}
        source={initial}
        onHeadings={onHeadings}
        onReady={onReady}
        checks={checks}
      />
    </ReaderBoundary>
  );
}

/** Почему документ ушёл в прежний показ — в консоль. */
function useReportProblem(problem: string | null, nodeId: string) {
  useEffect(() => {
    if (problem) console.warn(`Лёгкий показ: документ ${nodeId} открыт редактором — ${problem}`);
  }, [problem, nodeId]);
}

/**
 * Место прокрутки при смене показа (лёгкий ↔ редактор): уходящий показ
 * запоминает верхний видимый блок, пришедший — ставит его туда же
 * (lib/kb/scroll-keep.ts). Обёртка в раскладке не участвует.
 */
function KeepScroll({ nodeId, children }: { nodeId: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    let frames = 0;
    let raf = 0;
    // Редактор дорисовывает блоки ещё кадр-другой — место держим и на них.
    const settle = () => {
      if (!restoreKbScroll(nodeId, el) || ++frames > 3) return;
      raf = window.requestAnimationFrame(settle);
    };
    settle();
    return () => {
      window.cancelAnimationFrame(raf);
      captureKbScroll(nodeId, el);
    };
  }, [nodeId]);
  return (
    <div ref={ref} className="contents">
      {children}
    </div>
  );
}

const UNSET = Symbol("unset");
type BoundaryState = { failed: boolean; key: unknown };

/** Показ упал на документе — показываем его следующим способом (`fallback`). */
class ReaderBoundary extends Component<
  { resetKey: unknown; label: string; fallback: React.ReactNode; children: React.ReactNode },
  BoundaryState
> {
  state: BoundaryState = { failed: false, key: UNSET };

  static getDerivedStateFromError(): Partial<BoundaryState> {
    return { failed: true };
  }

  static getDerivedStateFromProps(
    props: { resetKey: unknown },
    state: BoundaryState,
  ): Partial<BoundaryState> | null {
    if (!state.failed) return null;
    // Запоминаем, на каком документе упали; пришёл другой — пробуем снова.
    if (state.key === UNSET) return { key: props.resetKey };
    return state.key !== props.resetKey ? { failed: false, key: UNSET } : null;
  }

  componentDidCatch(error: unknown) {
    console.error(this.props.label, error);
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

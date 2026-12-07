import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { useConfirm } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { FieldHint } from "@/components/ui/field-hint";
import { InfoNote } from "@/components/ui/form-field";
import { supabase } from "@/integrations/supabase/client";
import { plural } from "@/lib/kb/analytics";
import { invalidateKb, KB_TEMPLATES_KEY } from "@/lib/kb/data";
import { kbArticleFolder, kbTemplateFolder, uploadKbFile } from "@/lib/kb/files";
import {
  documentMentionsPlatrum,
  documentPlatrumIds,
  platrumIdFromFileName,
  replacePlatrumRefs,
} from "@/lib/kb/platrum";
import { readZip } from "@/lib/kb/zip-read";
import { unwrap } from "@/lib/query";

type Doc = {
  kind: "node" | "draft" | "template";
  id: string;
  base_id: string | null;
  title: string;
  content: unknown[];
};

const KIND_LABEL: Record<Doc["kind"], string> = {
  node: "статья",
  draft: "черновик",
  template: "шаблон",
};

const TIP =
  "Разовый перенос (декабрь 2026): при переносе из Platrum картинки статей остались текстом со ссылкой на Platrum. Квадратики-чекбоксы опросных листов (13×13) станут «☐», остальные картинки — загружаются из архива, который собрали из Platrum (файлы с именем <id>.png), и встают в статью блоком «Картинка». Меняются опубликованный текст, черновики и шаблоны; новая версия статьи не создаётся, отметки о прочтении остаются.";

const MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
};

type Report = {
  docs: number;
  checkboxes: number;
  images: number;
  failed: string[];
  left: string[];
};

/**
 * «Картинки из Platrum» в «Управление» → «Знания» (администратору баз
 * знаний): найти ссылки на Platrum (RPC kb_platrum_docs), выбрать архив
 * картинок и перенести. Логика замены — lib/kb/platrum.ts.
 */
export function KbPlatrumImagesCard() {
  const qc = useQueryClient();
  const { confirm, confirmDialog } = useConfirm();
  const fileRef = useRef<HTMLInputElement>(null);
  const [docs, setDocs] = useState<Doc[] | null>(null);
  const [files, setFiles] = useState<Map<string, File> | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [report, setReport] = useState<Report | null>(null);

  const scan = async () => {
    setBusy("Ищу ссылки на Platrum…");
    setReport(null);
    try {
      setDocs(await unwrap<Doc[]>(supabase.rpc("kb_platrum_docs")));
    } catch (e) {
      toast.error(`Не удалось найти: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(null);
    }
  };

  const pickArchive = async (file: File | undefined) => {
    if (!file) return;
    setBusy("Читаю архив…");
    try {
      const entries = await readZip(await file.arrayBuffer());
      const map = new Map<string, File>();
      for (const e of entries) {
        const id = platrumIdFromFileName(e.name);
        if (!id) continue;
        const ext = e.name.split(".").pop()?.toLowerCase() ?? "png";
        const name = e.name.split("/").pop() ?? e.name;
        map.set(id, new File([e.data as BlobPart], name, { type: MIME[ext] ?? "image/png" }));
      }
      setFiles(map);
      if (!map.size) toast.error("В архиве нет картинок с именем <id>.png");
    } catch (e) {
      toast.error(`Не удалось прочитать архив: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(null);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  // Сводка: какие картинки нужны и какие есть в архиве.
  const refs = new Map<string, { checkbox: boolean; docs: Set<string> }>();
  for (const d of docs ?? []) {
    for (const r of documentPlatrumIds(d.content)) {
      const cur = refs.get(r.id) ?? { checkbox: true, docs: new Set<string>() };
      cur.checkbox = cur.checkbox && r.checkbox && !files?.has(r.id);
      cur.docs.add(d.title || "Без названия");
      refs.set(r.id, cur);
    }
  }
  const pictures = [...refs.entries()].filter(([, v]) => !v.checkbox);
  const checkboxIds = [...refs.values()].filter((v) => v.checkbox).length;
  const missing = files ? pictures.filter(([id]) => !files.has(id)) : [];

  const run = async () => {
    if (!docs || !files) return;
    const ok = await confirm({
      title: "Перенести картинки из Platrum?",
      description: `Изменятся ${plural(docs.length, ["документ", "документа", "документов"])}: квадратики станут «☐», картинки из архива загрузятся в статьи. Лучше делать, когда статьи никто не редактирует.`,
      confirmLabel: "Перенести",
      destructive: false,
    });
    if (!ok) return;
    const rep: Report = { docs: 0, checkboxes: 0, images: 0, failed: [], left: [] };
    // Один файл — один раз на папку: статья и её черновик делят папку.
    const uploaded = new Map<string, string>();
    try {
      for (const [i, d] of docs.entries()) {
        setBusy(`Документ ${i + 1} из ${docs.length}: ${d.title || "Без названия"}`);
        const label = `${d.title || "Без названия"} (${KIND_LABEL[d.kind]})`;
        try {
          const folder =
            d.kind === "template" ? kbTemplateFolder(d.id) : kbArticleFolder(d.base_id ?? "", d.id);
          const urls = new Map<string, string>();
          for (const r of documentPlatrumIds(d.content)) {
            const file = files.get(r.id);
            if (!file) continue;
            const key = `${folder}|${r.id}`;
            let url = uploaded.get(key);
            if (!url) {
              url = await uploadKbFile(folder, file);
              uploaded.set(key, url);
            }
            urls.set(r.id, url);
          }
          const res = replacePlatrumRefs(d.content, { imageUrl: (id) => urls.get(id) });
          if (res.checkboxes + res.images > 0) {
            const q =
              d.kind === "node"
                ? supabase.from("kb_nodes").update({ content: res.doc }).eq("id", d.id)
                : d.kind === "draft"
                  ? supabase.from("kb_drafts").update({ content: res.doc }).eq("node_id", d.id)
                  : supabase.from("kb_templates").update({ content: res.doc }).eq("id", d.id);
            const { error } = await q;
            if (error) throw new Error(error.message);
            rep.docs++;
            rep.checkboxes += res.checkboxes;
            rep.images += res.images;
          }
          if (documentMentionsPlatrum(res.doc)) rep.left.push(label);
        } catch (e) {
          rep.failed.push(`${label}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    } finally {
      setBusy(null);
      setReport(rep);
      await Promise.all([invalidateKb(qc), qc.invalidateQueries({ queryKey: [KB_TEMPLATES_KEY] })]);
    }
    if (rep.failed.length) toast.error("Часть документов не перенеслась — список в карточке");
    else toast.success("Картинки из Platrum перенесены");
    setDocs(null);
  };

  return (
    <section className="rounded-lg border bg-background p-4">
      <h2 className="mb-2 flex items-center gap-1 text-sm font-semibold">
        Картинки из Platrum
        <FieldHint>{TIP}</FieldHint>
      </h2>
      <p className="mb-3 text-sm text-muted-foreground">
        Найти в статьях картинки, которые после переноса остались ссылками на Platrum, и перенести
        их на портал.
      </p>

      {docs && (
        <div className="mb-3 space-y-1 text-sm">
          {docs.length === 0 ? (
            <p>Ссылок на Platrum в статьях, черновиках и шаблонах нет.</p>
          ) : (
            <>
              <p>
                Документов со ссылками: {docs.length} (
                {plural(docs.filter((d) => d.kind === "node").length, [
                  "статья",
                  "статьи",
                  "статей",
                ])}
                , черновиков — {docs.filter((d) => d.kind === "draft").length}, шаблонов —{" "}
                {docs.filter((d) => d.kind === "template").length}).
              </p>
              <p>
                Квадратиков-чекбоксов: {checkboxIds} · картинок: {pictures.length}
                {files && `, в архиве из них — ${pictures.length - missing.length}`}.
              </p>
            </>
          )}
        </div>
      )}

      {files && (
        <p className="mb-3 text-sm">
          Архив: {plural(files.size, ["картинка", "картинки", "картинок"])}.
        </p>
      )}

      {missing.length > 0 && (
        <InfoNote variant="warning" className="mb-3">
          Нет в архиве ({missing.length}) — эти картинки останутся ссылками:
          <ul className="mt-1 list-disc pl-5">
            {missing.slice(0, 20).map(([id, v]) => (
              <li key={id} className="break-all">
                {id} — {[...v.docs].join(", ")}
              </li>
            ))}
            {missing.length > 20 && <li>и ещё {missing.length - 20}</li>}
          </ul>
        </InfoNote>
      )}

      {report && (
        <InfoNote
          variant={report.failed.length || report.left.length ? "warning" : "info"}
          className="mb-3"
        >
          Изменено документов: {report.docs}; «☐» вместо квадратиков: {report.checkboxes}; картинок
          перенесено: {report.images}.
          {report.left.length > 0 && (
            <>
              <br />
              Ссылки на Platrum остались в: {report.left.join("; ")}.
            </>
          )}
          {report.failed.length > 0 && (
            <>
              <br />
              Ошибки: {report.failed.join("; ")}.
            </>
          )}
        </InfoNote>
      )}

      {busy && <p className="mb-3 text-sm text-muted-foreground">{busy}</p>}

      <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={!!busy} onClick={scan}>
          {docs ? "Найти заново" : "Найти ссылки"}
        </Button>
        {docs && docs.length > 0 && (
          <>
            <Button variant="outline" disabled={!!busy} onClick={() => fileRef.current?.click()}>
              {files ? "Другой архив" : "Выбрать архив картинок"}
            </Button>
            <Button disabled={!!busy} onClick={run}>
              Перенести
            </Button>
          </>
        )}
        <input
          ref={fileRef}
          type="file"
          accept=".zip,application/zip"
          className="hidden"
          onChange={(e) => pickArchive(e.target.files?.[0])}
        />
      </div>
      {confirmDialog}
    </section>
  );
}

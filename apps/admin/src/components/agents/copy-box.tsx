import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { copyText } from "@/lib/copy-text";
import { cn } from "@/lib/utils";

/** Строка или команда, которую копируют: моноширинный текст и кнопка «Скопировать». */
export function CopyBox({
  value,
  label,
  className,
}: {
  value: string;
  /** Что это — для скринридера и подсказки кнопки. */
  label: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (await copyText(value)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } else {
      toast.error("Не удалось скопировать — выделите текст и скопируйте вручную");
    }
  };
  return (
    <div className={cn("flex items-start gap-2 rounded-lg border bg-muted/40 p-2 pl-3", className)}>
      <pre className="min-w-0 flex-1 self-center overflow-x-auto font-mono text-xs leading-relaxed whitespace-pre-wrap break-all select-all">
        {value}
      </pre>
      <Button
        variant="outline"
        size="icon-sm"
        className="shrink-0"
        aria-label={`Скопировать: ${label}`}
        title="Скопировать"
        onClick={() => void copy()}
      >
        {copied ? <Check className="text-emerald-600" /> : <Copy />}
      </Button>
    </div>
  );
}

/**
 * Картинка группы или канала (решение владельца 2026-12-17,
 * db/migrations/2026-12-17_zz_chat_photo.sql): кружок с картинкой и кнопки
 * «Выбрать картинку» / «Убрать». В окне нового чата файл держится до
 * «Создать» (`ChatPhotoDraft`), в сведениях чата — `ChatPhotoSettings`
 * ставит сразу (владелец и админы).
 */
import { useEffect, useRef, useState } from "react";
import { ImagePlus, Loader2 } from "lucide-react";
import { toast } from "sonner";

import { ChatAvatar } from "@/components/chats/chat-avatar";
import { Button } from "@/components/ui/button";
import { chatErrorText, setChatPhoto } from "@/lib/chats/data";
import { uploadChatPhoto } from "@/lib/chats/files";
import type { ChatRow } from "@/lib/chats/types";

function PhotoButtons({
  hasPhoto,
  busy,
  onPick,
  onRemove,
}: {
  hasPhoto: boolean;
  busy: boolean;
  onPick: (file: File) => void;
  onRemove: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="outline" size="sm" disabled={busy} onClick={() => input.current?.click()}>
        {busy ? <Loader2 className="animate-spin" /> : <ImagePlus />}
        {hasPhoto ? "Сменить картинку" : "Выбрать картинку"}
      </Button>
      {hasPhoto && (
        <Button variant="ghost" size="sm" disabled={busy} onClick={onRemove}>
          Убрать
        </Button>
      )}
      <input
        ref={input}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          if (!file.type.startsWith("image/")) {
            toast.error("Выберите картинку");
            return;
          }
          onPick(file);
        }}
      />
    </div>
  );
}

/** Окно нового чата: картинка выбирается заранее, загружается после создания. */
export function ChatPhotoDraft({
  file,
  onChange,
}: {
  file: File | null;
  onChange: (file: File | null) => void;
}) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!file) {
      setUrl(null);
      return;
    }
    const u = URL.createObjectURL(file);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);
  return (
    <div className="flex items-center gap-3">
      {url ? (
        <img src={url} alt="" className="size-14 shrink-0 rounded-full bg-muted object-cover" />
      ) : (
        <span className="flex size-14 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <ImagePlus className="size-6" />
        </span>
      )}
      <PhotoButtons
        hasPhoto={!!file}
        busy={false}
        onPick={onChange}
        onRemove={() => onChange(null)}
      />
    </div>
  );
}

/** Сведения группы или канала: сменить и убрать картинку (владелец и админы). */
export function ChatPhotoSettings({
  chat,
  title,
  onSaved,
}: {
  chat: ChatRow;
  title: string;
  onSaved: () => Promise<unknown>;
}) {
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await fn();
      await onSaved();
      toast.success(done);
    } catch (e) {
      toast.error(chatErrorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex items-center gap-3">
      <ChatAvatar chat={chat} title={title} />
      <PhotoButtons
        hasPhoto={!!chat.settings?.photo}
        busy={busy}
        onPick={(file) =>
          void run(
            async () => setChatPhoto(chat.id, await uploadChatPhoto(chat.id, file)),
            "Картинка обновлена",
          )
        }
        onRemove={() => void run(() => setChatPhoto(chat.id, null), "Картинка убрана")}
      />
    </div>
  );
}

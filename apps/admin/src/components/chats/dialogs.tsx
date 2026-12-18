/**
 * Окна чатов: «Кто прочитал», «Переслать», новый личный чат, группа, чат
 * подразделения и канал,
 * папка (название и чаты), выбор людей с поиском.
 */
import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Loader2, Users } from "lucide-react";
import { toast } from "sonner";

import { ChatAvatar } from "@/components/chats/chat-avatar";
import { ChatPhotoDraft } from "@/components/chats/chat-photo";
import { StaffAvatar } from "@/components/employee-photo";
import { useConfirm } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { SearchInput } from "@/components/ui/search-input";
import { chatMatches, chatTitle } from "@/lib/chats/content";
import { SourcesEditor } from "@/components/chats/chat-sources";
import { Textarea } from "@/components/ui/textarea";
import {
  chatErrorText,
  chatListQuery,
  chatRpc,
  createChatEx,
  createGroup,
  openDirect,
} from "@/lib/chats/data";
import { usePeople } from "@/lib/chats/people";
import { applyChatPhoto } from "@/lib/chats/photo";
import type { ChatMessage, ChatRow, ChatSource } from "@/lib/chats/types";
import { matchPerson } from "@/lib/company";
import { cn } from "@/lib/utils";

// ---- Выбор людей ----------------------------------------------------------------

/**
 * Подпись человека в списке: должность, город, подразделение. Город — только у
 * тех, у кого он один-два (собственник, сотрудник клуба): у сотрудника УК с
 * ролью во всех клубах первый попавшийся город сбивал с толку.
 */
function personSubtitle(p: {
  position_name: string | null;
  units: { name: string }[];
  cities: string[];
}): string {
  const city = p.cities.length > 0 && p.cities.length <= 2 ? p.cities.join(", ") : null;
  return [p.position_name, city, p.units[0]?.name].filter(Boolean).join(" · ");
}

export function PeoplePicker({
  selected,
  onToggle,
  exclude = [],
  single = false,
  autoFocus = true,
  busyId = null,
  onAddMany,
}: {
  selected: string[];
  onToggle: (id: string) => void;
  exclude?: string[];
  single?: boolean;
  /** Курсор в поиск. В форме с названием — нет: курсор стоит в названии. */
  autoFocus?: boolean;
  /** Кого открываем (личный чат): у строки — индикатор, остальные ждут. */
  busyId?: string | null;
  /**
   * Добавить сразу всех найденных («Собственники», город, отдел) — кнопка под
   * поиском. Без него выбирают по одному.
   */
  onAddMany?: (ids: string[]) => void;
}) {
  const { people, loading } = usePeople();
  const [q, setQ] = useState("");
  const list = useMemo(
    () => people.filter((p) => !exclude.includes(p.user_id) && matchPerson(p, q)).slice(0, 200),
    [people, q, exclude],
  );
  const rest = useMemo(
    () => list.filter((p) => !selected.includes(p.user_id)).map((p) => p.user_id),
    [list, selected],
  );
  const canAddMany = !!onAddMany && !single && q.trim().length > 1 && rest.length > 1;
  return (
    <div className="space-y-2">
      <SearchInput
        value={q}
        onChange={setQ}
        placeholder="Имя, должность, отдел, город"
        autoFocus={autoFocus}
      />
      {canAddMany && (
        <button
          type="button"
          className="flex w-full items-center gap-2 rounded-md border border-dashed px-3 py-2 text-left text-sm font-medium hover:bg-muted"
          onClick={() => onAddMany?.(rest)}
        >
          <Users className="size-4 shrink-0 text-muted-foreground" />
          Выбрать всех найденных ({rest.length})
        </button>
      )}
      <div className="max-h-80 overflow-y-auto rounded-md border">
        {loading ? (
          <div className="flex h-24 items-center justify-center">
            <Loader2 className="size-4 animate-spin text-muted-foreground" />
          </div>
        ) : list.length === 0 ? (
          <p className="p-4 text-center text-sm text-muted-foreground">Никого не нашли</p>
        ) : (
          list.map((p) => {
            const on = selected.includes(p.user_id);
            return (
              <button
                key={p.user_id}
                type="button"
                onClick={() => {
                  onToggle(p.user_id);
                  // Нашли одного и выбрали — поиск очищается: следующего набирают сразу.
                  if (!single && !on && list.length === 1) setQ("");
                }}
                disabled={!!busyId}
                className={cn(
                  "flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-muted",
                  on && "bg-muted",
                  busyId && busyId !== p.user_id && "opacity-50",
                )}
              >
                <StaffAvatar value={p.avatar_url} name={p.full_name} className="size-8 text-xs" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{p.full_name}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {personSubtitle(p)}
                  </span>
                </span>
                {busyId === p.user_id && (
                  <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground" />
                )}
                {!single && (
                  <span
                    className={cn(
                      "flex size-5 shrink-0 items-center justify-center rounded-full border",
                      on && "border-selected bg-selected text-selected-foreground",
                    )}
                  >
                    {on && <Check className="size-3.5" />}
                  </span>
                )}
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}

// ---- Новый чат ------------------------------------------------------------------

/** Что создаём: личный чат, группа, чат подразделения (состав из оргструктуры), канал. */
export type NewChatMode = "direct" | "group" | "unit" | "channel";

export function NewChatDialog({
  mode,
  onClose,
  onOpened,
}: {
  mode: NewChatMode | null;
  onClose: () => void;
  onOpened: (chatId: string) => void;
}) {
  return (
    <Dialog open={!!mode} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex max-h-[92dvh] flex-col sm:max-w-lg">
        {mode && <NewChatForm key={mode} mode={mode} onClose={onClose} onOpened={onOpened} />}
      </DialogContent>
    </Dialog>
  );
}

const NEW_CHAT_TEXT = {
  group: {
    title: "Новая группа",
    description: "Название и участники. Позже участников можно добавить и убрать.",
    submit: "Создать группу",
    placeholder: "Например, Отдел развития",
  },
  unit: {
    title: "Чат подразделения",
    description:
      "Участники — из оргструктуры: новые сотрудники подразделения попадают в чат сами, ушедшие — уходят.",
    submit: "Создать чат",
    placeholder: "Например, Отдел развития",
  },
  channel: {
    title: "Новый канал",
    description:
      "Объявления: пишут только администраторы канала, у каждого поста — «Прочитал» и список, кто ещё не прочитал.",
    submit: "Создать канал",
    placeholder: "Например, Новости Lady Stretch",
  },
} as const;

function NewChatForm({
  mode,
  onClose,
  onOpened,
}: {
  mode: NewChatMode;
  onClose: () => void;
  onOpened: (chatId: string) => void;
}) {
  const qc = useQueryClient();
  const [selected, setSelected] = useState<string[]>([]);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [photo, setPhoto] = useState<File | null>(null);
  // Состав по умолчанию пуст: «Вся компания» у канала и первое подразделение
  // «с подразделениями ниже» у чата разослали бы чат почти всем сотрудникам
  // одним нажатием «Создать». Кого добавить — выбирают явно.
  const [sources, setSources] = useState<ChatSource[]>([]);
  const [busy, setBusy] = useState(false);
  const [opening, setOpening] = useState<string | null>(null);
  const [titleError, setTitleError] = useState("");
  const [sourceError, setSourceError] = useState("");
  const { confirm, confirmDialog } = useConfirm();

  const openWith = async (id: string) => {
    setBusy(true);
    setOpening(id);
    try {
      const chatId = await openDirect(id);
      await qc.invalidateQueries({ queryKey: ["chat_list"] });
      onOpened(chatId);
      onClose();
    } catch (e) {
      toast.error(chatErrorText(e));
    } finally {
      setBusy(false);
      setOpening(null);
    }
  };

  const create = async () => {
    if (busy) return;
    const noTitle = !title.trim();
    const noUnit = mode === "unit" && !sources.some((x) => x.kind === "unit" && x.unit_id);
    setTitleError(
      noTitle ? (mode === "channel" ? "Укажите название канала" : "Укажите название") : "",
    );
    setSourceError(noUnit ? "Выберите подразделение" : "");
    if (noTitle || noUnit) return;
    const what = mode === "channel" ? "канале" : mode === "unit" ? "чате" : "группе";
    if (selected.length === 0 && sources.length === 0) {
      const ok = await confirm({
        title: "Создать без участников?",
        description: `В ${what} будете только вы. Участников можно добавить позже — в сведениях о чате.`,
        confirmLabel: "Создать",
        destructive: false,
      });
      if (!ok) return;
    } else if (sources.some((x) => x.kind === "all")) {
      const ok = await confirm({
        title: "Добавить всю компанию?",
        description: `В ${what} окажутся все люди портала, и каждый получит уведомления о сообщениях.`,
        confirmLabel: "Создать",
        destructive: false,
      });
      if (!ok) return;
    }
    setBusy(true);
    try {
      const chatId =
        mode === "group"
          ? await createGroup(title.trim(), selected)
          : await createChatEx({
              title: title.trim(),
              description: description.trim() || undefined,
              channel: mode === "channel",
              members: selected,
              sources,
            });
      await applyChatPhoto(chatId, photo);
      await qc.invalidateQueries({ queryKey: ["chat_list"] });
      onOpened(chatId);
      onClose();
    } catch (e) {
      toast.error(chatErrorText(e));
    } finally {
      setBusy(false);
    }
  };

  if (mode === "direct") {
    return (
      <>
        <DialogHeader>
          <DialogTitle>Новый личный чат</DialogTitle>
          <DialogDescription>Выберите, кому написать.</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <PeoplePicker
            selected={[]}
            single
            busyId={opening}
            onToggle={(id) => !busy && void openWith(id)}
          />
        </DialogBody>
      </>
    );
  }
  const text = NEW_CHAT_TEXT[mode];
  return (
    <>
      <DialogHeader>
        <DialogTitle>{text.title}</DialogTitle>
        <DialogDescription>{text.description}</DialogDescription>
      </DialogHeader>
      <DialogBody className="space-y-4">
        <FormField label="Название" required error={titleError || undefined}>
          <Input
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
              setTitleError("");
            }}
            maxLength={100}
            placeholder={text.placeholder}
            autoFocus
          />
        </FormField>
        <FormField label="Картинка" optional htmlFor={null}>
          <ChatPhotoDraft file={photo} onChange={setPhoto} />
        </FormField>
        {mode !== "group" && (
          <>
            <FormField label="Описание" optional>
              <Textarea
                rows={2}
                maxLength={1000}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </FormField>
            <FormField
              label="Состав из оргструктуры"
              required={mode === "unit"}
              error={sourceError || undefined}
              hint={
                mode === "channel" ? "Можно оставить пустым и добавить людей вручную" : undefined
              }
              htmlFor={null}
            >
              <SourcesEditor
                value={sources}
                onChange={(v) => {
                  setSources(v);
                  setSourceError("");
                }}
              />
            </FormField>
          </>
        )}
        <FormField
          label={`${mode === "group" ? "Участники" : "Ещё участники вручную"}${
            selected.length ? ` · ${selected.length}` : ""
          }`}
          optional={mode !== "group"}
          htmlFor={null}
        >
          <PeoplePicker
            selected={selected}
            autoFocus={false}
            onToggle={(id) =>
              setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]))
            }
          />
        </FormField>
      </DialogBody>
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          Отмена
        </Button>
        <Button disabled={busy} onClick={() => void create()}>
          {busy && <Loader2 className="animate-spin" />} {text.submit}
        </Button>
      </DialogFooter>
      {confirmDialog}
    </>
  );
}

// ---- Добавить участников --------------------------------------------------------

export function AddMembersDialog({
  chatId,
  existing,
  open,
  onClose,
}: {
  chatId: string;
  existing: string[];
  open: boolean;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const add = async () => {
    setBusy(true);
    try {
      await chatRpc("chat_members_add", { p_chat: chatId, p_users: selected });
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["chat_members", chatId] }),
        qc.invalidateQueries({ queryKey: ["chat_list"] }),
      ]);
      setSelected([]);
      onClose();
    } catch (e) {
      toast.error(chatErrorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Добавить участников</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <PeoplePicker
            selected={selected}
            exclude={existing}
            onToggle={(id) =>
              setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]))
            }
          />
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Отмена
          </Button>
          <Button disabled={busy || selected.length === 0} onClick={() => void add()}>
            {busy && <Loader2 className="animate-spin" />} Добавить
            {selected.length ? ` (${selected.length})` : ""}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---- Кто прочитал ---------------------------------------------------------------

export function ReceiptsDialog({
  message,
  onClose,
}: {
  message: ChatMessage | null;
  onClose: () => void;
}) {
  const { name, person } = usePeople();
  const { data, isLoading } = useQuery({
    queryKey: ["chat_receipts", message?.id],
    queryFn: () =>
      chatRpc<{ read: string[]; total: number }>("chat_read_receipts", { p_message: message!.id }),
    enabled: !!message,
  });
  return (
    <Dialog open={!!message} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Кто прочитал</DialogTitle>
          {data && (
            <DialogDescription>
              Прочитали {data.read.length} из {Number(data.total)}
            </DialogDescription>
          )}
        </DialogHeader>
        <DialogBody>
          {isLoading ? (
            <Loader2 className="mx-auto size-5 animate-spin text-muted-foreground" />
          ) : data && data.read.length > 0 ? (
            <ul className="space-y-2">
              {data.read.map((id) => (
                <li key={id} className="flex items-center gap-2 text-sm">
                  <StaffAvatar
                    value={person(id)?.avatar_url}
                    name={name(id)}
                    className="size-7 text-xs"
                  />
                  {name(id)}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">Пока никто не прочитал.</p>
          )}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

// ---- Переслать ------------------------------------------------------------------

export function ForwardDialog({
  messages,
  onClose,
}: {
  messages: ChatMessage[] | null;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const { data: chats = [] } = useQuery(chatListQuery);
  const { name } = usePeople();
  const [q, setQ] = useState("");
  const [to, setTo] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const list = chats.filter((c) => chatMatches(chatTitle(c, name), q));

  const send = async () => {
    setBusy(true);
    try {
      await chatRpc("chat_forward", { p_messages: messages!.map((m) => m.id), p_to: to });
      await qc.invalidateQueries({ queryKey: ["chat_list"] });
      toast.success(to.length > 1 ? `Переслано в ${to.length} чата` : "Переслано");
      setTo([]);
      onClose();
    } catch (e) {
      toast.error(chatErrorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={!!messages} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Переслать</DialogTitle>
          <DialogDescription>Выберите чаты — можно несколько.</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-2">
          <SearchInput value={q} onChange={setQ} placeholder="Поиск чата" autoFocus />
          <div className="max-h-80 overflow-y-auto rounded-md border">
            {list.map((c) => {
              const t = chatTitle(c, name);
              const on = to.includes(c.id);
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() =>
                    setTo((s) => (on ? s.filter((x) => x !== c.id) : [...s, c.id].slice(0, 20)))
                  }
                  className={cn(
                    "flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-muted",
                    on && "bg-muted",
                  )}
                >
                  <ChatAvatar chat={c} title={t} size="sm" />
                  <span className="min-w-0 flex-1 truncate text-sm font-medium">{t}</span>
                  <span
                    className={cn(
                      "flex size-5 shrink-0 items-center justify-center rounded-full border",
                      on && "border-selected bg-selected text-selected-foreground",
                    )}
                  >
                    {on && <Check className="size-3.5" />}
                  </span>
                </button>
              );
            })}
          </div>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Отмена
          </Button>
          <Button disabled={busy || to.length === 0} onClick={() => void send()}>
            {busy && <Loader2 className="animate-spin" />} Переслать
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---- Папка ----------------------------------------------------------------------

export function FolderDialog({
  folder,
  onClose,
  onCreated,
}: {
  /** null — закрыто, {} — новая папка. */
  folder: { id?: string; title?: string; chat_ids?: string[] } | null;
  onClose: () => void;
  /** Новая папка создана — меню открывает её. */
  onCreated?: (id: string) => void;
}) {
  return (
    <Dialog open={!!folder} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        {folder && (
          <FolderForm
            key={folder.id ?? "new"}
            folder={folder}
            onClose={onClose}
            onCreated={onCreated}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function FolderForm({
  folder,
  onClose,
  onCreated,
}: {
  folder: { id?: string; title?: string; chat_ids?: string[] };
  onClose: () => void;
  onCreated?: (id: string) => void;
}) {
  const qc = useQueryClient();
  const { data: chats = [] } = useQuery(chatListQuery);
  const { name } = usePeople();
  const [title, setTitle] = useState(folder.title ?? "");
  const [ids, setIds] = useState<string[]>(folder.chat_ids ?? []);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [titleError, setTitleError] = useState("");
  const list = chats.filter((c: ChatRow) => chatMatches(chatTitle(c, name), q));

  const save = async () => {
    if (!title.trim()) {
      setTitleError("Укажите название папки");
      return;
    }
    setBusy(true);
    try {
      const id = await chatRpc<string>("chat_folder_save", {
        p_id: folder.id ?? null,
        p_title: title.trim(),
        p_chat_ids: ids,
      });
      await qc.invalidateQueries({ queryKey: ["chat_folders"] });
      toast.success(folder.id ? "Папка сохранена" : `Папка «${title.trim()}» создана`);
      if (!folder.id && id) onCreated?.(id);
      onClose();
    } catch (e) {
      toast.error(chatErrorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{folder.id ? "Папка" : "Новая папка"}</DialogTitle>
        <DialogDescription>Название и чаты, которые в неё входят.</DialogDescription>
      </DialogHeader>
      <DialogBody className="space-y-4">
        <FormField label="Название" required error={titleError || undefined}>
          <Input
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
              setTitleError("");
            }}
            maxLength={40}
            placeholder="Например, Партнёры"
            autoFocus
          />
        </FormField>
        <FormField label={`Чаты${ids.length ? ` · ${ids.length}` : ""}`} htmlFor={null}>
          <div className="space-y-2">
            <SearchInput value={q} onChange={setQ} placeholder="Поиск чата" />
            <div className="max-h-72 overflow-y-auto rounded-md border">
              {list.length === 0 ? (
                <p className="flex items-center justify-center gap-2 p-4 text-sm text-muted-foreground">
                  <Users className="size-4" /> Чатов нет
                </p>
              ) : (
                list.map((c) => {
                  const t = chatTitle(c, name);
                  const on = ids.includes(c.id);
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() =>
                        setIds((s) => (on ? s.filter((x) => x !== c.id) : [...s, c.id]))
                      }
                      className={cn(
                        "flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-muted",
                        on && "bg-muted",
                      )}
                    >
                      <ChatAvatar chat={c} title={t} size="sm" />
                      <span className="min-w-0 flex-1 truncate text-sm">{t}</span>
                      <span
                        className={cn(
                          "flex size-5 shrink-0 items-center justify-center rounded-full border",
                          on && "border-selected bg-selected text-selected-foreground",
                        )}
                      >
                        {on && <Check className="size-3.5" />}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </FormField>
      </DialogBody>
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          Отмена
        </Button>
        <Button disabled={busy} onClick={() => void save()}>
          {busy && <Loader2 className="animate-spin" />} Сохранить
        </Button>
      </DialogFooter>
    </>
  );
}

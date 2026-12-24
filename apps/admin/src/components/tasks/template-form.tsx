/**
 * Форма шаблона задачи (решения владельца 2026-12-23 и 2026-12-24): название,
 * кому доступен (себе, проекту, выбранным отделам, ролям и людям — с итоговым
 * списком, всем), описание шаблона, обязательные поля и сама задача впрок —
 * те же поля, что у новой, с файлами. Не личные шаблоны ведут люди с правом
 * роли «Шаблоны задач для всех» (`tasks.templates`).
 */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ImageIcon, Loader2, Plus } from "lucide-react";
import { toast } from "sonner";

import { useTargetName } from "@/components/access/reach-labels";
import { ReachResultButton } from "@/components/access/reach-result";
import { ReachTargetDialog } from "@/components/access/reach-target-dialog";
import { TargetChip } from "@/components/access/target-chip";
import { StaffAvatar } from "@/components/employee-photo";
import { PersonButton } from "@/components/people/person-card";
import { ImageUploadField } from "@/components/image-upload-field";
import { DescriptionField } from "@/components/description-field";
import { ProjectTag, TASK_SECTION } from "@/components/tasks/task-bits";
import { TaskDraftDetails, TaskDraftMain } from "@/components/tasks/task-draft-fields";
import { TaskUploadsSection } from "@/components/tasks/task-uploads";
import { TemplateImage } from "@/components/tasks/template-image";
import { useTaskDraft } from "@/components/tasks/use-task-draft";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogForm,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { ReachPeopleContext } from "@/hooks/use-reach-result";
import { useStaffProfile } from "@/hooks/use-staff-profile";
import { useTaskUploads } from "@/hooks/use-task-uploads";
import { usePeople } from "@/lib/chats/people";
import { formatDateTime } from "@/lib/format";
import { formatUpdatedAgo } from "@/lib/kb/analytics";
import { remindRequired } from "@/lib/required-fields";
import { hasRight } from "@/lib/admin-access";
import { targetKey, type ReachTarget } from "@/lib/people-reach";
import { projectsQuery, taskAction, taskErrorText, templatePeopleQuery } from "@/lib/tasks/data";
import { TEMPLATE_IMAGE_SIZE, uploadTemplateImage } from "@/lib/tasks/template-image";
import { TEMPLATE_FIELDS } from "@/lib/tasks/templates";
import type { TaskTemplate, TemplateField } from "@/lib/tasks/types";
import { cn } from "@/lib/utils";

const FILES_LIMIT = 20;

export function TemplateDialog({
  editing,
  onClose,
}: {
  editing: TaskTemplate | "new" | null;
  onClose: () => void;
}) {
  const { data: profile } = useStaffProfile();
  return (
    <Dialog open={!!editing} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex max-h-[92dvh] flex-col gap-0 p-0 sm:max-w-4xl">
        {editing && profile && (
          <TemplateForm
            key={editing === "new" ? "new" : editing.id}
            me={profile.id}
            initial={editing === "new" ? null : editing}
            onClose={onClose}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function TemplateForm({
  me,
  initial,
  onClose,
}: {
  me: string;
  initial: TaskTemplate | null;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const access = useAdminAccess();
  const { data: projects = [] } = useQuery(projectsQuery);
  const draft = useTaskDraft(initial?.task ?? { title: "" });
  const uploads = useTaskUploads(me, initial?.task.files);
  const [name, setName] = useState(initial?.name ?? "");
  const [scope, setScope] = useState<TaskTemplate["scope"]>(initial?.scope ?? "personal");
  const [projectId, setProjectId] = useState(initial?.project_id ?? "");
  const [targets, setTargets] = useState<ReachTarget[]>(initial?.targets ?? []);
  const [description, setDescription] = useState(initial?.description ?? "");
  const [required, setRequired] = useState<TemplateField[]>(initial?.required ?? []);
  const [image, setImage] = useState(initial?.image ?? null);
  const [imagePending, setImagePending] = useState(false);
  const [saving, setSaving] = useState(false);
  // Пробовали сохранить без обязательных полей — они красные.
  const [tried, setTried] = useState(false);
  // Шаблоны не только для себя — право роли «Шаблоны задач для всех».
  const forAll = hasRight(access, "tasks.templates") || hasRight(access, "portal.admin");
  // Шаблон проекта ведут его владелец и модераторы.
  const managed = projects.filter(
    (p) =>
      !p.archived_at &&
      (hasRight(access, "tasks.admin") ||
        p.my_role === "owner" ||
        p.my_role === "moderator" ||
        p.id === initial?.project_id),
  );
  const scopes = [
    { value: "personal" as const, label: "Только мне" },
    ...(managed.length > 0 ? [{ value: "project" as const, label: "Проекту" }] : []),
    ...(forAll
      ? [
          { value: "custom" as const, label: "Выбранным" },
          { value: "shared" as const, label: "Всем" },
        ]
      : []),
  ];
  // У шаблона проекта проект задан — требовать его незачем.
  const fields = TEMPLATE_FIELDS.filter((f) => f.key !== "project" || scope !== "project");
  const active = required.filter((k) => fields.some((f) => f.key === k));

  const uploadImage = async (file: File) => {
    setImagePending(true);
    try {
      return await uploadTemplateImage(me, file);
    } finally {
      setImagePending(false);
    }
  };

  const noProject = scope === "project" && !projectId;
  const noTargets = scope === "custom" && targets.length === 0;

  const submit = async (form: HTMLFormElement) => {
    const empty = [
      ...(noProject ? ["Проект"] : []),
      ...(noTargets ? ["Отделы, роли и сотрудники"] : []),
      ...draft.missing(),
    ];
    if (empty.length) {
      setTried(true);
      return remindRequired(form, empty);
    }
    const task = draft.build();
    if (!task) return;
    if (imagePending) return void toast.info("Дождитесь загрузки картинки");
    if (uploads.pending)
      return void toast.info("Дождитесь загрузки файлов или уберите те, что не загрузились");
    if (uploads.files.length > FILES_LIMIT)
      return void toast.info(`В шаблоне — не больше ${FILES_LIMIT} файлов`);
    setSaving(true);
    try {
      await taskAction(qc, "task_template_save", {
        p_id: initial?.id ?? null,
        p: {
          name: (name.trim() || task.title).slice(0, 120),
          scope,
          project_id: scope === "project" ? projectId : null,
          targets: scope === "custom" ? targets : [],
          description: description.trim(),
          required: active,
          image,
          task: { ...task, files: uploads.files },
        },
      });
      uploads.keep();
      toast.success("Шаблон сохранён");
      onClose();
    } catch (e) {
      toast.error(taskErrorText(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <DialogForm onSubmit={(form) => void submit(form)}>
      <DialogHeader className="border-b px-4 py-4 sm:px-6">
        <DialogTitle>{initial ? "Шаблон задачи" : "Новый шаблон"}</DialogTitle>
        <DialogDescription>
          Заполните то, что в задаче всегда одинаково. При постановке всё можно поменять.
        </DialogDescription>
        {initial && <LastEdited template={initial} />}
      </DialogHeader>
      <DialogBody className="py-5">
        <div className="divide-y">
          <section className={cn(TASK_SECTION, "space-y-4")}>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <FormField label="Название шаблона" hint="Пусто — как у задачи">
                <Input
                  autoFocus
                  value={name}
                  maxLength={120}
                  placeholder="Например: открытие клуба"
                  onChange={(e) => setName(e.target.value)}
                />
              </FormField>
              {scopes.length > 1 && (
                <FormField label="Кому доступен" htmlFor={null}>
                  <SegmentedControl
                    aria-label="Кому доступен"
                    fullWidth
                    value={scope}
                    onChange={setScope}
                    options={scopes}
                  />
                </FormField>
              )}
            </div>
            <FormField
              label="Картинка шаблона"
              htmlFor={null}
              hint={`Квадратная, лучше от ${TEMPLATE_IMAGE_SIZE} × ${TEMPLATE_IMAGE_SIZE} px: PNG, JPG или WebP. У неквадратной края обрежутся. По картинке шаблон проще найти в списке.`}
            >
              <ImageUploadField
                upload={uploadImage}
                value={image}
                onChange={setImage}
                accept="image/png,image/jpeg,image/webp"
                preview={
                  image ? (
                    <TemplateImage path={image} name={name} />
                  ) : (
                    <span className="flex size-16 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                      <ImageIcon className="size-5" />
                    </span>
                  )
                }
              />
            </FormField>
            {scope === "project" && (
              <FormField
                label="Проект"
                required
                hint="Задачи шаблона ставятся в этот проект"
                error={tried && noProject && "Выберите проект"}
              >
                <Select value={projectId} onValueChange={setProjectId}>
                  <SelectTrigger>
                    <SelectValue placeholder="Выберите проект" />
                  </SelectTrigger>
                  <SelectContent>
                    {managed.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        <ProjectTag project={p} />
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </FormField>
            )}
            {scope === "custom" && (
              <Audience value={targets} onChange={setTargets} missing={tried && noTargets} />
            )}
            {(scope === "custom" || scope === "shared") && (
              <p className="text-xs text-muted-foreground">
                Кому открыт шаблон, тот сможет поставить задачу людям, которых вы в нём укажете, и в
                указанный проект — даже если обычно ему это нельзя.
              </p>
            )}
            <FormField
              label="Описание шаблона"
              htmlFor={null}
              hint="Для чего он, кому и как его заполнять. Увидят те, кто ставит по нему задачу; в саму задачу не попадёт."
            >
              <DescriptionField
                id="template-about"
                size="compact"
                value={description}
                onChange={setDescription}
                placeholder="Например: для заявок в бухгалтерию. Приложите счёт и укажите срок оплаты"
              />
            </FormField>
            <FormField
              label="Обязательные поля"
              htmlFor={null}
              hint="Без них задача по шаблону не поставится. Название обязательно всегда."
            >
              <div className="flex flex-wrap gap-2">
                {fields.map((f) => {
                  const on = active.includes(f.key);
                  return (
                    <button
                      key={f.key}
                      type="button"
                      role="checkbox"
                      aria-checked={on}
                      className={cn(
                        "inline-flex h-8 items-center gap-1.5 rounded-full border bg-background px-3 text-sm hover:bg-muted",
                        on &&
                          "border-selected bg-selected text-selected-foreground hover:bg-selected",
                      )}
                      onClick={() =>
                        setRequired(on ? active.filter((k) => k !== f.key) : [...active, f.key])
                      }
                    >
                      {on && <Check className="size-3.5" />}
                      {f.label}
                    </button>
                  );
                })}
              </div>
            </FormField>
          </section>
          <TaskDraftMain
            draft={draft}
            me={me}
            autoFocus={false}
            lockedProject={scope === "project"}
            extraProject={initial?.task_project}
            nobody="выберут при постановке"
            heading="Задача"
            required={active}
          />
          <TaskDraftDetails
            draft={draft}
            id="template-description"
            required={active}
            files={
              <TaskUploadsSection
                state={uploads}
                required={active.includes("files")}
                hint="Будут приложены к каждой задаче по этому шаблону: бланк, инструкция, пример."
              />
            }
          />
        </div>
      </DialogBody>
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          Отмена
        </Button>
        <Button type="submit" disabled={saving}>
          {saving && <Loader2 className="size-4 animate-spin" />}
          Сохранить
        </Button>
      </DialogFooter>
    </DialogForm>
  );
}

/** Кто последним менял шаблон — как автор статьи в базе знаний. */
function LastEdited({ template }: { template: TaskTemplate }) {
  const { person } = usePeople();
  const who = person(template.updated_by);
  return (
    <div className="mt-2 flex items-center gap-2 text-sm text-muted-foreground">
      {who && (
        <PersonButton userId={who.user_id} className="shrink-0 rounded-full">
          <StaffAvatar value={who.avatar_url} name={who.full_name} className="size-7 text-xs" />
        </PersonButton>
      )}
      <p className="min-w-0 break-words" title={formatDateTime(template.updated_at)}>
        Последнее изменение: {who && <span className="text-foreground">{who.full_name}, </span>}
        {formatUpdatedAgo(template.updated_at)}
      </p>
    </div>
  );
}

/** Отделы, роли и люди, которым открыт шаблон, и кто в итоге в них входит. */
function Audience({
  value,
  onChange,
  missing,
}: {
  value: ReachTarget[];
  onChange: (t: ReachTarget[]) => void;
  missing: boolean;
}) {
  const { data: users } = useQuery(templatePeopleQuery);
  const [picking, setPicking] = useState(false);
  return (
    <ReachPeopleContext.Provider value={{ users }}>
      <FormField
        label="Отделы, роли и сотрудники"
        required
        htmlFor={null}
        error={missing && "Выберите отделы, роли или сотрудников"}
        hint="Придёт новый человек в отдел или получит роль — шаблон откроется ему сам."
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <TargetChips value={value} onChange={onChange} />
          <Button variant="outline" size="sm" onClick={() => setPicking(true)}>
            <Plus /> Выбрать
          </Button>
          <ReachResultButton title="Кому доступен шаблон" targets={value} />
        </div>
      </FormField>
      <ReachTargetDialog
        open={picking}
        onClose={() => setPicking(false)}
        title="Кому доступен шаблон"
        resultTitle="Получат шаблон"
        value={value}
        onSubmit={(t) => {
          onChange(t);
          setPicking(false);
        }}
      />
    </ReachPeopleContext.Provider>
  );
}

function TargetChips({
  value,
  onChange,
}: {
  value: ReachTarget[];
  onChange: (t: ReachTarget[]) => void;
}) {
  const targetName = useTargetName();
  return value.map((t) => (
    <TargetChip
      key={targetKey(t)}
      name={targetName(t)}
      onRemove={() => onChange(value.filter((x) => targetKey(x) !== targetKey(t)))}
    />
  ));
}

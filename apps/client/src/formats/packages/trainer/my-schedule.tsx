import { clubWall } from "@/lib/club-time";
import { useMemo, useState } from "react";
import { Spinner } from "@/components/ui/spinner";
import { useQuery } from "@tanstack/react-query";
import { AltArrowRight, Snowflake, WalletMoney } from "@solar-icons/react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  SquircleAvatar,
  SquircleAvatarFallback,
  SquircleAvatarImage,
} from "@/components/ui/squircle-avatar";
import { SegmentedSwitch } from "@/components/segmented-switch";
import { WorkoutDrawer, type WorkoutDrawerData } from "@/components/workout-drawer";
import { useAuth } from "@/hooks/use-auth";
import { useFormatStudios } from "@/hooks/use-viewed-studio";
import { useLocalize, useT } from "@/i18n";
import { mediaUrl } from "@/lib/media";
import { diagnosticsStateQuery, diagnosticsTodoQuery } from "../diagnostics/data";
import { DiagnosticFillFooter } from "../diagnostics/trainer-fill";
import {
  bookedLabel,
  isDiagnostic,
  isOtherActivity,
  packEntryToDrawerData,
  trainerInitials,
  type PackEntry,
} from "../entries";
import { PackWorkoutCard } from "../workout-card";
import { studioDay, telegramHref } from "./format";
import { TrainerPayouts } from "./payouts";
import {
  MY_SCHEDULE_STEP,
  trainerEntriesByIdsQuery,
  trainerEntriesQuery,
  trainerDayAdminsQuery,
  trainerMeQuery,
  type DayAdmin,
} from "./queries";

const NO_IDS: string[] = [];
const NO_ENTRIES: PackEntry[] = [];
const NO_ADMINS: DayAdmin[] = [];

/** «Понедельник, 12 октября». */
function dayTitle(iso: string, t: ReturnType<typeof useT>) {
  return t.capitalize(t.date(clubWall(iso), { weekday: "long", day: "numeric", month: "long" }));
}

/**
 * «Моё расписание» на главной — только тренеру (пользователь, которому в
 * карточке клиента указан тренер; решение владельца 2026-11-05): ближайшие
 * его занятия по 5, «Показать ещё» — ещё 5. С 2026-11-16 — все виды, где он
 * стоит: групповые, персональные и диагностики (на карточке — имя клиента),
 * прочая активность. По нажатию — окно занятия тренера: кто записан и
 * «О тренировке» (у прочей активности — только описание). На каждой карточке
 * — студия занятия (2026-11-16). Не тренер — блока нет.
 *
 * У диагностики под карточкой — «Заполнить» (форма диагностики тела,
 * 2026-11-27, ../diagnostics/); прошедшие за неделю диагностики без формы —
 * сверху, «Заполните диагностику»: из ближайших занятий они уже ушли.
 *
 * С 2026-11-24 у блока две вкладки: «Моё расписание» (как было) и «Выплаты»
 * — проведённые занятия и начисления периода (./payouts.tsx); переключатель —
 * «пилюля» с переезжающей плашкой (components/segmented-switch.tsx).
 *
 * С 2026-12-07 (решение владельца) под датой дня — администратор этого дня в
 * студии занятий (вместо плашки «Администратор сегодня» под студией в шапке
 * главной): «Администратор», имя и «Написать →» — Telegram. Дата — крупнее.
 * Иконка вкладки «Моё расписание» на Новый год — снежинка.
 */
export function TrainerMySchedule() {
  const { user } = useAuth();
  const t = useT();
  const loc = useLocalize();
  const { data: me } = useQuery(trainerMeQuery(user?.id ?? null));
  const [limit, setLimit] = useState(MY_SCHEDULE_STEP);
  const { data, isLoading, isError, isFetching } = useQuery(
    trainerEntriesQuery(me?.trainer_id ?? null, limit),
  );
  const [open, setOpen] = useState<WorkoutDrawerData | null>(null);
  const [tab, setTab] = useState<"schedule" | "payouts">("schedule");
  const { data: studios = [] } = useFormatStudios();
  const { data: todoIds = NO_IDS } = useQuery(diagnosticsTodoQuery(me?.trainer_id ?? null));
  const { data: todo = NO_ENTRIES } = useQuery(trainerEntriesByIdsQuery(todoIds));
  const diagIds = useMemo(
    () =>
      [...todo, ...(data?.entries ?? [])]
        .filter(isDiagnostic)
        .map((e) => e.id)
        .sort(),
    [todo, data],
  );
  const diagState = useQuery(diagnosticsStateQuery(diagIds)).data;

  const groups = useMemo(() => {
    const out: { key: string; first: string; items: PackEntry[] }[] = [];
    for (const e of data?.entries ?? []) {
      // День — по часам студии, как у «Графика» администраторов.
      const key = studioDay(e.starts_at);
      const last = out[out.length - 1];
      if (last?.key === key) last.items.push(e);
      else out.push({ key, first: e.starts_at, items: [e] });
    }
    return out;
  }, [data]);
  const days = useMemo(() => groups.map((g) => g.key), [groups]);
  const { data: dayAdmins = NO_ADMINS } = useQuery(trainerDayAdminsQuery(me ? days : NO_IDS));

  if (!me) return null;
  // Студия — на каждой карточке, всегда (решение владельца 2026-11-16: иначе
  // тренер может перепутать студию).
  const studioName = (id: string) => loc(studios.find((s) => s.id === id))?.name ?? null;

  const renderCard = (e: PackEntry) => (
    <PackWorkoutCard
      key={e.id}
      entry={e}
      isBooked={false}
      studioName={studioName(e.studio_id)}
      showBooked
      hideTrainerId={me.trainer_id}
      footer={isDiagnostic(e) ? <DiagnosticFillFooter state={diagState?.get(e.id)} /> : null}
      // В окне тоже «сколько записано», а не свободные места.
      onOpen={() =>
        setOpen({
          ...packEntryToDrawerData(e, t),
          spotsLabel: e.clients
            ? e.clients.join(", ") || t("Клиент не указан")
            : isOtherActivity(e)
              ? null
              : bookedLabel(e, t),
          spotsLeft: null,
        })
      }
    />
  );

  return (
    <>
      <section className="bg-background rounded-b-[14px] pb-5">
        <SegmentedSwitch
          aria-label={t("Раздел тренера")}
          options={[
            { key: "schedule", label: t("Моё расписание"), icon: Snowflake },
            { key: "payouts", label: t("Выплаты"), icon: WalletMoney },
          ]}
          value={tab}
          onChange={setTab}
          className="mx-4 mb-4"
        />
        {/* Содержимое въезжает со стороны своей вкладки (key перезапускает анимацию). */}
        <div
          key={tab}
          className={`animate-in fade-in-0 duration-300 ease-out motion-reduce:animate-none ${
            tab === "payouts" ? "slide-in-from-right-4" : "slide-in-from-left-4"
          }`}
        >
          {tab === "schedule" && todo.length > 0 && (
            // Прошедшие диагностики без формы (из ближайших занятий уже ушли).
            <div className="mb-5 space-y-2 px-4">
              <div className="text-xs font-semibold text-primary">{t("Заполните диагностику")}</div>
              {todo.map((e) => (
                <div key={e.id} className="space-y-1">
                  <div className="text-xs font-medium text-muted-foreground">
                    {dayTitle(e.starts_at, t)}
                  </div>
                  {renderCard(e)}
                </div>
              ))}
            </div>
          )}
          {tab === "payouts" ? (
            <TrainerPayouts trainerId={me.trainer_id} />
          ) : isError ? (
            <Card className="mx-4 p-4 text-sm text-destructive">
              {t("Не удалось загрузить ваше расписание. Обновите страницу.")}
            </Card>
          ) : isLoading || !data ? (
            <div className="px-4 space-y-2">
              {[0, 1].map((i) => (
                <div key={i} className="h-24 animate-pulse rounded-lg bg-muted" />
              ))}
            </div>
          ) : data.entries.length === 0 ? (
            <div className="mx-4 rounded-2xl border border-border bg-card p-5 text-center text-sm text-muted-foreground">
              {t("Ближайших занятий в расписании нет")}
            </div>
          ) : (
            <div className="px-4 space-y-5">
              {groups.map((g) => {
                const studioIds = new Set(g.items.map((e) => e.studio_id));
                const admins = dayAdmins.filter(
                  (a) => a.shift_date === g.key && studioIds.has(a.studio_id),
                );
                return (
                  <div key={g.key} className="space-y-2">
                    <div>
                      <h3 className="text-base font-semibold leading-snug">
                        {dayTitle(g.first, t)}
                      </h3>
                      {admins.map((a) => (
                        <DayAdminRow
                          key={`${a.studio_id}:${a.trainer_id}`}
                          admin={a}
                          // Занятия дня в разных студиях — у администратора его студия.
                          studioName={studioIds.size > 1 ? studioName(a.studio_id) : null}
                        />
                      ))}
                    </div>
                    {g.items.map(renderCard)}
                  </div>
                );
              })}
              {data.hasMore && (
                <Button
                  className="w-full bg-muted text-foreground hover:bg-muted/80"
                  disabled={isFetching}
                  onClick={() => setLimit((n) => n + MY_SCHEDULE_STEP)}
                >
                  {isFetching ? <Spinner /> : t("Показать ещё")}
                </Button>
              )}
            </div>
          )}
        </div>
      </section>
      <div className="h-3 bg-muted" />

      <WorkoutDrawer
        trainerMode
        data={open}
        open={open !== null}
        onOpenChange={(o) => {
          if (!o) setOpen(null);
        }}
        isBooked={false}
        isPending={false}
        onBook={() => {}}
      />
    </>
  );
}

/**
 * Администратор рабочего дня — компактной строкой под датой: «Администратор»,
 * фото и имя, справа «Написать →» (Telegram). Без Telegram — без перехода.
 */
function DayAdminRow({ admin, studioName }: { admin: DayAdmin; studioName: string | null }) {
  const t = useT();
  const loc = useLocalize();
  const name = loc(admin).full_name ?? "";
  const photo = mediaUrl(admin.photo_url, "trainer-photos");
  const href = telegramHref(admin.telegram);
  const body = (
    <>
      <SquircleAvatar size={22} className="shrink-0">
        {photo && <SquircleAvatarImage src={photo} alt={name} />}
        <SquircleAvatarFallback className="bg-muted text-[9px] font-semibold text-foreground">
          {trainerInitials(name)}
        </SquircleAvatarFallback>
      </SquircleAvatar>
      <span className="min-w-0 flex-1 truncate">
        <span className="text-muted-foreground">{t("Администратор")}</span>{" "}
        <span className="font-medium text-foreground">{name}</span>
        {studioName && <span className="text-muted-foreground"> · {studioName}</span>}
      </span>
      {href && (
        <span className="flex shrink-0 items-center gap-0.5 font-medium text-primary">
          {t("Написать")}
          <AltArrowRight className="h-4 w-4" />
        </span>
      )}
    </>
  );
  const cls = "-mx-1 mt-0.5 flex items-center gap-2 rounded-lg px-1 py-1 text-sm";
  return href ? (
    <a href={href} target="_blank" rel="noopener noreferrer" className={`${cls} transition`}>
      {body}
    </a>
  ) : (
    <div className={cls}>{body}</div>
  );
}

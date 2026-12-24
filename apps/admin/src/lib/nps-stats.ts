/**
 * NPS — категории ответов и сводка по строкам RPC nps_response_stats
 * (db/migrations/2026-12-24_zzzz_portal_speed_lists.sql): сами ответы для
 * чисел и графиков в браузер не грузятся.
 */
import { format, subMonths } from "date-fns";

export type NpsBucket = "promoter" | "passive" | "detractor";

/** Категория NPS по оценке 0–10: 9–10 промоутер, 7–8 пассивный, 0–6 критик. */
export function npsBucket(score: number): NpsBucket {
  if (score >= 9) return "promoter";
  if (score >= 7) return "passive";
  return "detractor";
}

/** Номер категории в базе (nps_responses_list.category): сначала критики. */
export const NPS_CATEGORY: Record<NpsBucket, number> = { detractor: 0, passive: 1, promoter: 2 };

/** Ответы одного клуба на один опрос за месяц; раньше полугода — month: null. */
export type NpsStatRow = {
  studio_id: string | null;
  survey_type: string;
  month: string | null;
  promoters: number;
  passives: number;
  detractors: number;
  unread: number;
};

/** NPS = % промоутеров − % критиков; без ответов — null. */
export function npsStats(
  rows: readonly Pick<NpsStatRow, "promoters" | "passives" | "detractors">[],
) {
  let promoters = 0;
  let passives = 0;
  let detractors = 0;
  for (const r of rows) {
    promoters += r.promoters;
    passives += r.passives;
    detractors += r.detractors;
  }
  const total = promoters + passives + detractors;
  const nps = total > 0 ? Math.round(((promoters - detractors) / total) * 100) : null;
  return { total, promoters, passives, detractors, nps };
}

/** Последние 6 месяцев, старые первыми: ключ «2026-12» и дата для подписи. */
export function npsMonths(now = new Date()): { key: string; date: Date }[] {
  return Array.from({ length: 6 }, (_, i) => {
    const date = subMonths(now, 5 - i);
    return { key: format(date, "yyyy-MM"), date };
  });
}

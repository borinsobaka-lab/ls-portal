/** Период аналитики, дней (сегодня включительно, дни — по Москве). */
export const KB_PERIODS = [
  { value: "7", label: "7 дней" },
  { value: "30", label: "30 дней" },
  { value: "90", label: "90 дней" },
] as const;
export type KbPeriod = (typeof KB_PERIODS)[number]["value"];

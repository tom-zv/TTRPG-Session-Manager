/** "12 Dec 2026", the one form of a fight's End date. Undefined when no date is known. */
const dayMonthYear = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });

export function formatEndDate(endedAt: string | null | undefined): string | undefined {
  if (!endedAt) return undefined;
  const date = new Date(endedAt);
  return Number.isNaN(date.getTime()) ? undefined : dayMonthYear.format(date);
}

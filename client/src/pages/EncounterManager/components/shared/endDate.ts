/** "12 Dec 2026", the one form of a fight's End date. Undefined when no date is known. */
const dayMonthYear = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });

export function formatEndDate(endedAt: string | null | undefined): string | undefined {
  if (!endedAt) return undefined;
  const date = new Date(endedAt);
  if (Number.isNaN(date.getTime())) return undefined;
  // Some browsers write "Sept". Every month gets three letters.
  return dayMonthYear.formatToParts(date).map(part => part.type === "month" ? part.value.slice(0, 3) : part.value).join("");
}

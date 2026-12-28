/** Blank is a valid answer, and so is zero or a negative or decimal total, as the server accepts. */
export function parseScore(text: string): { ok: true; value: number | null } | { ok: false } {
  const trimmed = text.trim();
  if (trimmed === "") return { ok: true, value: null };
  const value = Number(trimmed);
  return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(trimmed) && Number.isFinite(value) ? { ok: true, value } : { ok: false };
}

// Revised 2024 rules, SRD 5.2 pp. 202–203. One row per level, starting at level 1.
// https://media.dndbeyond.com/compendium-images/srd/5.2/SRD_CC_v5.2.pdf#page=202
const budgets = [
  [50, 75, 100],
  [100, 150, 200],
  [150, 225, 400],
  [250, 375, 500],
  [500, 750, 1100],
  [600, 1000, 1400],
  [750, 1300, 1700],
  [1000, 1700, 2100],
  [1300, 2000, 2600],
  [1600, 2300, 3100],
  [1900, 2900, 4100],
  [2200, 3700, 4700],
  [2600, 4200, 5400],
  [2900, 4900, 6200],
  [3300, 5400, 7800],
  [3800, 6100, 9800],
  [4500, 7200, 11700],
  [5000, 8700, 14200],
  [5500, 10700, 17200],
  [6400, 13200, 22000],
] as const;

export function budgetForLevel(level: number | null) {
  return level !== null && Number.isInteger(level) ? budgets[level - 1] ?? null : null;
}

// https://www.dndbeyond.com/sources/dnd/br-2024/how-to-use-a-monster
// CR 0 can award either 0 or 10 XP. The template doesn't distinguish them.
const xpByCr = [
  null, 200, 450, 700, 1100, 1800, 2300, 2900, 3900, 5000, 5900,
  7200, 8400, 10000, 11500, 13000, 15000, 18000, 20000, 22000, 25000,
  33000, 41000, 50000, 62000, 75000, 90000, 105000, 120000, 135000, 155000,
];

export function xpForCr(raw: string | null): number | null {
  const cr = raw?.trim();
  if (!cr) return null;
  if (cr === "1/8" || cr === "0.125") return 25;
  if (cr === "1/4" || cr === "0.25") return 50;
  if (cr === "1/2" || cr === "0.5") return 100;
  return /^\d{1,2}$/.test(cr) ? xpByCr[Number(cr)] ?? null : null;
}

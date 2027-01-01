import { once } from "./reasons.js";
import { isSpeedChange, speedChangeText, type SpeedChange, type StatChange } from "./statChange.js";

export interface SpeedReason { source: string; id?: string; rows: readonly StatChange[] }
export interface SpeedLine { source: string; text: string }
export interface SpeedCard {
  counts: SpeedLine[];
  calls: SpeedLine[];
  lost: SpeedLine[];
  /** Held only between choosing a body and finishing its speeds. */
  grants?: SpeedReason[];
}
type Modes = Record<string, number>;

/** A grant reads the incoming walk. No other change creates a mode. Round only after combining the factors. */
export function speed(base: Modes, reasons: readonly SpeedReason[], initial: SpeedLine[] = []) {
  const modes = { ...base };
  const card: SpeedCard = { counts: [...initial], calls: [], lost: [] };
  const changes = reasons.map(({ source, id, rows }) => {
    const active = rows.filter(isSpeedChange).filter(row => {
      if (!row.when && !(row.kind === "add" && typeof row.amount !== "number")) return true;
      card.calls.push({ source, text: speedChangeText(row) });
      return false;
    });
    return { source, id, active, counted: new Set<SpeedChange>() };
  });
  const grants = new Map<string, { row: SpeedChange; counted: Set<SpeedChange> }>();
  /** What changes one mode. A mode measured from the walk takes along what only the walk gets. */
  const partsOf = (mode: string, relative: "walk" | "walk x2" | undefined) => changes.map(({ source, id, active, counted }) => {
    let add = 0, power = 0, limit = Infinity;
    const rows = active.filter(row => row.kind !== "gives" && (!row.only || row.only.modes.some(m => m === mode)
      || relative && row.kind === "add" && row.only.modes.includes("walk")));
    for (const row of rows) {
      if (row.kind === "add" && typeof row.amount === "number") add += row.amount *
        (relative === "walk x2" && row.only && !row.only.modes.some(m => m === mode) ? 2 : 1);
      if (row.kind === "times") power += row.by === 2 ? 1 : -1;
      if (row.kind === "atMost") limit = Math.min(limit, row.amount);
    }
    return { source, id, add, power, limit, rows, counted };
  });
  const added = (mode: string, relative?: "walk" | "walk x2") => once(partsOf(mode, relative).filter(part => part.add),
    part => part.id ?? part, part => part.add, () => {}, () => true).reduce((n, part) => n + part.add, 0);
  // The fastest counts with its bonus. Of two equal ones hover wins, then the one measured from the walk.
  const fastest = new Map<string, number>();
  for (const { active, counted } of changes) for (const row of active) if (row.kind === "gives") {
    const relative = typeof row.amount === "number" ? undefined : row.amount;
    const feet = typeof row.amount === "number" ? row.amount : (base.walk ?? 0) * (row.amount === "walk" ? 1 : 2);
    const previous = grants.get(row.mode)?.row, total = feet + added(row.mode, relative);
    const best = fastest.get(row.mode) ?? (modes[row.mode] ?? 0) + added(row.mode);
    if (total < best) continue;
    if (total === best && previous?.kind === "gives" && (previous.hover ? !row.hover : !row.hover && !relative && typeof previous.amount !== "number")) continue;
    grants.set(row.mode, { row, counted });
    fastest.set(row.mode, total);
    modes[row.mode] = feet;
  }
  for (const { row, counted } of grants.values()) counted.add(row);
  for (const [mode, feet] of Object.entries(modes)) {
    const grant = grants.get(mode)?.row;
    const parts = partsOf(mode, grant?.kind === "gives" && typeof grant.amount !== "number" ? grant.amount : undefined);
    const sum = (key: "add" | "power") => once(parts.filter(part => part[key]), part => part.id ?? part, part => part[key],
      ({ source }, why) => card.lost.push({ source, text: mode + " " + why }), () => true)
      .reduce((n, part) => {
        for (const row of part.rows) if (row.kind === (key === "power" ? "times" : "add")) part.counted.add(row);
        return n + part[key];
      }, 0);
    const cap = Math.min(...parts.map(part => part.limit));
    for (const part of parts) for (const row of part.rows) if (row.kind === "atMost" && row.amount === cap) part.counted.add(row);
    modes[mode] = Math.min(cap, Math.floor(Math.max(0, feet + sum("add")) * 2 ** sum("power")));
  }
  for (const { source, active, counted } of changes) for (const row of active) {
    if (counted.has(row)) card.counts.push({ source, text: speedChangeText(row) });
    else if (row.kind === "gives" || row.kind === "atMost") card.lost.push({ source, text: speedChangeText(row) });
  }
  return { modes, card };
}

/** Only the conditions the board projects (or the sheet still holds) count. Never infer them from HP or prose. */
export function speedConditions(conditions: readonly { name: string }[] | null = [], exhaustion = 0): SpeedReason[] {
  const names = new Set(conditions?.map(row => row.name.trim().toLowerCase()));
  const reasons: SpeedReason[] = [];
  for (const source of ["Grappled", "Restrained", "Paralyzed", "Petrified", "Unconscious"]) {
    if (names.has(source.toLowerCase())) reasons.push({ source, rows: [{ kind: "atMost", to: "speed", amount: 0 }] });
  }
  if (exhaustion) reasons.push({ source: "Exhaustion " + exhaustion, rows: [{ kind: "add", to: "speed", amount: -5 * exhaustion }] });
  return reasons;
}

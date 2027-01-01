import { STANDARD_CONDITIONS } from "./effects/conditionRules.js";
import {
  DAMAGE_TYPE_NAMES, NUMBER_NAMES, statChangeIssues,
  type ChangeDice, type GrowingAmount, type HolderAmount, type StatChange,
} from "./statChange.js";

// What a person can set about one row, for every editor that has rows. The form holds the stored row
// and edits it in place, so whatever has no field here stays as it was.

export const CHANGE_TARGETS = {
  ac: "Armor Class", attack: "Attack rolls", damage: "Damage", save: "Saving throws", check: "Ability checks", dc: "Save DC",
  initiative: "Initiative", hpMax: "Hit Point maximum", speed: "Speed", defense: "Resistance or immunity",
} as const;
export type ChangeTarget = keyof typeof CHANGE_TARGETS;
const ALL = Object.keys(CHANGE_TARGETS) as ChangeTarget[];

/** Where rows are written, and so what can be said there. */
export interface ChangeHost {
  targets: readonly ChangeTarget[];
  /** Whose amount can be typed when it is used. */
  asks?: readonly ChangeTarget[];
  grows?: GrowingAmount["by"];
  /** Something that can be one certain weapon. `own`: a new row is about that weapon. */
  weapon?: "own" | "picked";
  /** Somebody else put it there, and it can count for them. */
  caster?: true;
  /** The board tells those nearby. */
  reach?: true;
  /** Counts all the time. What ends is sent to those nearby as it is written, so its amount there is no number of its bearer. */
  lasting?: true;
  characterLevel?: true;
}
const effect = { targets: ALL, asks: ALL.filter(target => target !== "defense"), caster: true, reach: true } satisfies ChangeHost;
const use = { ...effect, weapon: "picked" } satisfies ChangeHost;
export const CHANGE_HOSTS = {
  effect,
  spell: { ...use, grows: "slot" },
  feature: { ...use, grows: "classLevel" },
  item: use,
  creature: use,
  /** What a feature changes all the time. Its Hit Points, speeds and defenses have fields of their own. */
  ownFeature: { targets: ["ac", "attack", "damage", "save", "check", "dc", "initiative"], asks: ["attack", "damage", "save", "check", "initiative"], grows: "classLevel", reach: true, lasting: true },
  /** What a carried item changes. */
  carried: { targets: ALL, asks: ["attack", "damage"], weapon: "own", lasting: true, characterLevel: true },
  /** Typed in a fight. The number is known then. */
  board: { targets: ALL },
} satisfies Record<string, ChangeHost>;

/** A row while it is edited: a field can be empty or wrong. */
export type ChangeDraft = { kind: string; to?: string } & Record<string, unknown>;
export const asDraft = (row: StatChange) => ({ ...row }) as unknown as ChangeDraft;

export const targetOf = (row: ChangeDraft): ChangeTarget => row.kind === "defense" ? "defense" : row.to as ChangeTarget;

const HOW: Partial<Record<ChangeTarget, Record<string, string>>> = {
  ac: { add: "adds to it", base: "a way to work it out", atLeast: "at least" },
  speed: { add: "adds to it", gives: "gives a speed", double: "doubles it", halve: "halves it", atMost: "at most" },
  defense: { resist: "Resistance", immune: "Immunity", vulnerable: "Vulnerability", conditionImmune: "Immunity to a condition" },
};
export const howOptions = (row: ChangeDraft) => HOW[targetOf(row)];
export const howOf = (row: ChangeDraft): string => row.kind === "defense" ? String(row.mode) : row.kind === "times" ? row.by === 2 ? "double" : "halve" : row.kind;

/** Rows start complete, so nothing is wrong before somebody types. */
export function startChange(target: ChangeTarget, host: ChangeHost, how = Object.keys(HOW[target] ?? {}).at(0) ?? "add"): ChangeDraft {
  switch (target) {
    case "defense": return { kind: "defense", mode: how, value: how === "conditionImmune" ? STANDARD_CONDITIONS[0] : DAMAGE_TYPE_NAMES[0] };
    case "speed": return how === "gives" ? { kind: how, to: target, mode: "fly", amount: 30 } : how === "double" || how === "halve" ? { kind: "times", to: target, by: how === "double" ? 2 : 0.5 }
      : { kind: how, to: target, amount: 10 };
    case "ac": return how === "base" ? { kind: how, to: target, base: 13, abilities: ["dex"] } : { kind: how, to: target, amount: how === "atLeast" ? 15 : 1 };
    case "dc": return { kind: "add", to: target, amount: 1, only: { purpose: "spell" } };
    case "attack":
    case "damage": return { kind: "add", to: target, amount: 1, ...(host.weapon === "own" && { only: { with: ["this"] } }) };
    default: return { kind: "add", to: target, amount: target === "hpMax" ? 5 : 1 };
  }
}

/** A distance with something that is never told to those nearby: a lasting Armor Class, or a running number of its bearer. */
const tooFar = (row: ChangeDraft, host: ChangeHost): boolean =>
  row.reach !== undefined && (host.lasting ? row.to === "ac" : !["plain", "ask"].includes(amountKind(row.amount)));
/** Whether a distance can be set. One that is stored can always be seen and taken away. */
export const offersReach = (row: ChangeDraft, host: ChangeHost): boolean => row.reach !== undefined
  || !!host.reach && row.kind === "add" && ["ac", "save", "check", "initiative", "dc"].includes(targetOf(row)) && !tooFar({ ...row, reach: 1 }, host);

const limitsOf = ({ only }: ChangeDraft) => (only ?? {}) as Record<string, unknown>;
const wrongs = (row: ChangeDraft) => statChangeIssues(row).map(({ path, message }) => `${path}|${message}`);

/**
 * `next` with everything that `row` has besides and that still fits. A limit goes only where the check refuses the new row
 * with it or the form does not offer them together. What was wrong before may stay wrong, so nothing half typed is lost. `settled`: what `next` decides by being without it.
 */
function keeping(next: ChangeDraft, row: ChangeDraft, settled: readonly string[] = [], host?: ChangeHost): ChangeDraft {
  const before = wrongs(row);
  const held = [
    ...Object.entries(row).filter(([key, value]) => key !== "only" && value !== undefined && !(key in next) && !settled.includes(key))
      .map(([key, value]) => (draft: ChangeDraft): ChangeDraft => ({ ...draft, [key]: value })),
    ...Object.entries(limitsOf(row)).filter(([key]) => !(key in limitsOf(next)) && !settled.includes(`only.${key}`))
      .map(([key, value]) => (draft: ChangeDraft): ChangeDraft => ({ ...draft, only: { ...draft.only as object, [key]: value } })),
  ];
  // One can rest on another, so those refused are asked again once there is more.
  for (let left = held, found = true; found;) {
    found = false;
    left = left.filter(add => {
      const candidate = add(next), known = [...before, ...wrongs(next)];
      if (host && tooFar(candidate, host) || !wrongs(candidate).every(wrong => known.includes(wrong))) return true;
      next = candidate;
      found = true;
      return false;
    });
  }
  return next;
}

/** What an open form remembers beside the row. It is never saved. */
export interface ChangeMemory {
  /** The row as it was opened, or as it was when its own target was left. */
  row: ChangeDraft;
  /** Made in this form and not stored before, so what is usual for a new row applies. */
  made?: true;
  /** The amount that the form put there itself, and the row in which somebody typed another. */
  given: unknown;
  typed?: ChangeDraft;
}
export const remember = (row: ChangeDraft, made?: true): ChangeMemory => ({ row, ...(made && { made }), given: row.amount });

const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const isHit = (target: ChangeTarget) => target === "attack" || target === "damage";
/** Feet are no bonus to a roll, and a total is no bonus either. */
const sameScale = (a: ChangeDraft, b: ChangeDraft) => a.kind === "add" && b.kind === "add" && ["speed", "hpMax"].every(to => (a.to === to) === (b.to === to));

/** The row about something else. What it says and still makes sense there is kept. Back at the target that it was opened with, it is that row again. */
export function withTarget(row: ChangeDraft, target: ChangeTarget, host: ChangeHost, memory: ChangeMemory, how?: string): { row: ChangeDraft; memory: ChangeMemory } {
  const was = targetOf(row), opened = memory.row, way = howOf(opened);
  const atHome = was === targetOf(opened) && (was === "defense" ? (howOf(row) === "conditionImmune") === (way === "conditionImmune") : howOf(row) === way);
  const filledIn = row.amount === undefined && "amount" in opened ? { ...row, amount: opened.amount } : row;
  const home = !atHome ? opened : tooFar(filledIn, host) ? row : filledIn;
  const typed = row.amount === undefined || equal(row.amount, memory.given) ? memory.typed : row;
  const back = target === targetOf(home) && (how === undefined || how === howOf(home));
  const started = back ? home : startChange(target, host, how);
  const { only, ...plain } = started, usual = back || memory.made && !(isHit(was) && isHit(target));
  const next: ChangeDraft = usual && only !== undefined ? started : plain;
  const from = back ? typed : row, same = { ...next, amount: from?.amount };
  const fits = from && sameScale(from, next) && !statChangeIssues(same).length && !tooFar(same, host);
  // Back home only that row and what was typed have a say in the amount.
  const turned = keeping(fits ? same : next, row, back ? ["amount"] : [], host);
  return { row: turned, memory: { ...memory, row: home, typed, given: turned.amount } };
}

/** Without the keys that hold nothing, and without an `only` that says nothing. */
function filled(row: ChangeDraft): ChangeDraft {
  const full = Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined)) as ChangeDraft;
  if (typeof full.only !== "object" || full.only === null) return full;
  const only = Object.entries(full.only).filter(([, value]) => value !== undefined && !(Array.isArray(value) && !value.length));
  if (only.length) return { ...full, only: Object.fromEntries(only) };
  delete full.only;
  return full;
}

/** With one field changed. A limit that rests on what was there goes along with it: no field of this form could put it right. */
export function edited(row: ChangeDraft, { only, ...patch }: Record<string, unknown>): ChangeDraft {
  const full = filled({ ...row, ...patch, ...(only !== undefined && { only }) }), known = wrongs(row);
  if (wrongs(full).every(wrong => known.includes(wrong))) return full;
  const was = limitsOf(row), now = only === undefined ? was : only as Record<string, unknown>;
  const limits = Object.keys({ ...was, ...now }).filter(key => now[key] !== was[key]).map(key => [key, now[key]] as const);
  const changed = filled({ kind: row.kind, to: row.to, ...patch, only: Object.fromEntries(limits) });
  return keeping(changed, row, [...Object.keys(patch), ...limits.map(([key]) => `only.${key}`)]);
}

// ---- Amounts ----

const DICE = /^([+−-]?)(\d{1,2})d(\d{1,3})$/i, NUMBER = /^[+−-]?\d{1,4}$/;
/** "2", "-1d4", "+10". Anything else is no amount yet. */
export function readAmount(text: string): number | ChangeDice | undefined {
  const typed = text.replace(/\s/g, ""), dice = DICE.exec(typed);
  if (dice) return { count: Number(dice[2]) * (dice[1] === "−" || dice[1] === "-" ? -1 : 1), sides: Number(dice[3]) };
  return NUMBER.test(typed) ? Number(typed.replace("−", "-")) : undefined;
}
export const isPlainAmount = (amount: unknown): amount is number | ChangeDice | undefined =>
  typeof amount !== "object" && typeof amount !== "string" || typeof amount === "object" && amount !== null && "count" in amount;
export const writeAmount = (amount: unknown): string => typeof amount === "number" ? String(amount)
  : typeof amount === "object" && amount && "count" in amount ? `${amount.count}d${(amount as ChangeDice).sides}` : "";

const isHolder = (amount: unknown): amount is object => typeof amount === "object" && amount !== null && "of" in amount;

export type AmountKind = "plain" | "ask" | "grows" | "level" | "printed" | "walk" | "walk x2" | "classLevel" | HolderAmount["of"];
export const amountKind = (amount: unknown): AmountKind => typeof amount === "string" ? amount as AmountKind : isPlainAmount(amount) ? "plain"
  : "ask" in (amount as object) ? "ask" : "by" in (amount as object) ? "grows" : "printed" in (amount as object) ? "printed" : (amount as HolderAmount).of;

/** A row with a number and not with dice: nobody rolls for these. */
export const takesDice = (target: ChangeTarget) => ["attack", "damage", "save", "check", "initiative"].includes(target);

/** What the amount can be here. The kind that the row has is always among them. */
export function amountOptions(row: ChangeDraft, host: ChangeHost): Partial<Record<AmountKind, string>> {
  const target = targetOf(row), dice = takesDice(target), now = amountKind(row.amount), by = now === "grows" ? (row.amount as GrowingAmount).by : host.grows;
  const offers: [AmountKind, string, boolean][] = [
    ["plain", dice ? "a number or dice" : "a number", true],
    ["walk", "the walking speed", row.kind === "gives"], ["walk x2", "twice the walking speed", row.kind === "gives"],
    ...Object.entries(NUMBER_NAMES).map(([key, name]) => [key as AmountKind, `the ${name}`, row.kind === "add" && (dice || target === "ac" || target === "dc")] as [AmountKind, string, boolean]),
    ["classLevel", "the class level", dice && host.grows === "classLevel"],
    ["level", "the character’s level", target === "hpMax" && !!host.characterLevel],
    ["grows", by === "classLevel" ? "grows with the class level" : "grows with the slot", !!host.grows && row.kind === "add" && (dice || target === "hpMax" || target === "speed" && host.grows === "slot")],
    ["ask", "typed when it is used", row.kind === "add" && !!host.asks?.includes(target)],
    ["printed", "the number of its feature", false],
  ];
  const near = row.reach !== undefined && !host.lasting;
  return Object.fromEntries(offers.filter(([key, , offered]) => offered && (!near || key === "plain" || key === "ask") || key === now).map(([key, name]) => [key, name]));
}

export function withAmountKind(row: ChangeDraft, kind: AmountKind, host: ChangeHost): ChangeDraft {
  if (kind === amountKind(row.amount)) return row;
  const plain = isPlainAmount(row.amount) && row.amount !== undefined ? row.amount : startChange(targetOf(row), host, howOf(row)).amount as number;
  const by = host.grows ?? "slot";
  const amount = kind === "plain" ? plain : kind === "walk" || kind === "walk x2" ? kind : kind === "ask" ? { ask: "" } : kind === "printed" ? { printed: true }
    : kind === "grows" ? { by, steps: [[1, plain]] } : { of: kind };
  // A share of one number of the character and its minimum are that of the next one too.
  const shared = typeof amount === "object" && "of" in amount && isHolder(row.amount) ? edited(row, { amount: { ...row.amount, ...amount } }) : undefined;
  return shared && !statChangeIssues(shared).some(({ path }) => path === "amount") ? shared : edited(row, { amount });
}

/** The limits that this form has no field for. They stand in the finished line, and the person is told that they stay. */
export const keepsMore = (row: ChangeDraft): boolean => ["rule", "rank", "perAttuned", "positive", "while"].some(key => key in row)
  || Object.keys((row.only ?? {}) as object).some(key => ["reach", "types", "picked", "purpose", "proficient"].includes(key) && !(row.to === "dc" && key === "purpose"))
  || typeof row.amount === "object" && row.amount !== null && ("times" in row.amount || "atLeast" in row.amount);

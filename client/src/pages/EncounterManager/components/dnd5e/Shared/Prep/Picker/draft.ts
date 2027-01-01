import type { EncounterPrepTemplate } from "shared/DTO/encounterPrep.js";
import type { PrepPick } from "shared/domain/encounters/dnd5e/combat/rosterRequest.js";
import type { Affiliation, SlotId, TurnGroup } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { rollNpcInitiative, rollPrepHp } from "shared/domain/encounters/dnd5e/combat/prep.js";
import { defaultGroupName } from "shared/domain/encounters/dnd5e/combat/rosterSharing.js";
import { parseScore } from "../../parseScore.js";

export const COPY_LIMIT = 100;
export const HP_LIMIT = 2_147_483_647;
export type Method = "blank" | "roll" | "enter";
export interface CopyLabels { publicName?: string; privateLabel?: string; icon?: string }

/** One set of options for some copies of a template. Two entries of one template stay apart until they are added. */
export interface Entry {
  id: number;
  template: EncounterPrepTemplate;
  count: number;
  side: Affiliation;
  reserve: boolean;
  hidden: boolean;
  hp: "average" | "roll" | "fixed";
  fixed: string;
  /** Holds while a single copy is left, so raising the count again restores the shared turn. */
  shared: boolean;
  /** An existing shared turn these copies join. */
  join?: number;
  /** The GM's own choice. Without one the placement decides. */
  method?: Method;
  sharedTotal: string;
  /** By copy, like `labels`. Both may outlast a lowered count. */
  totals: string[];
  labels: CopyLabels[];
}

export interface Draft {
  entries: Entry[];
  nextId: number;
  /** The entry that arrives next, once. */
  insert?: number;
}

export const EMPTY_DRAFT: Draft = { entries: [], nextId: 1 };

export const isPc = ({ template }: Pick<Entry, "template">) => template.role === "pc";
export const sharesTurn = ({ shared, count }: Entry) => shared && count > 1;
export const turnsIn = (entry: Entry) => entry.join !== undefined ? 0 : sharesTurn(entry) ? 1 : entry.count;
export const total = ({ entries }: Draft) => entries.reduce((sum, entry) => sum + entry.count, 0);
export const entriesOf = ({ entries }: Draft, templateId: number) => entries.filter(entry => entry.template.templateId === templateId);
export const canRollHp = ({ template }: Pick<Entry, "template">) => rollPrepHp(template, () => 1) !== null;
export const canRollScore = ({ template }: Pick<Entry, "template">) => rollNpcInitiative(template, () => 1) !== null;

/** In a running fight a creature that arrives rolls when it is added. Preparation, a reserve and a player start blank. */
export function methodOf(entry: Entry, live: boolean): Method {
  if (isPc(entry) || entry.join !== undefined) return "blank";
  return entry.method ?? (live && !entry.reserve && canRollScore(entry) ? "roll" : "blank");
}

/** The typed total of one of its turns. */
export const totalAt = (entry: Entry, turn: number) => (entry.shared ? entry.sharedTotal : entry.totals[turn]) ?? "";

export const fixedHp = ({ fixed }: Entry) => {
  const value = Number(fixed);
  return /^\d+$/.test(fixed.trim()) && value > 0 && value <= HP_LIMIT ? value : null;
};

/** What has to be settled before this entry can be added. */
export function problemOf(entry: Entry, live: boolean, groups: readonly Pick<TurnGroup, "id">[]): string | undefined {
  if (entry.join !== undefined && !groups.some(group => group.id === entry.join)) return "That shared turn is gone. Choose the turns again.";
  if (isPc(entry)) return undefined;
  if (entry.hp === "roll" && !canRollHp(entry)) return "These hit dice cannot be rolled. Choose average or fixed HP.";
  if (entry.hp === "fixed" && fixedHp(entry) === null) return "Enter a positive whole number for HP.";
  const method = methodOf(entry, live);
  if (method === "roll" && !canRollScore(entry)) return "Its Dexterity is unknown. Enter a total or choose Blank.";
  if (method !== "enter") return undefined;
  const scores = Array.from({ length: turnsIn(entry) }, (_, turn) => parseScore(totalAt(entry, turn)));
  return scores.every(score => score.ok && score.value !== null) ? undefined : "Enter each initiative total or choose Blank.";
}

const replace = (draft: Draft, id: number, change: (entry: Entry) => Entry): Draft =>
  ({ ...draft, entries: draft.entries.map(entry => entry.id === id ? change(entry) : entry) });

/** An insert was chosen for one turn with a score, so another placement, turn or method gives it up. */
export function edit(draft: Draft, id: number, change: Partial<Omit<Entry, "id" | "template" | "count">>): Draft {
  const kept = !["reserve", "shared", "join", "method"].some(key => key in change);
  return { ...replace(draft, id, entry => ({ ...entry, ...change })), insert: kept ? draft.insert : undefined };
}

/** Labels are no part of a turn. */
export function label(draft: Draft, id: number, copy: number, change: CopyLabels): Draft {
  return replace(draft, id, entry => {
    const labels = [...entry.labels];
    labels[copy] = { ...labels[copy], ...change };
    if (!labels[copy].publicName?.trim()) delete labels[copy].icon;
    return { ...entry, labels };
  });
}

export function pick(draft: Draft, template: EncounterPrepTemplate): Draft {
  const entry: Entry = { id: draft.nextId, template, count: 1, side: template.partyMember ? "party" : "enemy", reserve: false, hidden: false,
    hp: "average", fixed: String(template.hp), shared: false, sharedTotal: "", totals: [], labels: [] };
  return { entries: [...draft.entries, entry], nextId: draft.nextId + 1 };
}

/** The last copies go first. At none the entry goes. */
export function setCount(draft: Draft, id: number, count: number): Draft {
  const entry = draft.entries.find(item => item.id === id);
  if (!entry || !Number.isInteger(count) || count < 0 || isPc(entry) && count > 1 || total(draft) - entry.count + count > COPY_LIMIT) return draft;
  return { ...(count ? replace(draft, id, item => ({ ...item, count })) : { ...draft, entries: draft.entries.filter(item => item !== entry) }), insert: undefined };
}

/** Moves the last copies into an entry of their own, with everything typed for them. A shared turn keeps its
 * total and the new one starts blank. Totals of independent turns travel with their copies. */
export function splitOff(draft: Draft, id: number, count: number, reserve: boolean): Draft {
  const at = draft.entries.findIndex(entry => entry.id === id);
  const entry = draft.entries[at];
  if (!entry || !Number.isInteger(count) || count < 1 || count >= entry.count) return draft;
  const first = entry.count - count;
  const left = { ...entry, count: first, labels: entry.labels.slice(0, first), totals: entry.totals.slice(0, first) };
  const moved: Entry = { ...entry, id: draft.nextId, count, reserve, join: undefined, sharedTotal: "",
    labels: entry.labels.slice(first, entry.count), totals: entry.totals.slice(first, entry.count),
    ...(entry.shared && entry.method === "enter" && { method: "blank" as const }) };
  return { entries: draft.entries.toSpliced(at, 1, left, moved), nextId: draft.nextId + 1 };
}

/** The request these entries make, one pick per copy in entry order. New shared turns are named as the roster would. */
export function toPicks({ entries, insert }: Draft, live: boolean, groups: readonly TurnGroup[], after?: SlotId): PrepPick[] {
  const picks: PrepPick[] = [];
  const named: Pick<TurnGroup, "name">[] = [...groups];
  for (const entry of entries) {
    const { template, count } = entry;
    const pc = isPc(entry);
    const method = methodOf(entry, live);
    const founder = picks.length;
    const joins = groups.find(group => group.id === entry.join);
    for (let copy = 0; copy < count; copy++) {
      const { publicName, privateLabel, icon } = entry.labels[copy] ?? {};
      const score = parseScore(totalAt(entry, copy));
      const opens = !joins && (copy === 0 || !sharesTurn(entry));
      let group: PrepPick["group"];
      if (joins) group = { kind: "existing", groupId: joins.id };
      else if (sharesTurn(entry)) {
        const name = copy ? "" : defaultGroupName(named, [template.templateId], new Map([[template.templateId, template]]));
        if (!copy) named.push({ name });
        group = copy ? { kind: "same", pickIndex: founder } : { kind: "new", name };
      }
      picks.push({
        templateId: template.templateId, hidden: entry.hidden, inReserve: entry.reserve, affiliation: entry.side,
        hp: pc ? "average" : entry.hp === "fixed" ? fixedHp(entry) ?? "average" : entry.hp,
        displayName: publicName?.trim() || undefined, privateLabel: privateLabel?.trim() || undefined,
        ...(!pc && publicName?.trim() && icon && { icon }),
        ...(group && { group }),
        ...(opens && method === "roll" && { initiative: "roll" as const }),
        ...(opens && method === "enter" && score.ok && score.value !== null && { initiative: score.value }),
        ...(opens && after !== undefined && entry.id === insert && { actNext: after }),
      });
    }
  }
  return picks;
}

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

/** How many turns arrive now and how many wait. */
export function turnsText(draft: Draft, live: boolean, short = false): string {
  const count = (reserve: boolean) => draft.entries.reduce((sum, entry) => sum + (entry.reserve === reserve ? turnsIn(entry) : 0), 0);
  const [now, held] = [count(false), count(true)];
  if (!held) return now || !draft.entries.length ? plural(now, "turn") : "No new turn";
  return [now > 0 && (short ? `${now} ${live ? "active" : "opening"}` : plural(now, `${live ? "active" : "opening"} turn`)),
    short ? `${held} reserve` : plural(held, "reserve turn")].filter(Boolean).join(" · ");
}

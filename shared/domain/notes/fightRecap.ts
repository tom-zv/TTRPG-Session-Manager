/** The recap of an ended fight as Markdown, from the same results and totals the GM's statistics show. */
import type { CombatEventRecord, EncounterCombatStats } from "shared/DTO/combatStats.js";

/** A part of the text. A name knows whether the players may not know it. */
export type RecapPiece = string | { name: string; hidden: boolean };

export interface FightRecap {
  text: string;
  /** The same text in parts. */
  pieces: RecapPiece[];
  /** The names in it that the players could not see at the End, as the GM knows them. */
  hiddenNames: string[];
}

/** A name that reads as exactly its characters, also in a heading, a table, a list and in Obsidian. */
export function plainText(name: string): string {
  return name
    .replace(/[\s\0]+/g, " ")
    .trim()
    .replace(/[\\`*_[\]<>|~=%&#$^{}]/g, "\\$&")
    // What would start a list inside a list item.
    .replace(/^([-+])(?=\s|$)/, "\\$1")
    .replace(/^(\d{1,9})([.)])(?=\s|$)/, "$1\\$2");
}

const pad2 = (value: number) => String(value).padStart(2, "0");
/** The local date, the same in every browser language. */
export function recapDate(iso: string): string {
  const at = new Date(iso);
  return `${at.getFullYear()}-${pad2(at.getMonth() + 1)}-${pad2(at.getDate())}`;
}
export const recapRounds = (rounds: number) => `${rounds} ${rounds === 1 ? "round" : "rounds"}`;

const wentDown = (event: CombatEventRecord) => event.eventType === "downed" || event.eventType === "damage" && event.causedDown;
const wasKilled = (event: CombatEventRecord) => event.eventType === "killed" || event.eventType === "damage" && event.causedKill;

export function writeFightRecap(stats: EncounterCombatStats, endedAt: string | null): FightRecap {
  const hidden = new Set(stats.hiddenAtEnd ?? []);
  const events = stats.events.filter(event => !event.isVoided);
  const hiddenNames = new Set<string>();
  const pieces: RecapPiece[] = [];
  const say = (...parts: RecapPiece[]) => { pieces.push(...parts); };
  const named = (name: string, instances: readonly (number | null)[]): RecapPiece => {
    const isHidden = instances.some(id => id !== null && hidden.has(id));
    if (isHidden) hiddenNames.add(name);
    return { name: plainText(name) || "Unnamed", hidden: isHidden };
  };
  const target = (event: CombatEventRecord) => named(event.targetName, [event.targetInstanceId]);
  const by = (event: CombatEventRecord): RecapPiece[] => {
    if (event.sourceKind === "environment") return ["by the environment"];
    const name = event.sourceName ?? event.sourceGroup?.name;
    if (event.sourceKind === "unknown" || !name) return ["no credit recorded"];
    // Of a group without a known member, any could have been the one.
    return ["by ", named(name, event.sourceInstanceId === null ? event.sourceGroup?.memberIds ?? [] : [event.sourceInstanceId])];
  };
  const list = (title: string, found: readonly CombatEventRecord[], more: (event: CombatEventRecord) => string = () => "") => {
    if (found.length === 0) return say(`\n\n**${title}:** no one`);
    say(`\n\n**${title}**\n`);
    for (const event of found) say("\n- ", target(event), `, round ${event.roundNum}, `, ...by(event), more(event));
  };

  say(`### ${plainText(stats.encounterName) || "Unnamed fight"}\n\n${endedAt ? recapDate(endedAt) : "End date not recorded"}, ${recapRounds(stats.totalRounds)}`);

  const party = stats.combatants.filter(({ side }) => side === "party")
    .sort((a, b) => b.damageDealt - a.damageDealt || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  if (party.length === 0) say("\n\nNothing was recorded for the party.");
  else {
    say("\n\n| Character | Damage dealt | Damage taken | Healing done | Times down |\n| --- | ---: | ---: | ---: | ---: |");
    for (const row of party) {
      const instances = row.members ? row.members.map(({ instanceId }) => instanceId) : [row.instanceId];
      say("\n| ", named(row.name, instances), ` | ${row.damageDealt} | ${row.damageTaken} | ${row.healingDone} | ${row.timesDowned} |`);
    }
  }

  const isRevivedAfter = (killed: CombatEventRecord) => events.slice(events.indexOf(killed) + 1)
    .some(event => event.eventType === "revived" && event.targetInstanceId === killed.targetInstanceId);
  list("Killed", events.filter(wasKilled), event => (isRevivedAfter(event) ? ", revived later" : ""));
  list("Went down", events.filter(wentDown));

  const hits = events.filter(({ eventType }) => eventType === "damage");
  const biggest = hits.reduce((most, { effectiveAmount }) => Math.max(most, effectiveAmount), 0);
  if (biggest === 0) say("\n\n**Biggest hit:** none");
  else {
    say("\n\n**Biggest hit:** ");
    hits.filter(({ effectiveAmount }) => effectiveAmount === biggest).forEach((event, index) => {
      say(index ? "; " : "", `${biggest} to `, target(event), `, round ${event.roundNum}, `, ...by(event));
    });
  }

  return { text: pieces.map(piece => (typeof piece === "string" ? piece : piece.name)).join(""), pieces, hiddenNames: [...hiddenNames] };
}

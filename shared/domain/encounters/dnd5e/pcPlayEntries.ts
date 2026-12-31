import { monkReactions } from "./pcMonk/reactions.js";
import { monkPool, pcMonk } from "./pcMonk/grants.js";
import type {
  PcAttack, PcBuild, PcCalculatedSheet, PcFeature, PcFeatureId, PcPlayModule, PcPoolView, PcSheet, PcSpellView, PcTiming,
} from "../../../DTO/pcSheets/types.js";
import type { PcReaction, ReactionCost, ReactionUse } from "../../../DTO/pcSheets/reactions.js";
import { drakeReaction } from "./pcDrakewarden.js";
import { paladinActions } from "./pcPaladin/reactions.js";
import { withFlashTiming } from "./artificer/rules.js";
import { pcRecallText } from "./pcSpellRecall.js";
import { pcCastingRows } from "./pcClassPreparations.js";
import { buildSpellLookup, resolveSpell, type SpellRef, type SpellSummary } from "../../dnd5e/spell.js";

/** What can sit on a character's Play tab, under which key, with which timing. Used by Play and by the server's reaction summary. */

export type PlayAttack = PcCalculatedSheet["attacks"][number];

export type PlayEntry = {
  key: string;
  label: string;
  /** Whether Play shows it when the player has not chosen. */
  suggested: boolean;
  shown: boolean;
};

export type ActionEntry = PlayEntry & { timing: PcTiming } & (
  /** `feature`: the feature the attack belongs to, whose uses and text its row carries. */
  | { kind: "attack"; attack: PlayAttack; feature?: PcFeature }
  | { kind: "spell"; spell: PcSpellView }
  | { kind: "feature"; feature: PcFeature }
);

export const shownBy = (build: PcBuild, module: PcPlayModule, key: string, suggested: boolean) => {
  const choices = build.playChoices?.[module];
  return choices && Object.hasOwn(choices, key) ? choices[key] : suggested;
};

/** Every acquired feature: structured features, then legacy stat-block rows (shown under Custom). */
export function acquiredFeatures(features: PcFeature[], legacy: PcFeature[]): PcFeature[] {
  return [...features, ...legacy];
}

/** A link only resolves to that visible spell. Older sheets identify the spell by name and book. */
export const catalogSpellRef = ({ name, source, spellId }: Pick<PcSpellView, "name" | "source" | "spellId">): SpellRef =>
  ({ name, source, spellId });

/** The spells that need `catalogSpellRef`, among those the character can cast now. */
export const untimedSpells = (sheet: PcSheet): PcSpellView[] =>
  sheet.calculated.spells.filter(spell => castable(spell) && !spell.details?.castingTime);

export type PcCastingRef = Pick<PcSpellView, "name" | "source" | "spellId" | "note">;
export type PcCastingLookup = (spell: PcCastingRef) =>
  (Pick<SpellSummary, "castingTime" | "concentration"> & Partial<Pick<SpellSummary, "id" | "level">>) | undefined;

/** Use the same visible index for action timing and for concentration when casting. */
export function catalogCasting(spells: readonly SpellSummary[]): PcCastingLookup {
  const lookup = buildSpellLookup(spells);
  return spell => resolveSpell(lookup, catalogSpellRef(spell));
}

export function catalogCastingTimes(spells: readonly SpellSummary[]): (spell: PcSpellView) => string | undefined {
  const catalog = catalogCasting(spells);
  return spell => catalog(spell)?.castingTime;
}

/** "1 bonus action" → bonus action. Anything slower than an action ("10 minutes") is `other`. */
export function spellTiming(castingTime: string | undefined): PcTiming {
  const unit = /^\s*(?:\d+\s+)?(bonus action|reaction|action)\b/i.exec(castingTime ?? "")?.[1].toLowerCase();
  return unit === "bonus action" || unit === "reaction" || unit === "action" ? unit : "other";
}

/** Ready to cast now, slots aside. */
export const castable = (spell: PcSpellView) => spell.prepared || (spell.eligible && spell.availability === "learned");

/**
 * Whether an attack's row stands for this feature too: it is linked, and the feature has no other use
 * of its own. A bonus action that readies an attack (Dreadnaught) keeps its own row.
 */
const drawnBy = (attack: PcAttack, feature: PcFeature) =>
  attack.featureId === feature.id && (feature.timing === undefined || feature.timing === attack.timing);

/** Features an attack's row already covers, so neither Actions nor Features lists them again. */
export const featuresInAttacks = (build: PcBuild): ReadonlySet<PcFeatureId> =>
  new Set(build.features.filter(feature => build.attacks.some(attack => drawnBy(attack, feature))).map(feature => feature.id));

/**
 * Everything that can sit in Actions: attacks, the spells ready to cast, and timed features. Attacks and
 * features show by default. So do bonus-action and reaction spells: they are few and the easiest to
 * forget on a turn. Other spells wait for the player to pick them.
 */
export function actionEntries(
  sheet: PcSheet, entries: PcFeature[], catalogCastingTime?: (spell: PcSpellView) => string | undefined,
): ActionEntry[] {
  const { attacks, spells } = sheet.calculated;
  const features = withFlashTiming(sheet, entries);
  const covered = featuresInAttacks(features === entries ? sheet.build : { ...sheet.build, features });
  const monk = monkReactions(sheet);
  const timed = drakeReaction(sheet, paladinActions(sheet, features)).filter(feature => monk.has(feature.id) || (feature.timing && !covered.has(feature.id)));
  const named = new Set([...attacks, ...timed].map(entry => entry.name.trim().toLowerCase()));
  const entry = (key: string, label: string, suggested: boolean): PlayEntry =>
    ({ key, label, suggested, shown: shownBy(sheet.build, "actions", key, suggested) });
  return [
    ...attacks.map((attack): ActionEntry => ({
      ...entry(attack.id, attack.name, true), kind: "attack", timing: attack.timing, attack,
      feature: features.find(feature => drawnBy(attack, feature)),
    })),
    ...pcCastingRows(spells)
      .filter(spell => castable(spell) && !attacks.some(({ roll }) =>
        roll.kind === "spell" && roll.sourceId === spell.sourceId && roll.spellId === spell.id))
      .map((spell): ActionEntry => {
        const timing = spellTiming(spell.details?.castingTime || catalogCastingTime?.(spell));
        const suggested = (timing === "bonus action" || timing === "reaction") && !named.has(spell.name.trim().toLowerCase());
        return { ...entry(`spell:${spell.sourceId}:${spell.id}`, spell.name, suggested), kind: "spell", timing, spell };
      }),
    ...timed.map((feature): ActionEntry => ({ ...entry(feature.id, feature.name, true), kind: "feature",
      timing: monk.has(feature.id) ? "reaction" : feature.timing ?? "other", feature })),
  ];
}

/** Positional keys of a stat block's own actions. Inserting an action moves them, so nothing may be saved under one. */
export const isPositionalPlayKey = (key: string) => key.startsWith("legacy:");

/** The spell a Play row casts: its own, or the one a spell attack is made with. */
export function entrySpell(sheet: PcSheet, entry: ActionEntry): PcSpellView | undefined {
  if (entry.kind === "spell") return entry.spell;
  if (entry.kind !== "attack" || entry.attack.roll.kind !== "spell") return undefined;
  const { sourceId, spellId } = entry.attack.roll;
  return sheet.calculated.spells.find(spell => spell.sourceId === sourceId && spell.id === spellId);
}

/** The counters a feature's reaction spends one use of, or an attack's through its feature. */
export function linkedPools(sheet: PcSheet, entry: ActionEntry): PcPoolView[] {
  if (entry.kind === "feature") {
    const grant = monkReactions(sheet).get(entry.feature.id);
    if (grant === "redirect" || grant === "oldRedirect") {
      const monk = pcMonk(sheet.build);
      const focus = monk && monkPool(monk, sheet, "focus-points");
      return focus ? [focus] : [];
    }
    if (grant) return [];
  }
  const ids = entry.kind === "spell" ? [] : entry.feature?.poolIds ?? [];
  return ids.flatMap(id => sheet.calculated.pools.find(pool => pool.id === id) ?? []);
}

/** The slot that can pay for this spell, whatever is left of it, in the words of Play's cast choice. */
function slotCost(sheet: PcSheet, spell: PcSpellView): string {
  const payers = sheet.calculated.pools.filter(({ slotLevel, slotFor }) =>
    slotLevel !== undefined && slotLevel >= spell.level && (!slotFor || slotFor.includes(spell.id)));
  const kinds = new Set(payers.map(pool => pool.kind));
  if (kinds.size > 1) return "Spell slot";
  return kinds.has("slot") || !payers.length ? `Level ${spell.level} slot` : payers[0].label;
}

/** What a reaction always costs, whatever is left now: the spell's slot or granted use, or the feature's counters. */
function fixedCosts(sheet: PcSheet, entry: ActionEntry): string[] {
  const label = (id: string | undefined) => sheet.calculated.pools.find(pool => pool.id === id)?.label;
  const spell = entrySpell(sheet, entry);
  if (spell) {
    const { binding } = spell;
    if (binding?.kind === "resource") return [`${label(spell.rights?.poolId) ?? "Class resource"} × ${binding.amount}`];
    if (binding?.kind === "limited" || binding?.kind === "pactSlot") return [label(spell.rights?.poolId) ?? "Limited use"];
    if (binding || spell.atWill || spell.level === 0) return [];
    return [spell.withSlot === false ? label(spell.freeUsePoolId) ?? "Limited use" : slotCost(sheet, spell)];
  }
  return linkedPools(sheet, entry).map(pool => pool.label);
}

/** One cost of a use, as the table reads it. */
export const reactionCostText = (cost: ReactionCost) => cost.kind === "freeUse" ? `${cost.amount} free ${cost.amount === 1 ? "use" : "uses"}`
  : cost.kind === "slot" ? `${cost.amount} ${cost.label}` : `${cost.label} × ${cost.amount}`;

/** "1 level 1 slot · Reaction used": what a use took, beside its name. */
export const reactionUseCost = ({ costs, override, spellRecall }: ReactionUse) =>
  [...costs.map(reactionCostText), ...(spellRecall ? [pcRecallText(spellRecall)] : []), override ? "Reaction stayed used" : "Reaction used"].join(" · ");

/** "Cast Shield · 1 level 1 slot · Override": a named use for everyone who sees who made it. */
export const reactionUseText = ({ name, spell, costs, override, spellRecall }: ReactionUse) =>
  [`${spell ? "Cast" : "Used"} ${name}`, ...costs.map(reactionCostText), ...(spellRecall ? [pcRecallText(spellRecall)] : []), ...(override ? ["Override"] : [])].join(" · ");

export const isNamedReaction = (entry: ActionEntry) => entry.timing === "reaction";

/** The named reactions of a sheet, in Play's order. */
export function namedReactions(sheet: PcSheet, catalogCastingTime?: (spell: PcSpellView) => string | undefined): PcReaction[] {
  return actionEntries(sheet, acquiredFeatures(sheet.build.features, sheet.legacyFeatures), catalogCastingTime)
    .filter(isNamedReaction)
    .map(entry => ({ key: entry.key, name: entry.label, shown: entry.shown, costs: fixedCosts(sheet, entry) }));
}

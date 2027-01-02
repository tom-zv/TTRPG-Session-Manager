import type { PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import { BRIEF_ENDINGS } from "shared/domain/dnd5e/spellEffect.js";
import type { EffectApplication, EffectsState } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import { castTermsOf } from "shared/domain/encounters/dnd5e/pcCastingTime.js";

/** Whose cast of which spell lasts a minute without concentration. The same one held by concentration, or from an item, is another. */
const briefOf = ({ source, snapshot, preset }: EffectApplication) => typeof source === "number" && !snapshot.concentration && preset?.kind === "spell"
  && BRIEF_ENDINGS.every(ending => snapshot.endsWhen?.includes(ending)) ? briefKey(source, preset.id) : undefined;

/** What such a cast looks up, found or not. Written whenever one begins or ends, by whatever cause. Two writers never depend on each other. */
export const briefKey = (caster: number, spellId: number) => `linkEdit:brief:${caster}:${spellId}`;

/** The same for a feature whose next use ends the one before (`FeatureUse.single`). */
export const singleKey = (user: number, name: string) => `linkEdit:single:${user}:${name}`;

/** What makes way for the next such cast of this spell. */
export const earlierBrief = (effects: EffectsState | undefined, caster: number, spellId: number) =>
  (effects?.applications ?? []).filter(app => briefOf(app) === briefKey(caster, spellId));

/** What an effect is the only one of, for its source. */
const keyOf = (app: EffectApplication) => app.single !== undefined && typeof app.source === "number" ? singleKey(app.source, app.single) : briefOf(app);

/** The keys of what began or ended between two boards. */
export function changedSingles(before: EffectsState | undefined, after: EffectsState | undefined): string[] {
  const keys = (effects: EffectsState | undefined) => new Map((effects?.applications ?? []).map(app => [app.id, keyOf(app)]));
  const old = keys(before), now = keys(after);
  return [...new Set([...old.keys(), ...now.keys()])].flatMap(id => old.get(id) === now.get(id) ? [] : [old.get(id), now.get(id)].filter(key => key !== undefined));
}

/** The spell that the sheet casts this way, by the terms of the grant that pays. */
export function briefSpell({ calculated }: Pick<PcSheet, "calculated">, command: PcSheetCommand): number | undefined {
  const spell = command.kind === "cast" ? calculated.spells.find(row => row.sourceId === command.sourceId && row.id === command.spellId) : undefined;
  return command.kind === "cast" && spell && castTermsOf(spell, command.payment)?.brief === true ? spell.spellId : undefined;
}

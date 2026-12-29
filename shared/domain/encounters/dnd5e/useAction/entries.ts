import type { PcFeature, PcSheet, PcSpellView } from "../../../../DTO/pcSheets/types.js";
import { acquiredFeatures, actionEntries, entrySpell } from "../pcPlayEntries.js";
import { bindCreatureUse, type UseCreature } from "./creature.js";
import { SECOND_WIND } from "./definitions.js";
import { pcUseOffer } from "./sheet.js";
import type { UseEntry } from "./types.js";

/**
 * What a sheet can use in an encounter, in Play's order and under Play's keys, whether Play shows it or not. An entry
 * nothing here works out is `manual` with the reason. Drafts only: the server binds again against the current record.
 */
export function pcUseEntries(sheet: PcSheet, catalogCastingTime?: (spell: PcSpellView) => string | undefined): UseEntry[] {
  const features = acquiredFeatures(sheet.build.features, sheet.legacyFeatures);
  const offered = ({ key, name, timing, source }: Pick<UseEntry, "key" | "name" | "timing"> & { source: Exclude<UseEntry["source"], { kind: "creatureAction" }> }): UseEntry => {
    const offer = pcUseOffer(sheet, source, { from: "sheet" });
    return "code" in offer ? { key, name, source, timing, coverage: { status: "manual", reason: offer }, applies: false, payments: [] } : { key, name, source, ...offer };
  };
  const listed = actionEntries(sheet, features, catalogCastingTime).flatMap((entry): UseEntry[] => {
    const spell = entrySpell(sheet, entry);
    const { key, label: name, timing } = entry;
    if (spell) return [offered({ key, name, timing, source: { kind: "pcSpell", sourceId: spell.sourceId, spellId: spell.id } })];
    const feature = entry.kind === "spell" ? undefined : entry.feature;
    // A weapon attack stands for no feature. The existing attack tools have it.
    return feature ? [offered({ key, name, timing, source: { kind: "pcFeature", featureId: feature.id } })] : [];
  });
  // An imported feature has no timing until its player sets one, so Play does not list it among its actions.
  const isUntimed = (feature: PcFeature) => feature.source.name === SECOND_WIND.name
    && !listed.some(({ source }) => source.kind === "pcFeature" && source.featureId === feature.id);
  return [...listed, ...sheet.build.features.filter(isUntimed).map(feature =>
    offered({ key: feature.id, name: feature.name, timing: "other", source: { kind: "pcFeature", featureId: feature.id } }))];
}

/** The actions of a stat block, in its order. Traits and spellcasting are not among them. */
export function creatureUseEntries(creature: UseCreature): UseEntry[] {
  return (creature.actions ?? []).map((action, index): UseEntry => {
    const source = { kind: "creatureAction", section: action.actionType, name: action.name } as const;
    const { actionType } = action;
    const timing: UseEntry["timing"] = actionType === "action" || actionType === "bonus action" || actionType === "reaction" ? actionType : "other";
    const base = { key: `${actionType}:${index}`, name: action.name, source, timing, payments: [] };
    const bound = bindCreatureUse(creature, source);
    if (!bound.ok) return { ...base, coverage: { status: "manual", reason: bound.refusal }, applies: false };
    const { definition, fingerprint, coverage, applies } = bound.use;
    return { ...base, definition, fingerprint, coverage, applies };
  });
}

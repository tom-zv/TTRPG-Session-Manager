import type { CompositionGroup, CompositionMember, StartingEffect } from "shared/DTO/encounterLibrary.js";
import { effectKey, type EffectOffer } from "shared/DTO/effects/library.js";
import type { EffectPreset } from "shared/DTO/effects/types.js";
import { resolveEffectSnapshot } from "shared/domain/dnd5e/effects/spec.js";
import { offeredPreset } from "shared/domain/dnd5e/spellEffect.js";
import { effectAnchors } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import { rollNpcInitiative, rollPrepHp } from "shared/domain/encounters/dnd5e/combat/prep.js";
import { variantsOf } from "shared/domain/encounters/dnd5e/useAction/resolve.js";
import { useEffects } from "src/pages/Compendium/api/query/useEffectQueries.js";
import { usePrepTemplates } from "src/pages/EncounterManager/api/dnd5e/encounters/prepApi.js";

/** What a starting effect names, among what is offered now. */
export const findOffer = (presets: readonly EffectOffer[] | undefined, effect: StartingEffect) =>
  effect.type === "preset" ? presets?.find(offer => effectKey(offer) === effectKey(effect.effect)) : undefined;

/** What the table chooses for a starting spell effect, as its form asks. `unchosen`: it still has to. */
export function choiceOf(effect: StartingEffect, preset: EffectPreset | undefined) {
  const choice = effect.type === "preset" && effect.effect.kind === "spell" ? variantsOf({ steps: [], effect: preset }) : undefined;
  return { choice, unchosen: !!choice?.asked && effect.type === "preset" && effect.variantKey === undefined };
}

/** Compares an entry with the creatures and presets as they are now. Every write waits for it. */
export function useEntryCheck({ campaignId, userId, destination, members, groups, effects, picking = false }: {
  campaignId: number;
  userId: number;
  /** Where the entry lives, which decides the presets it may name. */
  destination: number | null;
  members: readonly CompositionMember[];
  groups: readonly CompositionGroup[];
  effects: readonly StartingEffect[];
  /** An effect can be edited here, so its picker offers the presets. */
  picking?: boolean;
}) {
  const prep = usePrepTemplates(campaignId, userId);
  // The full preset list is large. An entry that names no preset never waits on it, and reads it only to offer a choice.
  const usesPresets = effects.some(effect => effect.type === "preset");
  const presets = useEffects({ campaignId: destination, userId, isGm: true }, { enabled: usesPresets || picking });
  const loading = prep.isFetching || (usesPresets && presets.isFetching);
  const failed = !!prep.error || (usesPresets && !!presets.error);
  const choices = members.map(member => {
    const current = prep.data?.find(template => template.templateId === member.templateId);
    const group = groups.find(entry => entry.key === member.groupKey);
    const canRollHp = current && rollPrepHp(current, () => 1) !== null;
    const canRollTurn = rollNpcInitiative(current, () => 1) !== null;
    const turn = group?.rollerKey === member.key ? group.initiative : member.initiative;
    const issue = member.hp === "roll" && !canRollHp ? "Unsupported formula. Edit this entry and choose average or fixed HP."
      : turn === "roll" && !canRollTurn ? "Initiative roll unavailable. Edit this entry and choose fixed or unset."
      : undefined;
    return { current, group, canRollHp, canRollTurn, issue };
  });
  const issues = [...new Set(choices.flatMap(choice => choice.issue ?? []))];
  const drift = choices.some(({ current }, index) => !current || current.name !== members[index].templateName || current.role !== members[index].role)
    || effects.some(effect => effect.type === "preset" && findOffer(presets.data, effect)?.revision !== effect.effect.revision);
  return {
    templates: prep.data, presets: presets.data ?? [], choices, issues, loading, failed, drift: drift && !loading,
    ready: !loading && !failed && !drift && !issues.length,
    effectName: (effect: StartingEffect) => effect.type === "manual" ? effect.name || "New effect"
      : findOffer(presets.data, effect)?.preset.name ?? "Effect preset " + effectKey(effect.effect),
    retry: () => {
      void prep.refetch();
      if (usesPresets) void presets.refetch();
    },
    /** The picker's own read. It holds back no save, and `loading` and `failed` tell of it once a preset is named. */
    picker: !picking || usesPresets ? undefined
      : { loading: presets.isFetching && !presets.isSuccess, failed: presets.isError && !presets.isFetching, retry: () => void presets.refetch() },
  };
}

/** The first reason these starting effects cannot be saved. */
export function validateEffects(effects: readonly StartingEffect[], keys: ReadonlySet<string>, presets: readonly EffectOffer[]) {
  const concentrating = new Set<string>();
  for (const effect of effects) {
    const source = typeof effect.source === "object" ? effect.source.key : undefined;
    if (source && !keys.has(source)) return "Select an included member as the source.";
    if (!effect.targets.length || effect.targets.some(target => !keys.has(target.key))) {
      return "Select included members for every effect target.";
    }
    const offer = findOffer(presets, effect);
    const preset = effect.type === "manual" ? { name: effect.name } : offer && offeredPreset(offer, effect.castLevel);
    if (choiceOf(effect, preset).unchosen) return `Choose the effect of ${preset!.name}.`;
    const variantKey = effect.type === "preset" ? effect.variantKey ?? undefined : undefined;
    let linked = false;
    // The shared clock exists even when every target replaces its duration.
    for (const target of [undefined, ...effect.targets]) {
      const overrides = { ...effect.overrides, ...target?.overrides };
      const result = resolveEffectSnapshot(preset, { variantKey, overrides });
      if (!result.ok) return result.issues[0].message;
      const { duration, conditions, saves, concentration } = result.value;
      if (effectAnchors(result.value).length) return "Choose only source or target turns.";
      if (conditions.some(condition => condition.name === "exhaustion")) return "Track exhaustion separately.";
      if (effect.type === "manual" && overrides.saves?.some(save => save.dc.kind !== "manual" && save.dc.kind !== "fixed")) {
        return "Use manual or fixed DCs for manual effects.";
      }
      if (!source && duration.kind !== "manual" && duration.anchor === "source") return "Choose a member for the source clock.";
      if (!target) continue;
      if (!source && (concentration || saves.some(save => save.anchor === "source"))) return "Choose a member for concentration or source saves.";
      linked ||= concentration;
    }
    if (source && linked) {
      if (concentrating.has(source)) return "A member can concentrate on only one starting effect.";
      concentrating.add(source);
    }
  }
}

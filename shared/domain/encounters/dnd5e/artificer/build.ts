import type { ArtificerState } from "shared/DTO/pcSheets/artificer.js";
import { pcWithRestingPools } from "../pcAcquire/replacements.js";
import type { PcBuild, PcFeature, PcFeatureChoice, PcInventoryRow, PcPlayState } from "shared/DTO/pcSheets/types.js";
import { afterFieldEnds } from "./benefits.js";
import { ALLY_NAMES, companionMax } from "./companions.js";
import { replicas } from "./gear.js";
import { knownPlans, PLAN_LEVELS, planAnswer, planFromChoices, withinLimit, type KnownPlan } from "./plans.js";
import { artificerOf, modCount, type Artificer } from "./rules.js";
import { trimGear } from "./resources.js";

/** Edit choices drops Dreadnaught before acquisition handles the new answer. Retain the Long Rest
 * counter on Armor Model, as a change through acquisition alone would. */
export function withModelRecovery(stored: PcBuild, before: PcBuild, after: PcBuild, feature: PcFeature) {
  const { from } = feature;
  if (from?.choice !== "armor-model" || feature.source.book !== "EFA") return after;
  const parent = after.features.find(entry => `feature:${entry.id}` === from.ref);
  return parent && stored.features.some(entry => entry.id === parent.id && entry.source.catalogId === parent.source.catalogId)
    ? pcWithRestingPools(before, after, from.ref) : after;
}

const slotHeld = (owner: Artificer, slot: string) => slot === "armor" ? owner.extraArmor : owner.level >= PLAN_LEVELS[Number(slot) - 1];

function withChoices(build: PcBuild, slot: string, previous: PcFeatureChoice[]) {
  const owner = artificerOf(build);
  if (!owner || !slotHeld(owner, slot)) return build;
  const feature = owner.feature(slot === "armor" ? "Improved Armorer" : "Replicate Magic Item");
  if (!feature) return build;
  const choices = feature.choices.filter(choice => !planAnswer(slot, choice));
  const at = feature.choices.findIndex(choice => planAnswer(slot, choice));
  choices.splice(at < 0 ? choices.length : at, 0, ...previous);
  return { ...build, features: build.features.map(row => row === feature ? { ...row, choices } : row) };
}

/** Undo works backwards across class levels, including exchanges made between two Level stops. */
function restorePlans(before: PcBuild | null, after: PcBuild, play: PcPlayState) {
  const old = before && artificerOf(before);
  const owner = artificerOf(after);
  if (!owner || old?.id !== owner.id || owner.level >= old.level) return after;
  const past = play.artificer?.classId === owner.id ? play.artificer.exchanged ?? [] : [];
  let build = after;
  for (const { slot, level, before } of [...past].reverse()) {
    if (level > owner.level) build = withChoices(build, slot, before);
  }
  // An older sheet may predate the exchange history. Never carry an above-level plan down as a usable one.
  for (const plan of knownPlans(build)) {
    if (plan.from > owner.level) build = withChoices(build, plan.slot, []);
  }
  return build;
}

function lostArtificerItems(before: PcBuild | null, after: PcBuild, items: readonly PcInventoryRow[]) {
  const previous = before && artificerOf(before);
  const next = artificerOf(after);
  const owner = next && previous?.id === next.id ? next : undefined;
  const lost = new Set<string>();
  const plans = new Set(knownPlans(after).filter(plan => plan.from <= (owner?.level ?? 0)).map(plan => plan.key));
  const kept = replicas(items).filter(copy => {
    if (plans.has(copy.plan)) return true;
    lost.add(copy.row.rowId);
    return false;
  });
  while (kept.length && !withinLimit(kept, owner?.limit ?? 0, owner?.extraArmor ?? false)) lost.add(kept.shift()!.row.rowId);
  for (const row of items) {
    const made = row.copy?.artificer?.kind;
    if ((made === "elixir" && !owner?.has("Experimental Elixir")) || (made === "tinker" && !owner?.has("Tinker's Magic"))) lost.add(row.rowId);
  }
  return items.filter(row => lost.has(row.rowId));
}

function keepValidState(owner: Artificer, state: ArtificerState) {
  if (state.exchanged) state.exchanged = state.exchanged.filter(entry => entry.level <= owner.level && slotHeld(owner, entry.slot));
  if (state.cleared) state.cleared = state.cleared.filter(entry => slotHeld(owner, entry.slot));
  if (!owner.has("Magic Item Tinker")) delete state.drainedSlot;
  if (!owner.has("Spell-Storing Item")) {
    delete state.stored;
    delete state.storedToday;
  }
  if (!owner.has("Arcane Firearm")) {
    delete state.firearm;
    delete state.carved;
  }
  if (!owner.has("Adventurer's Atlas")) {
    delete state.maps;
    delete state.mapped;
  }
  if (!owner.has("Steel Defender")) delete state.builtDefender;
  if (!owner.has("Arcane Jolt")) delete state.joltUsed;
  if (!owner.has("Arcane Armor")) {
    delete state.armor;
    delete state.modelChanged;
  }
  if (owner.model !== "Guardian") {
    delete state.field;
    delete state.fieldOnReset;
  }
  if (!owner.model) delete state.armorAbility;
  if (state.struck && (state.struck.model !== owner.model || (owner.model === "Infiltrator" && owner.level < 15))) delete state.struck;
  if (owner.model !== "Dreadnaught" || (state.stature === "Huge" && owner.level < 15)) delete state.stature;
  if (owner.model !== "Infiltrator" || owner.level < 15) delete state.flight;
  if (!owner.has("Experimental Elixir")) delete state.effects;
  let cannon = false;
  state.companions = state.companions?.filter(ally => {
    if (ally.kind === "cannon") {
      if (!owner.has("Eldritch Cannon") || (cannon && !owner.has("Fortified Position"))) return false;
      cannon = true;
      return true;
    }
    if (ally.kind === "companion") return owner.has("Reanimated Companion");
    if (ally.kind === "defender") return owner.has("Steel Defender");
    return true;
  }).map(ally => {
    if (ally.kind === "homunculus") return ally;
    const maxHp = companionMax(ally, owner.level);
    const modifications = ally.modifications?.filter(mod => owner.level >= 9 || mod === "Ferocity" || mod === "Arcane Conduit")
      .slice(0, modCount(owner.level));
    return { ...ally, hp: Math.min(ally.hp, maxHp), modifications };
  });
}

/** Open questions and clearing an answer are allowed. Clearing then filling does not bypass the one exchange per level. */
export function reconcileWorkshop(before: PcBuild | null, next: PcBuild, stored: PcPlayState, items: readonly PcInventoryRow[]): {
  build: PcBuild;
  play: PcPlayState;
  lost: PcInventoryRow[];
  added: ReturnType<typeof knownPlans>;
  issue?: string;
} {
  const old = before && artificerOf(before);
  const owner = artificerOf(next);
  // Preserve the implicit designation on older sheets. New Armorers designate a particular suit with Smith's Tools.
  const newArmor = owner?.has("Arcane Armor") && (!old || old.id !== owner.id || !old.has("Arcane Armor"))
    ? { classId: owner.id, armor: null } : undefined;
  const build = old ? restorePlans(before, next, stored) : next;
  const prior = old && before ? knownPlans(before) : [];
  const after = knownPlans(build);
  // Older saves can already contain two spellings of the same plan. Permit keeping or reducing that count.
  const count = (plans: KnownPlan[], key: string) => plans.filter(row => row.key === key).length;
  let issue = after.some(({ key }) => count(after, key) > Math.max(1, count(prior, key)))
    ? "Each Artificer plan must be different, including your extra armor plan." : undefined;
  if (!old) {
    const play = newArmor ? { ...stored, artificer: newArmor } : stored;
    return { build, play, lost: [], added: after, issue };
  }
  const lost = lostArtificerItems(before, build, items);
  const clearedField = afterFieldEnds(stored);
  if (!owner || old.id !== owner.id) {
    const play = { ...stored, tempHp: clearedField };
    if (newArmor) play.artificer = newArmor;
    else delete play.artificer;
    return { build, play, lost, added: after, issue };
  }
  const state: ArtificerState = stored.artificer?.classId === owner.id ? { ...stored.artificer } : { classId: owner.id };
  if (newArmor) state.armor = null;
  if (old.specialist !== owner.specialist) {
    delete state.last;
    delete state.cast;
    delete state.turnBonuses;
  }
  keepValidState(owner, state);
  trimGear(state, items.filter(row => !lost.includes(row)));
  if (!state.armor) {
    delete state.field;
    delete state.fieldOnReset;
  }
  const added = after.filter(plan => !prior.some(row => row.key === plan.key && row.armorOnly === plan.armorOnly));
  if (owner.level >= old.level) {
    for (const held of prior) {
      if (!after.some(row => row.slot === held.slot) && slotHeld(owner, held.slot)) {
        state.cleared = [...state.cleared ?? [], { slot: held.slot, before: held.choices }];
      }
    }
    // Correcting the exchanged plan keeps the original answer for level Undo. Restoring it frees the exchange.
    const exchanged = state.exchanged?.find(row => row.level === owner.level);
    const original = exchanged && planFromChoices(exchanged.slot, exchanged.before);
    if (original && after.some(row => row.slot === original.slot && row.key === original.key)) {
      state.exchanged = state.exchanged?.filter(row => row !== exchanged);
    }
    for (const plan of after) {
      const cleared = state.cleared?.find(entry => entry.slot === plan.slot);
      const was = prior.find(row => row.slot === plan.slot) ?? (cleared && planFromChoices(plan.slot, cleared.before));
      if (cleared) state.cleared = state.cleared?.filter(row => row !== cleared);
      if (!was || exchanged?.slot === plan.slot || prior.some(row => row.key === plan.key) || was.key === plan.key) continue;
      if (state.exchanged?.some(row => row.level === owner.level)) {
        issue ??= "You can replace one known plan per Artificer level. Restore the original plan or gain another Artificer level first.";
        break;
      }
      state.exchanged = [...state.exchanged ?? [], { level: owner.level, slot: plan.slot, before: was.choices }];
    }
  }
  if (old.model && owner.model && old.model !== owner.model) {
    state.modelChanged = true;
    delete state.last;
  }
  if (lost.length) state.last = `Vanished from Gear · ${lost.map(row => row.name).join(", ")}. Leave any contents in place.`;
  const used = newArmor || stored.artificer || state.exchanged || state.cleared || state.last || state.modelChanged;
  const play = used ? { ...stored, tempHp: state.field || state.fieldOnReset ? stored.tempHp : clearedField, artificer: state } : stored;
  return { build, play, lost, added: owner.level < old.level ? [] : added, issue };
}

/** Use the save's reconciliation to show the actual losses before confirming an Undo or subclass change. */
export function previewWorkshop(before: PcBuild, next: PcBuild, play: PcPlayState, items: readonly PcInventoryRow[]) {
  const { build, play: settled, lost } = reconcileWorkshop(before, next, play, items);
  const losses = lost.map(row => `${row.name} (vanishes from Gear)`);
  const old = play.artificer;
  if (old) {
    const state = settled.artificer?.classId === old.classId ? settled.artificer : undefined;
    if (old.armor && !state?.armor) losses.push("Arcane Armor designation");
    if (play.tempHp > settled.tempHp) losses.push(`Defensive Field (${play.tempHp} temporary HP)`);
    if (old.stature && !state?.stature) losses.push("Giant Stature");
    if (old.flight && !state?.flight) losses.push("Perfected Flight");
    if (old.struck && !state?.struck) losses.push(`Armor hit effects · ${old.struck.targets.join(", ")}`);
    if (old.stored && !state?.stored) losses.push(`Stored spell · ${old.stored.spell.name}`);
    if (old.firearm && !state?.firearm) losses.push("Arcane Firearm sigils");
    if (old.maps?.length && !state?.maps?.length) losses.push(`Atlas maps · ${old.maps.join(", ")}`);
    if (old.effects?.length && !state?.effects?.length) losses.push(`Elixir effects · ${old.effects.join(", ")}`);
    if (old.project && !state?.project) losses.push(`Crafting progress · ${old.project.name}`);
    const kept = [...state?.companions ?? []];
    for (const ally of old.companions ?? []) {
      const i = kept.findIndex(other => other.kind === ally.kind);
      const name = ALLY_NAMES[ally.kind];
      if (i < 0) {
        losses.push(`${name} (${ally.size ? ally.size + ", " : ""}${ally.hp} HP)`);
        continue;
      }
      const [remaining] = kept.splice(i, 1);
      if (remaining.hp < ally.hp) losses.push(`${name} · ${ally.hp} → ${remaining.hp} HP`);
      for (const mod of ally.modifications ?? []) {
        if (!remaining.modifications?.includes(mod)) losses.push(`${name} · ${mod}`);
      }
    }
  }
  return { build, lost, losses };
}

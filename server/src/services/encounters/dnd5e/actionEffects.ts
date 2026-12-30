import type { PoolConnection } from "mysql2/promise";
import type { EffectContext, EffectPreset } from "shared/DTO/effects/types.js";
import type { EffectChange } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { SpellRider } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { conditionOutcome } from "shared/domain/encounters/dnd5e/useAction/conditionOutcome.js";
import { saveOf } from "shared/domain/encounters/dnd5e/useAction/definitions.js";
import type { UsePreview } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { sameJson } from "shared/domain/sameJson.js";
import { fetchEffects, lockCatalogEffect, type EffectViewer } from "src/api/compendium/effects/effectModel.js";
import { buildPack as spells } from "src/imports/5etools/encounterEffects/spells.js";
import { buildPack as monsters } from "src/imports/5etools/encounterEffects/monsters.js";

type Apply = Extract<EffectChange, { type: "apply" }>;
export type ActionEffect = {
  change: Apply | Extract<EffectChange, { type: "endConcentration" | "remove" }>;
  context?: EffectContext;
  /** The cast ends the earlier concentration although what it leaves takes none, as after a successful save. */
  endsHold?: true;
};

const riders = new Map<string, SpellRider>([
  ["core/spells/blade-ward", "bladeWard"],
  ["core/spells/blindness-deafness", "blindnessDeafness"],
  ["core/spells/color-spray", "colorSpray"],
  ["core/spells/ray-of-sickness", "rayOfSickness"],
  ["core/spells/chill-touch", "chillTouch"],
  ["core/spells/vicious-mockery", "viciousMockery"],
  ["core/spells/guiding-bolt", "guidingBolt"],
  ["core/spells/shocking-grasp", "shockingGrasp"],
  ["core/spells/arms-of-hadar", "armsOfHadar"],
  ["core/spells/hex", "hex"],
  ["core/spells/death-ward", "deathWard"],
]);

// Use the same reviewed records as the Effect Library installer. A spell or creature can
// be imported on its own, before the group has installed any effect packs.
const reviewed = new Map<string, EffectPreset>();
function corePreset(key: string) {
  if (!reviewed.has(key)) {
    const pack = key.startsWith("core/spells/") ? spells([]) : monsters([]);
    const entry = pack.effects.find(row => `core/${pack.family}/${row.key}` === key);
    if (!entry) throw new Error("No reviewed effect for this action.");
    reviewed.set(key, entry.preset);
  }
  return reviewed.get(key)!;
}

// Display edits can follow the action. The snapshot never carries catalog links,
// source descriptions or private reference text out to the board.
function rules({ conditions, concentration, duration, endsWhen, saves, reminders, damageTiming, variants }: EffectPreset) {
  return { conditions, concentration, duration, endsWhen, saves, reminders, damageTiming, variants };
}

async function actionPreset(db: PoolConnection, viewer: EffectViewer, key: string): Promise<Pick<Apply, "preset" | "origin">> {
  const core = corePreset(key);
  const id = await lockCatalogEffect(db, key);
  const [row] = id === undefined ? [] : await fetchEffects(db, viewer, id);
  if (id !== undefined && (!row?.official || !sameJson(rules(row.preset), rules(core)))) {
    throw new Error("The reviewed effect changed or is unavailable. Use the sheet and Effect to resolve this action.");
  }
  const { name, category, glyph, tint } = row?.preset ?? core;
  return {
    preset: { name, category, glyph, tint, ...rules(core) },
    ...(row && { origin: { id: row.id, revision: row.revision } }),
  };
}

/** Resolve the initial gate once. A repeat save belongs to the frozen application, never to the hit. */
export async function prepareActionEffect(db: PoolConnection, viewer: EffectViewer, preview: UsePreview,
  byRecipient?: ReadonlyMap<number, PcSheet["calculated"]["defenses"]["conditionImmune"]>): Promise<ActionEffect | undefined> {
  const { lasting, intent, use: { resolution } } = preview;
  if (resolution.kind === "restore") {
    const effect = preview.outcomes[0]?.effect;
    if (preview.outcomes.length !== 1 || effect?.kind !== "restore") throw new Error("Review the condition to end.");
    const { applicationId, recipientId, revision } = effect.cause;
    return { change: { type: "remove", applicationId, recipientId, revision } };
  }
  const source = intent.actor.instanceId;
  const targets: Apply["targets"] = [];
  if (lasting) for (const { instanceId } of lasting.recipients) {
    const immunities = byRecipient?.get(instanceId);
    if (lasting.conditions.length && !immunities) throw new Error("Check the target's condition immunities.");
    const { suppress, active, ruling } = conditionOutcome(lasting.conditions, immunities ?? []);
    if (ruling) throw new Error("A conditional immunity needs a ruling. Use the manual tools for this action.");
    if (lasting.conditions.length && !active.length && !lasting.keepsImmune) continue;
    targets.push({ instanceId, ...(suppress.length && { overrides: { suppress } }) });
  }
  if (!lasting || !targets.length) {
    // Starting a concentration spell breaks the earlier hold even if every target saves.
    if (intent.replaces) return { change: { type: "endConcentration", instanceId: source } };
    return;
  }
  const preset = await actionPreset(db, viewer, lasting.preset);
  const name = riders.get(lasting.preset);
  const save = saveOf(resolution);
  return {
    change: { type: "apply", source, targets, ...preset,
      ...(intent.impairment && { variantKey: intent.impairment }),
      ...(lasting.variantKey && { variantKey: lasting.variantKey }),
      ...(lasting.reminder && { overrides: { reminders: [{ context: "active" as const, text: lasting.reminder }] } }),
      ...(name && { cast: { name, printing: "revised" } }),
      ...(intent.replaces && lasting.concentration && { concentration: "replace", replaces: intent.replaces }) },
    ...(intent.replaces && !lasting.concentration && { endsHold: true as const }),
    ...(save && { context: { sourceDC: save.dc } }),
  };
}

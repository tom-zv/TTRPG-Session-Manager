import type { PoolConnection } from "mysql2/promise";
import type { EffectRef } from "shared/DTO/effects/library.js";
import type { EffectContext, EffectOverrides, EffectSource } from "shared/DTO/effects/types.js";
import { effectContext, spellContext } from "shared/domain/dnd5e/effects/suggestions.js";
import type { ApplicationIntent } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import type { EffectChange } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { answeredEffect } from "shared/domain/encounters/dnd5e/useAction/amounts.js";
import { getEncounterDetailsById } from "src/api/encounters/encounterModel.js";
import { ValidationError } from "src/api/HttpErrors.js";
import type { UserDB } from "src/api/users/types.js";
import type { SqlExecutor } from "src/db.js";
import { fetchSpellById } from "../spells/spellModel.js";
import { spellDbToDomain } from "../spells/spellTransformer.js";
import { effectAccess } from "./effectAccess.js";
import { fetchEffects, hasCampaignAccess, lockEffect, type EffectRow, type EffectViewer } from "./effectModel.js";
import type { EffectAccess } from "./effectService.js";
import { linksSpell, matchSources, readSuggestionActor } from "./effectSuggestions.js";
import { projectPreset } from "./effectTransformer.js";
import { spellApplication, type Application } from "./spellApplication.js";

// The engine exposes only execute. The scoped catalog and sheet readers also need
// query on that same connection. Never fall back to a pool during expansion.
function isConnection(db: SqlExecutor): db is PoolConnection {
  return "query" in db && "release" in db && "commit" in db;
}

const unavailable = () => new ValidationError("Effect unavailable. Review the preset and source and try again.");

/** How a request or a stored composition wants an effect. `castLevel` is for a spell, its own when omitted. `variantKey` null: the effect itself. */
export interface EffectWanted { effect: EffectRef; castLevel?: number; variantKey?: string | null }

export interface ResolvedEffect {
  /** With the present revision, which can differ from the one asked for. */
  origin: EffectRef;
  /** What it puts on the board. Absent when the spell has no such effect, variant or slot level. */
  applied?: Application;
  /** The same of a spell as a creature leaves it, without what follows its end. */
  byCreature?: Application;
  /** Only for a library effect. */
  row?: EffectRow;
}

/** The one reading of a reference, as this viewer may read it. Null when they cannot. */
export async function resolveEffect(
  db: PoolConnection, viewer: EffectViewer, { effect: { kind, id }, castLevel, variantKey: wanted }: EffectWanted, lock = true,
): Promise<ResolvedEffect | null> {
  const variantKey = wanted ?? undefined;
  if (kind === "spell") {
    const found = await fetchSpellById(db, id, viewer);
    if (!found) return null;
    const spell = spellDbToDomain(found.spell, found.tags, viewer);
    const origin = { kind, id, revision: spell.revision }, wants = { castLevel, variant: variantKey };
    return castLevel !== undefined && castLevel < spell.level ? { origin }
      : { origin, applied: spellApplication(spell, wants), byCreature: spellApplication(spell, { ...wants, byCreature: true }) };
  }
  if (castLevel !== undefined) return null;
  if (lock) await lockEffect(db, id);
  const [row] = await fetchEffects(db, viewer, id);
  if (!row) return null;
  const origin = { kind, id, revision: row.revision };
  return { origin, applied: { preset: row.preset, origin, variantKey }, row };
}

/** The text and rules of a library effect that the table can keep, and the casting that its links give the source. */
async function projectRow(db: PoolConnection, viewer: EffectAccess, row: EffectRow, actor?: Awaited<ReturnType<typeof readSuggestionActor>>) {
  const visible: EffectSource[] = [];
  const audience = { ...viewer, isGm: false };
  let publicText = !!row.shared;
  for (const source of row.preset.sources ?? []) {
    if (!await viewer.canReadSource?.(db, viewer, source)) continue;
    visible.push(source);
    if (viewer.isGm && !await viewer.canReadSource?.(db, audience, source)) publicText = false;
  }

  let context: EffectContext | undefined;
  if (actor) {
    const grants = matchSources(actor, visible);
    // A stale suggestion must not silently become a manual application.
    if (!grants.length && row.preset.sources?.some(source => !linksSpell(source))) throw unavailable();
    context = effectContext(actor, grants);
  }

  // A private preview can include GM-only links. Replay carries no catalog
  // candidates, and protected text only when the table can read it too.
  const preset = structuredClone(projectPreset(row.preset, visible));
  delete preset.sources;
  if (!publicText) {
    delete preset.description;
    delete preset.reference;
    for (const variant of preset.variants ?? []) delete variant.rules.reference;
  }
  return { preset, context };
}

/**
 * An effect as this source leaves it, or a refusal. `acting` is the template of the source, null when nobody is.
 * Asked when a composition is saved and whenever an effect is applied, so that what was saved can also be used.
 */
export async function effectFrom(
  db: PoolConnection, viewer: EffectAccess, { row, applied: byAnybody, byCreature }: ResolvedEffect, acting: number | null,
  { targets, overrides }: { targets: readonly { overrides?: EffectOverrides }[]; overrides?: EffectOverrides },
) {
  const actor = acting === null ? undefined : await readSuggestionActor(db, viewer, acting);
  const applied = actor?.isCreature && byCreature || byAnybody;
  if (actor === null || !applied) throw unavailable();
  const { preset, context } = row ? await projectRow(db, viewer, row, actor)
    : { preset: applied.preset, context: actor && spellContext(actor, applied.origin!.id) };
  // Anybody can hand out a spell's effect, also from someone who has no such spell. Then whoever applies it enters the DC.
  if (!row && actor && context?.sourceDC === undefined && targets.some(target =>
    (target.overrides?.saves ?? overrides?.saves ?? preset.saves)?.some(({ dc }) => dc.kind === "sourceDC" && dc.fallback === undefined))) {
    throw new ValidationError("The source has no save DC for this effect. Enter a fixed DC.");
  }
  return { applied: { ...applied, preset }, context, actor };
}

/** The caller has locked the campaign, templates and sheets and checked control of the acting instance. */
export async function resolvePreset(
  db: SqlExecutor, encounterId: number, user: UserDB,
  intent: Omit<Extract<ApplicationIntent, { type: "preset" }>, "variantKey"> & Pick<EffectWanted, "variantKey">, templateId?: number,
): Promise<{ change: Extract<EffectChange, { type: "apply" }>; context?: EffectContext }> {
  if (!isConnection(db)) throw unavailable();
  const encounter = await getEncounterDetailsById(encounterId, db);
  if (encounter?.system !== "dnd5e") throw unavailable();
  const campaignId = encounter.campaign_id;
  const viewer = effectAccess(user, campaignId);
  if (!await hasCampaignAccess(db, viewer, true)) throw unavailable();
  const found = await resolveEffect(db, viewer, intent);
  if (!found || found.origin.revision !== intent.effect.revision) throw unavailable();

  const { source, targets, overrides, concentration } = intent;
  const acts = typeof source === "number";
  if (acts && templateId === undefined) throw unavailable();
  const { applied: { cast, ...applied }, context, actor } = await effectFrom(db, viewer, found, acts ? templateId! : null, intent);
  // What the engine enforces for a spell comes with a player's hand only from a character that has the spell.
  const rides = cast && (user.is_gm || actor?.spells.has(intent.effect.id));
  return { change: { type: "apply", ...applied, preset: answeredEffect(applied.preset, intent.typed ?? {}), ...(rides && { cast }), source, targets, overrides, concentration }, context };
}

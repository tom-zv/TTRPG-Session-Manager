import type { PoolConnection } from "mysql2/promise";
import type { PcMonkPlay } from "shared/DTO/pcSheets/monk.js";
import type { PcPlayState, PcPoolView } from "shared/DTO/pcSheets/types.js";
import { spellRiders } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { EffectsState } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import { preventsZero, type DeathPrevention, type DamagePreview } from "shared/domain/encounters/dnd5e/combat/damagePreview.js";
import { pcMonk } from "shared/domain/encounters/dnd5e/pcMonk/grants.js";
import { linkedFocus, monkKit } from "shared/domain/encounters/dnd5e/pcMonk/kit.js";
import { paladinOf } from "shared/domain/encounters/dnd5e/pcPaladin/traits.js";
import { paladinPool } from "shared/domain/encounters/dnd5e/pcPaladin/state.js";
import { pcPoolStored } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { sameJson } from "shared/domain/sameJson.js";
import { ConflictError } from "src/api/HttpErrors.js";
import type { PoolFact } from "src/api/pcSheets/pcReactionUse.js";
import type { PcSheetViewer } from "src/api/pcSheets/pcSheetAccess.js";
import { readPcBuilds, type PcSheetRow } from "src/api/pcSheets/pcSheetModel.js";
import { readScopedSheet } from "src/api/pcSheets/pcSheetService.js";
import type { PreparedDamage } from "./damageRequest.js";

export type SurvivalPayment = {
  entityId: number;
  offer: DeathPrevention;
  pool: PcPoolView;
} & ({ kind: "mastery"; state: PcMonkPlay } | { kind: "sentinel"; owner: PcMonkPlay["classId"] });

const changed = () => new ConflictError("The hit changed. Review it and try again.");

/** SCAG p131, XPHB p118. Only the GM or the controller of this exact live copy can decide.
 * Reaching both level 11 Monk and level 15 Paladin is impossible on a level 20 sheet.
 * Read the full sheet only for candidates, just as for payment of a named reaction. */
export async function readMasteries(
  db: PoolConnection, viewer: PcSheetViewer, encounterId: number, recipients: readonly DamagePreview["recipients"][number][],
  effects?: EffectsState,
) {
  const offers = new Map<number, SurvivalPayment>();
  const known = recipients.filter(entry => entry.facts.status === "known");
  const builds = await readPcBuilds(db, [...new Set(known.map(entry => entry.recipient.templateId))]);
  for (const [entityId, build] of builds) {
    if (!pcMonk(build)?.has("masteryDeath") && !paladinOf(build)?.traits.sentinel) continue;
    const sheet = await readScopedSheet(db, entityId, viewer);
    const authority = sheet?.context.authority;
    if (!sheet?.context.capabilities.liveActions || authority?.kind !== "live" || authority.encounterId !== encounterId ||
      !known.some(entry => entry.recipient.instanceId === authority.instanceId && entry.recipient.templateId === entityId)) continue;
    const { currentHp, tempHp, maxHp } = sheet.vitals;
    if (currentHp <= 0) continue;
    const offer = { ...sheet.revisions, threshold: currentHp + tempHp };
    const paladin = paladinOf(sheet.build);
    if (paladin?.traits.sentinel) {
      const pool = paladinPool(sheet, paladin, "sentinel");
      if (!pool || (!pool.unlimited && pool.current < 1)) continue;
      // The drop to 1 still works. Only the subsequent healing can be blocked.
      const regain = spellRiders(effects, authority.instanceId, "chillTouch").length ? 0 : Math.min(3 * paladin.entry.level, maxHp - 1);
      offers.set(authority.instanceId, {
        kind: "sentinel", entityId, pool, offer: { ...offer, sentinel: { maxHp, regain } }, owner: paladin.entry.id,
      });
      continue;
    }
    const kit = monkKit(sheet);
    const feature = kit?.features.get("masteryDeath");
    if (!kit || !feature) continue;
    const focus = linkedFocus(kit, "masteryDeath");
    if (!focus || (!focus.unlimited && focus.current < 1)) continue;
    offers.set(authority.instanceId, {
      kind: "mastery", entityId, offer, pool: focus,
      state: { ...kit.state, last: { grant: "masteryDeath", featureId: feature.id, name: "Mastery of Death", result: "Stayed at 1 HP." } },
    });
  }
  return offers;
}

/** Recheck after shares, rulings and defenses. No part of a refused hit reaches the board. */
export async function prepareMasteries(db: PoolConnection, viewer: PcSheetViewer, prepared: PreparedDamage, effects: EffectsState | undefined) {
  const { encounterId, recipients } = prepared.history;
  const choices = recipients.flatMap(entry => "mastery" in entry && entry.mastery ? [{ ...entry, mastery: entry.mastery }] : []);
  if (!choices.length) return;
  const fresh = await readMasteries(db, viewer, encounterId, choices, effects);
  for (const { recipient: { instanceId }, mastery } of choices) {
    const hit = prepared.hits.find(row => row.targetId === instanceId);
    const eligible = fresh.get(instanceId);
    if (!eligible || !sameJson(mastery, eligible.offer) || !hit || !preventsZero(eligible.offer, hit.amount)) throw changed();
  }
  prepared.masteries = fresh;
}

/** Leave stamping to storePcPlay with the rest of this operation. Never write the board's vitals to the sheet. */
export function payMastery(row: PcSheetRow, play: PcPlayState, payment: SurvivalPayment, revision: number) {
  const { pool, offer } = payment;
  if (row.buildRevision !== offer.build || row.playRevision !== offer.play) throw changed();
  const spent = pcPoolStored(play.spent, pool);
  if (spent !== pool.spent) throw changed();
  const at = row.spentAt[pool.id] ?? (pool.legacyId && row.spentAt[pool.legacyId]) ?? null;
  const pools: PoolFact[] = pool.unlimited ? [] : [{
    poolId: pool.id, label: pool.label, before: { spent, at }, after: { spent: spent + 1, at: revision },
  }];
  const next = { ...play, spent: pool.unlimited ? play.spent : { ...play.spent, [pool.id]: spent + 1 } };
  if (payment.kind === "mastery") next.monk = payment.state;
  else {
    const { owner } = payment;
    const regain = offer.sentinel!.regain;
    next.paladin = { ...play.paladin, owner, last: {
      title: "Undying Sentinel", rule: "sentinel", lines: [`Dropped to 1 HP and regained ${regain} HP on the board.`],
    } };
  }
  return { pools, next };
}

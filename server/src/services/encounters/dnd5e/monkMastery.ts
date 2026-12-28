import type { PoolConnection } from "mysql2/promise";
import type { PcMasteryOfDeath, PcMonkPlay } from "shared/DTO/pcSheets/monk.js";
import type { PcPlayState, PcPoolView } from "shared/DTO/pcSheets/types.js";
import type { DamagePreview } from "shared/domain/encounters/dnd5e/combat/damagePreview.js";
import { pcMonk } from "shared/domain/encounters/dnd5e/pcMonk/grants.js";
import { linkedFocus, monkKit } from "shared/domain/encounters/dnd5e/pcMonk/kit.js";
import { pcPoolStored } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { sameJson } from "shared/domain/sameJson.js";
import { ConflictError } from "src/api/HttpErrors.js";
import type { PoolFact } from "src/api/pcSheets/pcReactionUse.js";
import type { PcSheetViewer } from "src/api/pcSheets/pcSheetAccess.js";
import { readPcBuilds, type PcSheetRow } from "src/api/pcSheets/pcSheetModel.js";
import { readScopedSheet } from "src/api/pcSheets/pcSheetService.js";
import type { PreparedDamage } from "./damageRequest.js";

export interface MonkMastery {
  entityId: number;
  offer: PcMasteryOfDeath;
  focus: PcPoolView;
  state: PcMonkPlay;
}

const changed = () => new ConflictError("The hit changed. Review it and try again.");

/** SCAG p131. Only a GM or the controller of this exact live copy can decide about its Focus.
 * Read the full sheet only for candidates, just as for payment of a named reaction. */
export async function readMasteries(
  db: PoolConnection, viewer: PcSheetViewer, encounterId: number, recipients: DamagePreview["recipients"],
) {
  const offers = new Map<number, MonkMastery>();
  const known = recipients.filter(entry => entry.facts.status === "known");
  const builds = await readPcBuilds(db, [...new Set(known.map(entry => entry.recipient.templateId))]);
  for (const [entityId, build] of builds) {
    if (!pcMonk(build)?.has("masteryDeath")) continue;
    const sheet = await readScopedSheet(db, entityId, viewer);
    const authority = sheet?.context.authority;
    if (!sheet?.context.capabilities.liveActions || authority?.kind !== "live" || authority.encounterId !== encounterId ||
      !known.some(entry => entry.recipient.instanceId === authority.instanceId && entry.recipient.templateId === entityId)) continue;
    const { currentHp, tempHp } = sheet.vitals;
    const kit = monkKit(sheet);
    const feature = kit?.features.get("masteryDeath");
    if (!kit || !feature || currentHp <= 0) continue;
    const focus = linkedFocus(kit, "masteryDeath");
    if (!focus || (!focus.unlimited && focus.current < 1)) continue;
    const offer = { ...sheet.revisions, threshold: currentHp + tempHp };
    offers.set(authority.instanceId, {
      entityId, offer, focus,
      state: { ...kit.state, last: { grant: "masteryDeath", featureId: feature.id, name: "Mastery of Death", result: "Stayed at 1 HP." } },
    });
  }
  return offers;
}

/** Recheck after shares, rulings and defenses. No part of a refused hit reaches the board. */
export async function prepareMasteries(db: PoolConnection, viewer: PcSheetViewer, prepared: PreparedDamage) {
  const { encounterId, recipients } = prepared.history;
  const choices = recipients.flatMap(entry => "mastery" in entry && entry.mastery ? [{ ...entry, mastery: entry.mastery }] : []);
  if (!choices.length) return;
  const fresh = await readMasteries(db, viewer, encounterId, choices);
  for (const { recipient: { instanceId }, mastery } of choices) {
    const hit = prepared.hits.find(row => row.targetId === instanceId);
    const eligible = fresh.get(instanceId);
    if (!eligible || !sameJson(mastery, eligible.offer) || !hit || hit.amount < eligible.offer.threshold) throw changed();
  }
  prepared.masteries = fresh;
}

/** Leave stamping to storePcPlay with the rest of this operation. Never write the board's vitals to the sheet. */
export function payMastery(row: PcSheetRow, play: PcPlayState, { focus, offer, state }: MonkMastery, revision: number) {
  if (row.buildRevision !== offer.build || row.playRevision !== offer.play) throw changed();
  const spent = pcPoolStored(play.spent, focus);
  if (spent !== focus.spent) throw changed();
  const at = row.spentAt[focus.id] ?? (focus.legacyId && row.spentAt[focus.legacyId]) ?? null;
  const pools: PoolFact[] = focus.unlimited ? [] : [{
    poolId: focus.id, label: focus.label, before: { spent, at }, after: { spent: spent + 1, at: revision },
  }];
  return { pools, next: { ...play, monk: state, spent: focus.unlimited ? play.spent : { ...play.spent, [focus.id]: spent + 1 } } };
}

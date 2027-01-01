import type { PcBuild, PcClass, PcSheet, PcSpell, PcSpellView } from "shared/DTO/pcSheets/types.js";
import { PC_AWARD_MARK } from "./pcAcquire/marks.js";
import { same } from "./pcAcquire/origins.js";
import type { BeastPrintings } from "./pcBeastAwards.js";
import { linkedBeastPools } from "./pcBeastSpell.js";
import { drakeGrant } from "./pcDrakewarden.js";
import { primalBeastGrants } from "./pcRangerBeast.js";
import { PC_SPELL_MARK, pcSpellMarks, type PcGrantSpell } from "./pcSpellGrants.js";

// A rename repairs the local spelling and the catalog suggestion, but an earlier award keeps
// its original line key. Only the acquired class's own fixed level-one grant can pay.
function fixedCopies(build: PcBuild, entry: PcClass) {
  const ids = new Set(pcSpellMarks(entry.origin).filter(mark => mark.mark.startsWith(PC_SPELL_MARK)
    && mark.classLevel && mark.level === 1 && !mark.branch && !mark.choice).map(mark => mark.id));
  if (!ids.size) return [];
  return build.spellSources.flatMap(source => source.classId !== entry.id || source.featureId ? [] :
    source.spells.filter(spell => ids.has(spell.id)).map(spell => ({ sourceId: source.id, spell })));
}

type RangerPrintings = BeastPrintings & { classes: ReadonlySet<number>; tireless?: number; mark?: number };

/** A withdrawn grant can leave another copy of the same private link. A substitute printing
 * must also stay private even though it never has payment rights. */
export function favoredEnemyPrintings(build: PcBuild, printed: RangerPrintings) {
  const ids = new Set(build.classes.flatMap(entry => entry.origin.catalogId && printed.classes.has(entry.origin.catalogId)
    ? fixedCopies(build, entry).flatMap(({ spell }) => spell.spellId ?? []) : []));
  if (printed.mark && build.spellSources.some(source => source.spells.some(spell => spell.spellId === printed.mark))) ids.add(printed.mark);
  return ids;
}

export function hasFixedClassSpell(build: PcBuild) {
  return build.classes.some(entry => entry.origin.catalogId && fixedCopies(build, entry).length > 0);
}

/** Rename repair updates these two references together. This matches the catalog's current
 * suggestion for acquisition and Update only. It never authorizes a payment. */
export function sameFavoredEnemyOffer(offer: PcGrantSpell, spell: PcSpell) {
  return !!offer.spellGrant && offer.level === 1 && !offer.choice && !offer.branch && offer.mode === "prepared"
    && same(offer.name, spell.name) && same(offer.source ?? "", spell.source ?? "");
}

export function hasFavoredEnemyOffer(build: PcBuild, entry: PcClass, offer: PcGrantSpell) {
  return offer.level === 1 && build.pools.some(pool => pool.resourceKey === "favored-enemy"
    && pool.source.catalogId === entry.origin.catalogId && pool.scaling?.classId === entry.id)
    && fixedCopies(build, entry).some(({ spell }) => spell.spellId !== undefined && sameFavoredEnemyOffer(offer, spell));
}

/** Resolve before redaction. Earlier saves have the class grant and local IDs, even without a printing mark. */
export function pcRangerGrants(build: PcBuild, printed: RangerPrintings, body?: PcSheet["play"]["drake"]): PcSheet["ranger"] {
  // Even an orphaned printed column must not pay for an unrelated manual copy.
  const reserved = build.pools.filter(pool => pool.resourceKey === "favored-enemy"
    && pool.source.catalogId && printed.classes.has(pool.source.catalogId)).map(pool => pool.id);
  const grants: NonNullable<PcSheet["ranger"]> = { reserved, marks: [], tireless: [], shortRest: false };
  for (const entry of build.classes) {
    const parent = entry.origin.catalogId;
    if (!parent || !printed.classes.has(parent)) continue;
    const counters = (key: string, origin: number) => build.pools.filter(pool => pool.resourceKey === key
      && pool.scaling?.classId === entry.id && pool.source.catalogId === origin);
    if (entry.level >= 10 && printed.tireless) {
      const feature = build.features.find(row => row.classId === entry.id && row.source.catalogId === printed.tireless
        && row.source.applied?.includes(PC_AWARD_MARK + "class:" + entry.id));
      if (feature) {
        grants.shortRest = true;
        const pools = counters("tireless", printed.tireless);
        const scaling = pools[0]?.scaling;
        if (pools.length === 1 && scaling?.kind === "formula" && scaling.ability === "wis"
          && feature.poolIds?.includes(pools[0].id)) grants.tireless.push(pools[0].id);
      }
    }
    if (!printed.mark) continue;
    const matches = fixedCopies(build, entry).filter(({ spell }) => spell.spellId === printed.mark && spell.level === 1
      && spell.availability === "alwaysPrepared" && !spell.binding && !spell.atWill
      && spell.castLevel === undefined && spell.withSlot !== false);
    if (matches.length !== 1) continue;
    const [{ sourceId, spell }] = matches;
    const pools = counters("favored-enemy", parent);
    const scaling = pools[0]?.scaling;
    const eligible = pools.length === 1 && scaling?.kind === "table" && scaling.by === "classLevel" && !scaling.sharers?.length
      && !scaling.acrossClasses && scaling.unlimitedFrom === undefined && (!spell.freeUsePoolId || spell.freeUsePoolId === pools[0].id);
    // Update also needs the identity of a held copy that has its own manual payer.
    grants.marks.push({ sourceId, spellId: spell.id, ...(eligible && { poolId: pools[0].id }) });
  }
  const beasts = primalBeastGrants(build, printed);
  const beastSpellPools = linkedBeastPools(build, printed.petSpecialization);
  const drake = drakeGrant(build, printed, body);
  if (drake) grants.drake = drake;
  if (drake || beasts.length || beastSpellPools.length) return { ...grants, ...(beasts.length && { beasts }), ...(beastSpellPools.length && { beastSpellPools }) };
  return grants.shortRest || grants.reserved.length || grants.marks.length ? grants : undefined;
}

/** Use the normal free-use UI and payment path. Never let a manual link spend a class's scaled column. */
export function pcRangerPayments(grants: PcSheet["ranger"], spells: PcSpellView[]) {
  if (!grants?.reserved.length) return;
  for (const spell of spells) {
    if (spell.freeUsePoolId && grants.reserved.includes(spell.freeUsePoolId)) delete spell.freeUsePoolId;
    const grant = grants.marks.find(row => row.spellId === spell.id && row.sourceId === spell.sourceId);
    if (grant?.poolId) spell.freeUsePoolId = grant.poolId;
  }
}

export const tirelessHp = (sheet: PcSheet, roll: number) => Math.max(1, roll + sheet.calculated.abilities.wis.modifier);

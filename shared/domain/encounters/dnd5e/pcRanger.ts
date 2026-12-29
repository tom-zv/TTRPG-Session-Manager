import type { PcBuild, PcSheet, PcSpellView } from "shared/DTO/pcSheets/types.js";
import { PC_AWARD_MARK } from "./pcAcquire/marks.js";
import { spellLine } from "./pcAcquire/casting.js";
import { PC_SPELL_MARK, pcSpellKey, pcSpellMarks } from "./pcSpellGrants.js";

// The first fixed grant on each of the three printed classes. Its key includes the original
// spell and book, so a different spell at the same level never inherits this payment.
export function favoredEnemyLine(parent: number) {
  const groupId = "spells-1";
  const name = "hunter's mark";
  const source = "xphb";
  const key = pcSpellKey(groupId, name, source);
  return spellLine(`${parent}:spell:grant.${key}`, { name, source, mode: "prepared", spellGrant: { groupId } });
}

export function favoredEnemyPrintings(build: PcBuild) {
  const copies = new Set(build.classes.flatMap(({ origin }) => {
    if (!origin.catalogId || !origin.applied?.some(mark => mark.startsWith(PC_SPELL_MARK))) return [];
    const line = favoredEnemyLine(origin.catalogId);
    return pcSpellMarks(origin).filter(mark => mark.line === line).map(mark => mark.id);
  }));
  if (!copies.size) return new Set<number>();
  return new Set(build.spellSources.flatMap(source => source.spells.flatMap(spell =>
    spell.spellId && copies.has(spell.id) ? [spell.spellId] : [])));
}

/** Resolve before redaction. Earlier saves have the class grant and local IDs, even without a printing mark. */
export function pcRangerGrants(build: PcBuild, printed: {
  classes: ReadonlySet<number>; tireless?: number; mark?: number;
}): PcSheet["ranger"] {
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
    const pools = counters("favored-enemy", parent);
    const scaling = pools[0]?.scaling;
    if (!printed.mark || pools.length !== 1 || scaling?.kind !== "table" || scaling.by !== "classLevel" || scaling.sharers?.length
      || scaling.acrossClasses || scaling.unlimitedFrom !== undefined) continue;
    const line = favoredEnemyLine(parent);
    const awards = pcSpellMarks(entry.origin).filter(mark => mark.line === line && mark.classLevel && mark.level === 1 && !mark.choice && !mark.branch);
    // An acquired spell may have joined an existing list. Its class and the award's local ID
    // identify the copy even when the list still has a player-written title.
    const matches = build.spellSources.flatMap(source => source.classId !== entry.id || source.featureId ? [] :
      source.spells.filter(spell => spell.spellId === printed.mark && spell.level === 1 && spell.availability === "alwaysPrepared"
        && spell.name.toLowerCase() === "hunter's mark" && spell.source === "XPHB" && !spell.binding && !spell.atWill
        && spell.castLevel === undefined && spell.withSlot !== false && (!spell.freeUsePoolId || spell.freeUsePoolId === pools[0].id)
        && awards.some(mark => mark.id === spell.id))
        .map(spell => ({ sourceId: source.id, spellId: spell.id, poolId: pools[0].id })));
    if (matches.length === 1) grants.marks.push(matches[0]);
  }
  return grants.shortRest || grants.reserved.length ? grants : undefined;
}

/** Use the normal free-use UI and payment path. Never let a manual link spend a class's scaled column. */
export function pcRangerPayments(grants: PcSheet["ranger"], spells: PcSpellView[]) {
  if (!grants?.reserved.length) return;
  for (const spell of spells) {
    if (spell.freeUsePoolId && grants.reserved.includes(spell.freeUsePoolId)) delete spell.freeUsePoolId;
    const grant = grants.marks.find(row => row.spellId === spell.id && row.sourceId === spell.sourceId);
    if (grant) spell.freeUsePoolId = grant.poolId;
  }
}

export const tirelessHp = (sheet: PcSheet, roll: number) => Math.max(0, roll + sheet.calculated.abilities.wis.modifier);

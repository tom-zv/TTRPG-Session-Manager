import type { PcBuild, PcClassId, PcPlayState, PcSpell, PcSpellId, PcSpellView } from "shared/DTO/pcSheets/types.js";
import { sameJson } from "../../sameJson.js";
import { classCasting } from "./pcClassRules.js";

/** A class's own always-prepared spell can stand in for an ordinary slot cast. A ritual-only
 * or slotless grant, a feat on its own source and the same spell on a second class cannot. */
export function pcPreparationGrant(spell: PcSpell): boolean {
  if (spell.availability !== "alwaysPrepared" || spell.withSlot === false) return false;
  return !spell.binding || ((spell.binding.kind === "atWill" || spell.binding.kind === "limited") && spell.binding.withSlot);
}

const title = (spell: PcSpell) => spell.name.trim().toLowerCase();

/** Only compare rows on one class source. Pending fixed grants have a name until the save
 * resolves them. Across printings, use the title only for official spells. A `preview`'s linked
 * grant has no facts yet: `official` names the compendium spells that will get them at the save. */
export function pcCoveredPreparations(rows: readonly PcSpell[], preview = false, official?: ReadonlySet<number>): Set<PcSpellId> {
  const grants = rows.filter(pcPreparationGrant);
  const ids = new Set(grants.flatMap(spell => spell.spellId ?? []));
  const titles = new Set(grants.filter(spell => spell.magic || (preview && (spell.spellId === undefined || official?.has(spell.spellId)))).map(title));
  return new Set(rows.filter(spell => spell.level > 0 && !spell.binding && spell.availability === "preparable"
    && ((spell.spellId !== undefined && ids.has(spell.spellId)) || (spell.magic && titles.has(title(spell))))).map(spell => spell.id));
}

function coveredSpells(build: PcBuild) {
  const ordinary = new Map<PcSpellId, { classId: PcClassId; level: number }>();
  const covered = new Set<PcSpellId>();
  for (const source of build.spellSources) {
    if (!source.classId || source.featureId) continue;
    const entry = build.classes.find(row => row.id === source.classId);
    if (!entry || classCasting(entry).knowsSpells) continue;
    for (const spell of source.spells) {
      if (spell.availability === "preparable" && !spell.binding) ordinary.set(spell.id, { classId: entry.id, level: entry.level });
    }
    for (const id of pcCoveredPreparations(source.spells)) covered.add(id);
  }
  return { ordinary, covered };
}

export function pcPreparationViews(build: PcBuild, spells: PcSpellView[]): PcSpellView[] {
  const { covered } = coveredSpells(build);
  return !covered.size ? spells : spells.map(spell => covered.has(spell.id) ? { ...spell, prepared: false, canPrepare: false } : spell);
}

/** Retain each prior preparation by its character-local ID. On level loss restore it at the
 * original position before newest-first trim. A same-level exchange keeps today's list. */
export function pcClassPreparations(build: PcBuild, stored: PcPlayState): PcPlayState {
  const { ordinary, covered } = coveredSpells(build);
  const before = stored.releasedPreparations ?? [];
  if (!covered.size && !before.length) return stored;
  const prepared = stored.preparedSpellIds.filter(id => !covered.has(id));
  const released = before.filter(row => covered.has(row.id) && ordinary.get(row.id)?.classId === row.classId);
  for (const [index, id] of stored.preparedSpellIds.entries()) {
    const own = ordinary.get(id);
    if (own && covered.has(id) && !released.some(row => row.id === id)) released.push({ ...own, id, index });
  }
  // Undoing several levels at once must reconstruct each older list in reverse acquisition order.
  for (const row of [...before].sort((a, b) => b.level - a.level || a.index - b.index)) {
    const own = ordinary.get(row.id);
    if (own?.classId === row.classId && own.level < row.level && !covered.has(row.id) && !prepared.includes(row.id)) {
      prepared.splice(row.index, 0, row.id);
    }
  }
  if (sameJson(prepared, stored.preparedSpellIds) && sameJson(released, before)) return stored;
  const play: PcPlayState = { ...stored, preparedSpellIds: prepared };
  if (released.length) play.releasedPreparations = released;
  else delete play.releasedPreparations;
  return play;
}

/** Keep the book and each granting feature in the build. On the casting lists show the
 * prepared copy, preferring a copy that can also be cast free (Spell Breaker + Signature
 * Spells). Two grants with independent payments always keep separate controls. */
export function pcCastingRows(spells: PcSpellView[]): PcSpellView[] {
  const grants = spells.filter(spell => spell.prepared && spell.eligible && spell.level > 0
    && pcPreparationGrant(spell) && spell.rights?.withSlot !== false);
  if (!grants.length) return spells;
  return spells.filter(row => {
    if (row.binding || row.atWill || row.freeUsePoolId || row.canPrepare || !row.level) return true;
    const ordinary = row.availability === "preparable" && !row.prepared;
    if (!ordinary && !pcPreparationGrant(row)) return true;
    return !grants.some(grant => grant !== row && grant.sourceId === row.sourceId
      && (ordinary || (grant.rights?.atWill || grant.rights?.poolId || grant.atWill || grant.freeUsePoolId))
      && (row.spellId !== undefined && row.spellId === grant.spellId || row.magic && grant.magic && title(row) === title(grant))
      && row.ability === grant.ability && row.attack === grant.attack && row.dc === grant.dc && row.level === grant.level);
  });
}

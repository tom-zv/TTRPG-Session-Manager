import type { PcBuild, PcClass, PcInventoryRow, PcPlayState, PcSpell, PcSpellId, PcSpellSource, PcSpellView } from "shared/DTO/pcSheets/types.js";
import type { WizardState } from "shared/DTO/pcSheets/wizard.js";
import { classCasting } from "../pcClassRules.js";
import { pcSpellKey } from "../pcSpellGrants.js";
import { isWizard, wizardClass } from "./features.js";
import { wizardBooks } from "./volumeCatalog.js";
import { wizardSource, wizardState, withWizard } from "./state.js";

export function volumeRule(row: PcInventoryRow) {
  return row.quantity > 0 && row.copy?.attuned && row.rules?.wizardBook ? wizardBooks[row.rules.wizardBook] : undefined;
}

export const grimoires = (items: readonly PcInventoryRow[]) => items.filter(row => volumeRule(row)?.extra);
export const grimoirePlaces = (row?: PcInventoryRow) => (row && volumeRule(row)?.extra) ?? 0;

export function arcaneRecoveryUses(entry: PcClass, items: readonly PcInventoryRow[]) {
  return isWizard(entry) && items.some(row => grimoirePlaces(row) === 3) ? 2 : 1;
}

export const infinitusSaves = (build: PcBuild, items: readonly PcInventoryRow[]) =>
  build.classes.some(isWizard) && items.some(row => grimoirePlaces(row) >= 2);

const title = (spell: Pick<PcSpell, "name">) => spell.name.trim().toLowerCase();
const pageId = (source: PcSpellSource, spell: Pick<PcSpell, "name">) => ("volume-" + pcSpellKey(source.id, title(spell))) as PcSpellId;
export const volumePage = (id: string) => /^volume-[0-9a-z]{1,13}$/.test(id);

/** The Primer can exchange in Enthrall. Unlike the Atlas, Archive and Libram it gives no general list expansion. */
export const exchangeOnly = (spell: PcSpell) => volumePage(spell.id) && title(spell) === "enthrall";

/** Share one preparation by title across editions. A school-limited power still has to
 * find that school on an actual page, printed or inscribed, in this particular copy. */
export function volumePrintings(row: PcInventoryRow, spell: PcSpell, state: WizardState) {
  if (!volumeRule(row) || !spell.magic) return [];
  const pages = row.wizardPages?.filter(page => page.level > 0 && page.magic && title(page) === title(spell)) ?? [];
  if (state.volumes?.some(record => record.rowId === row.rowId && record.spells.includes(spell.id))
    && !pages.some(page => page.spellId === spell.spellId)) pages.push(spell);
  return pages;
}

export function inVolume(row: PcInventoryRow, spell: PcSpell, state: WizardState) {
  return volumePrintings(row, spell, state).length > 0;
}

/** A carried, attuned volume adds pages to the owner's calculation, never to the saved
 * Build or its level awards. Share an existing page across books and editions. */
export function wizardVolumeBuild(build: PcBuild, items: readonly PcInventoryRow[]): PcBuild {
  const pages = items.flatMap(row => volumeRule(row) ? row.wizardPages?.filter(page =>
    page.level > 0 || row.equipped && row.rules?.wizardBook === "chronicle") ?? [] : []);
  if (!pages.length || !build.classes.some(isWizard)) return build;
  const taken = new Set(build.spellSources.flatMap(source => source.spells.map(spell => spell.id)));
  const known = new Set(build.spellSources.flatMap(source => source.spells.filter(spell => spell.level === 0 && spell.magic).map(title)));
  return { ...build, spellSources: build.spellSources.map(source => {
    const entry = wizardClass(build, source.classId);
    if (!entry || wizardSource(build, entry)?.id !== source.id) return source;
    const held = new Set(source.spells.filter(row => row.magic && row.inSpellbook).map(title));
    const additions: PcSpell[] = [];
    for (const page of pages) {
      const seen = page.level === 0 ? known : held;
      const id = pageId(source, page);
      if (!page.magic || seen.has(title(page)) || taken.has(id)) continue;
      seen.add(title(page));
      taken.add(id);
      additions.push({ ...page, id, ...(page.level === 0 ? { availability: "learned" } : { availability: "preparable", inSpellbook: true }) });
    }
    return additions.length ? { ...source, spells: [...source.spells, ...additions] } : source;
  }) };
}

/** When the Wizard learns a page permanently, keep its preparation on the real local
 * record. An inaccessible prewritten page must never reappear over capacity. */
export function wizardVolumePlay(build: PcBuild, play: PcPlayState, items: readonly PcInventoryRow[]): PcPlayState {
  if (!play.preparedSpellIds.some(volumePage) && !play.wizards?.some(row => row.grimoire)) return play;
  const mapped = new Map<PcSpellId, PcSpellId>();
  const eligible = new Set<PcSpellId>();
  const held = new Set<PcSpellId>();
  for (const source of build.spellSources) {
    const entry = wizardClass(build, source.classId);
    const highest = entry && classCasting(entry).maxSpellLevel;
    for (const row of source.spells) {
      if (highest && row.level <= highest && row.availability === "preparable") eligible.add(row.id);
      held.add(row.id);
      if (entry && !source.featureId && row.magic && row.inSpellbook) mapped.set(pageId(source, row), row.id);
    }
  }
  const active = (id: PcSpellId) => !volumePage(id) || held.has(id) ? [id] : mapped.get(id) ?? [];
  const ids = [...new Set(play.preparedSpellIds.flatMap(active))];
  let next = ids.length === play.preparedSpellIds.length && ids.every((id, i) => id === play.preparedSpellIds[i]) ? play : { ...play, preparedSpellIds: ids };
  for (const state of play.wizards ?? []) {
    const grant = state.grimoire;
    if (!grant) continue;
    const count = grimoirePlaces(items.find(row => row.rowId === grant.rowId));
    const spells = [...new Set(grant.spells.flatMap(active))].filter(id => eligible.has(id) && !ids.includes(id)).slice(0, count);
    next = withWizard(next, { ...state, grimoire: spells.length ? { ...grant, spells } : undefined });
  }
  return next;
}

/** Keep these extra places outside the ordinary allowance and Q69's newest-first level trim.
 * A hidden, unequipped cantrip or an unattuned book cannot reserve a place. */
export function volumePreparations(build: PcBuild, play: PcPlayState, spells: PcSpellView[], items: readonly PcInventoryRow[]): PcSpellView[] {
  const volumes = items.filter(volumeRule);
  if (!volumes.length) return spells;
  const owners = new Map(build.classes.filter(isWizard).map(entry => [wizardSource(build, entry)?.id, wizardState(play, entry)]));
  return spells.map(spell => {
    const owner = owners.get(spell.sourceId);
    if (!owner || !spell.inSpellbook) return spell;
    const row = volumes.some(item => inVolume(item, spell, owner)) ? { ...spell, inVolume: true as const } : spell;
    if (owner.grimoire?.spells.includes(row.id) && row.canPrepare) return { ...row, prepared: true };
    if (row.canPrepare && !row.prepared && exchangeOnly(row)) return { ...row, canPrepare: false };
    return row;
  });
}

export function extraPrepared(entry: PcClass | undefined, play: PcPlayState, spells: PcSpellView[]) {
  const grant = entry && wizardState(play, entry).grimoire;
  return grant ? spells.filter(spell => spell.prepared && spell.canPrepare && grant.spells.includes(spell.id)).length : 0;
}

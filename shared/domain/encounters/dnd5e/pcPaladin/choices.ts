import type { PaladinAction, PaladinChoice } from "shared/DTO/pcSheets/paladin.js";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcSheet, PcSpell, PcSpellView } from "shared/DTO/pcSheets/types.js";
import { pcClassSpellSources } from "../pcAcquire/casting.js";
import { classCasting } from "../pcClassRules.js";
import { isPcMasteryChoice, pcMasteryIssue, pcWithMasteryMarks } from "../pcMastery.js";
import { paladinOf } from "./traits.js";
import { replaceStyleCantrip } from "./styleCantrips.js";
import { refuse, type PaladinPlan, type PaladinUse } from "./use.js";

export interface PaladinCatalog {
  spell?: PcSpell;
  options?: ReadonlyMap<number, PcCatalogOptionDetail>;
}

export function isPaladinChoice(action: PaladinAction): action is PaladinChoice {
  return action.kind === "prepare" || action.kind === "mastery" || action.kind === "blessed" || action.kind === "arcane";
}

export function paladinPreparation(sheet: PcSheet, spell: PcSpellView) {
  if (!spell.canPrepare || !spell.prepared || !spell.spellId || spell.binding) return false;
  const paladin = paladinOf(sheet.build);
  if (!paladin?.traits.casting || paladin.entry.rules?.spellcasting?.preparation !== "prepared") return false;
  const source = pcClassSpellSources(sheet.build, paladin.entry)[0];
  return source?.id === spell.sourceId;
}

function exchange(context: PaladinUse, action: Extract<PaladinChoice, { kind: "prepare" }>, catalog?: PaladinCatalog): PaladinPlan {
  const { sheet, paladin, state } = context;
  const { build, play, calculated } = sheet;
  const { entry } = paladin;
  const source = pcClassSpellSources(build, entry)[0];
  const before = calculated.spells.find(spell => spell.sourceId === source?.id && spell.id === action.outgoing);
  if (!source || !before || !paladinPreparation(sheet, before)) return refuse("Choose an ordinary prepared Paladin spell to replace.");
  const spell = catalog?.spell;
  if (!spell || spell.spellId !== action.spellId || spell.level < 1 || spell.level > classCasting(entry).maxSpellLevel) {
    return refuse("Choose an available spell on your Paladin list within your Paladin spell level.");
  }
  const copies = calculated.spells.filter(row => row.sourceId === source.id && row.spellId === spell.spellId);
  const held = copies.find(row => row.canPrepare && !row.prepared);
  if (calculated.spells.some(row => row.sourceId === source.id && row.prepared
    && (row.spellId === spell.spellId || row.name.toLowerCase() === spell.name.toLowerCase())) || (copies.length && !held)) {
    return refuse("This spell already belongs to the Paladin’s prepared list.");
  }
  let updated = build;
  if (!held) {
    updated = {
      ...build,
      spellSources: build.spellSources.map(row => row === source ? { ...row, spells: [...row.spells, spell] } : row),
    };
  }
  const preparedSpellIds = play.preparedSpellIds.map(id => id === before.id ? held?.id ?? spell.id : id);
  state.last = { rule: "casting", title: "Paladin preparation", lines: [`${before.name} → ${spell.name}`] };
  return { change: { build: updated, play: { ...play, preparedSpellIds, paladin: state } } };
}

function mastery(context: PaladinUse, weapons: string[], catalog?: PaladinCatalog): PaladinPlan {
  const { sheet, paladin, state } = context;
  const { build, play } = sheet;
  const { entry } = paladin;
  const { options } = catalog ?? {};
  const option = entry.origin.catalogId !== undefined && options?.get(entry.origin.catalogId);
  const award = option && option.choices.find(isPcMasteryChoice);
  if (!options || !award || !paladin.traits.mastery || award.count !== 2) return refuse("No Paladin mastery award is available.");
  const selections = weapons.flatMap(key => {
    const weapon = award.values.find(value => value.value === key && (value.weaponCategory === "simple" || value.weaponCategory === "martial"));
    return weapon ? [{ key, label: weapon.label }] : [];
  });
  if (selections.length !== 2 || new Set(weapons).size !== 2) return refuse("Choose two distinct Simple or Martial weapons.");
  const held = entry.origin.choices?.find(row => row.key === award.key);
  if (held?.selections.length === 2 && held.selections.every(row => weapons.includes(row.key))) return refuse("Choose at least one different weapon.");
  const choices = [...entry.origin.choices?.filter(row => row.key !== award.key) ?? [], { key: award.key, selections }];
  const origin = { ...entry.origin, choices };
  const next = { ...build, classes: build.classes.map(row => row === entry ? { ...row, origin } : row) };
  const issue = pcMasteryIssue(next, options, build);
  if (issue) return refuse(issue.message);
  state.last = { rule: "mastery", title: "Weapon Mastery", lines: [selections.map(row => row.label).join(" · ")] };
  return { change: { build: pcWithMasteryMarks(next, options), play: { ...play, paladin: state } } };
}

export function paladinChoice(context: PaladinUse, action: PaladinChoice): PaladinPlan {
  const { sheet, state, paladin, catalog } = context;
  if (sheet.context.authority.kind !== "persistent") return refuse("Change these choices outside the encounter.", "liveAuthority");
  if (action.kind === "blessed" || action.kind === "arcane") return replaceStyleCantrip(context, action);
  if (!state.rest?.[action.kind] || state.rest.level !== paladin.entry.level) return refuse("Finish a Long Rest before changing this choice.");
  state.rest = { ...state.rest, [action.kind]: false };
  return action.kind === "prepare" ? exchange(context, action, catalog) : mastery(context, action.weapons, catalog);
}

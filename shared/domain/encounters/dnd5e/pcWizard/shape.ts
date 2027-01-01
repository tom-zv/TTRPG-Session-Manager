import type { PcBuild, PcCalculatedSheet, PcInventoryRow, PcPlayState, PcSheet, PcSpell } from "shared/DTO/pcSheets/types.js";
import type { WizardState } from "shared/DTO/pcSheets/wizard.js";
import { PC_GRANT_MARK, PC_OWN_MARK, PC_SHARE_MARK, pcClaimedTraining, pcPriorRanks } from "../pcAcquire/marks.js";
import { pcTrainingOwners } from "../pcAcquire/origins.js";
import { wizardClass, wizardFeature } from "./features.js";
import { withWizard } from "./state.js";
import { needsPricedOrConsumedMaterial } from "../spellcasting.js";

type Calculate = typeof import("../pcSheet.js").calculatePcSheet;

export function activeWizardForm(build: PcBuild, play: PcPlayState) {
  const row = play.wizards?.find(state => state.form && !state.form.ended);
  const entry = row && wizardClass(build, row.classId);
  return entry && wizardFeature(build, entry, "shapeShifter") ? row?.form : undefined;
}

export function canCastTransmuted(spell: PcSpell) {
  return spell.magic?.school === "transmutation" && !needsPricedOrConsumedMaterial(spell);
}

/** AU p. 20 retains the character's mental scores, training, class features and feats.
 * The physical body, defenses and movement come from the Beast. All carried gear melds.
 * Apply this only to Play and its command predictions, never a stat block save. */
export function wizardFormSheet(
  calculate: Calculate, entity: PcSheet["entity"], build: PcBuild, play: PcPlayState, items: readonly PcInventoryRow[],
): PcCalculatedSheet {
  const form = activeWizardForm(build, play);
  const original = calculate(entity, build, play, items);
  if (!form) return original;
  const { beast } = form;
  const { str, dex, con } = beast.abilityScores;
  const stones = build.classes.flatMap(entry => wizardFeature(build, entry, "stone") ?? []);
  const conSave = "save:con";
  const stoneGrantsSave = stones.some(stone => stone.source.applied?.includes(PC_OWN_MARK + conSave));
  const otherGrant = stoneGrantsSave && pcTrainingOwners(build).some(({ featureId, origin }) =>
    !stones.some(stone => stone.id === featureId) && (pcClaimedTraining(origin).includes(conSave)
      || origin.applied?.some(mark => mark === PC_OWN_MARK + conSave
        || ((mark.startsWith(PC_GRANT_MARK) || mark.startsWith(PC_SHARE_MARK)) && mark.endsWith("=" + conSave)))));
  const retained: PcBuild = {
    ...build, species: undefined, background: undefined, sizeOverride: null, passivePerceptionOverride: null,
    features: build.features.filter(feature => feature.category !== "species" && feature.category !== "background" && !stones.includes(feature)),
    ...(stoneGrantsSave && !otherGrant && build.saves.con?.rank === "proficient" && {
      saves: { ...build.saves, con: { ...build.saves.con, rank: pcPriorRanks(stones.map(stone => stone.source)).get(conSave) ?? "none" } },
    }),
    armor: { options: [], manual: null }, attacks: [],
  };
  const body = {
    abilityScores: { ...entity.abilityScores, str, dex, con }, ac: beast.ac, alignment: entity.alignment,
    speeds: beast.speeds, size: beast.size, resistances: beast.resistances, immunities: beast.immunities,
    vulnerabilities: beast.vulnerabilities, conditionImmunities: beast.conditionImmunities,
  };
  const sheet = calculate(body, retained, play, [], { body: { own: { source: beast.name, total: beast.ac } } });
  function includePrinted<K extends string>(rows: Record<K, PcCalculatedSheet["initiative"]>, values?: Record<string, string>) {
    for (const [name, text] of Object.entries(values ?? {})) {
      const key = name.toLowerCase().replaceAll("_", " ") as K;
      if (!Object.hasOwn(rows, key) || !Number.isFinite(Number(text))) continue;
      const row = rows[key];
      const printed = Number(text) - Math.floor((beast.abilityScores[row.ability] - 10) / 2);
      if (printed <= row.proficiency) continue;
      const difference = printed - row.proficiency;
      row.rank = "proficient";
      row.proficiency = printed;
      row.derived += difference;
      if (typeof row.total === "number") row.total += difference;
    }
  }
  includePrinted(sheet.skills, beast.skills);
  includePrinted(sheet.saves, beast.saves);
  const perception = sheet.skills.perception;
  sheet.passivePerception = { total: 10 + (typeof perception.total === "number" ? perception.total : perception.derived), derived: 10 + perception.derived };
  for (const spell of sheet.spells) {
    if (spell.inSpellbook) {
      spell.inSpellbook = false;
      spell.canPrepare = false;
    }
  }
  sheet.hp = original.hp;
  sheet.attunement = original.attunement;
  return sheet;
}

/** The form's temporary HP go with it. */
export function endWizardShape(play: PcPlayState, state: WizardState) {
  return withWizard(play.tempHp ? { ...play, tempHp: 0 } : play, { ...state, form: state.form && { ...state.form, ended: true } });
}

/** XPHB p. 306. Without temporary HP the form ends, whichever source supplied the last point. */
export function afterWizardVitals(play: PcPlayState, incapacitated: boolean, noTemp: boolean) {
  if (!incapacitated && !noTemp) return play;
  for (const state of play.wizards ?? []) {
    if (state.form && !state.form.ended) play = withWizard(play, { ...state, form: { ...state.form, ended: true } });
  }
  return play;
}

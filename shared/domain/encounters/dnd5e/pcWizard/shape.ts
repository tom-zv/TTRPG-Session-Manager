import type { PcBuild, PcCalculatedSheet, PcInventoryRow, PcPlayState, PcSheet, PcSheetCommand, PcSpell, PcVitals } from "shared/DTO/pcSheets/types.js";
import type { WizardState } from "shared/DTO/pcSheets/wizard.js";
import type { PcCommandResult } from "../pcResources.js";
import { PC_GRANT_MARK, PC_OWN_MARK, PC_SHARE_MARK, pcClaimedTraining, pcPriorRanks } from "../pcAcquire/marks.js";
import { pcTrainingOwners } from "../pcAcquire/origins.js";
import { wizardClass, wizardFeature } from "./features.js";
import { wizardState, withWizard } from "./state.js";

type Calculate = typeof import("../pcSheet.js").calculatePcSheet;
type Change = Extract<PcCommandResult, { ok: true }>["change"];

export function activeWizardForm(build: PcBuild, play: PcPlayState) {
  const row = play.wizards?.find(state => state.form);
  const entry = row && wizardClass(build, row.classId);
  return entry && wizardFeature(build, entry, "shapeShifter") ? row?.form : undefined;
}

export function canCastTransmuted(spell: PcSpell) {
  return spell.magic?.school === "transmutation" && !spell.details?.materialCost
    && !/\b(consum\w+|\d[\d,.]*\+?\s*(?:cp|sp|ep|gp|pp))\b/i.test(spell.details?.components ?? "");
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
  const sheet = calculate(body, retained, play, []);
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
  sheet.ac.total = beast.ac;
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

/** PHB p. 306, including errata. Replacing the grant does not itself end Polymorph.
 * Reaching zero Temporary HP ends it regardless of which source supplied the last point. */
export function endWizardShape(play: PcPlayState, state: WizardState) {
  return withWizard(state.form?.temporary && play.tempHp ? { ...play, tempHp: 0 } : play, { ...state, form: undefined });
}

export function incapacitatedInShape(vitals: Pick<PcVitals, "currentHp" | "exhaustion"> & { conditions: readonly { name: string }[] }) {
  return vitals.currentHp <= 0 || vitals.exhaustion >= 6 || vitals.conditions.some(row =>
    /^(incapacitated|dead|paralyzed|petrified|stunned|unconscious)$/i.test(row.name.trim()));
}

export function wizardConcentrationSaves(form: NonNullable<WizardState["form"]>, damage: number[]) {
  const saves = damage.filter(value => value > 0).map(value => Math.min(30, Math.max(10, Math.floor(value / 2))));
  return saves.length ? { ...form, saves: [...form.saves ?? [], ...saves] } : form;
}

export function afterWizardShape(sheet: PcSheet, command: PcSheetCommand, change: Change) {
  const live = sheet.context.authority.kind !== "persistent";
  if (live && !change.replacedTempHp) return;
  for (const before of sheet.play.wizards ?? []) {
    if (!before.form) continue;
    const entry = wizardClass(sheet.build, before.classId);
    if (!entry) continue;
    const play = change.play ?? sheet.play;
    const current = wizardState(play, entry);
    const form = current.form;
    if (!form || form.at !== before.form.at) continue;
    const hp = change.currentHp ?? sheet.vitals.currentHp;
    const replaced = change.replacedTempHp || command.kind === "setTempHp";
    const state = replaced && form.temporary ? { ...current, form: { ...form, temporary: undefined } } : current;
    if (live) {
      if (state !== current) change.play = withWizard(play, state);
      continue;
    }
    if (!play.tempHp || incapacitatedInShape({ currentHp: hp, exhaustion: play.exhaustion, conditions: play.conditions })) {
      change.play = endWizardShape(play, state);
      continue;
    }
    const damage = sheet.vitals.currentHp - hp + sheet.vitals.tempHp - play.tempHp;
    if (command.kind === "damage" && damage > 0) {
      change.play = withWizard(play, { ...state, form: wizardConcentrationSaves(form, [damage]) });
    } else if (state !== current) change.play = withWizard(play, state);
  }
}

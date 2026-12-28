import type { PcBuild, PcBuildSave, PcItemModifier, PcOrigin, PcSheet } from "shared/DTO/pcSheets/types.js";
import { calculatePcSheetPreview } from "shared/domain/encounters/dnd5e/pcResources.js";
import { pcWithDerivedFirstArmor } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { pcSameOriginText } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { pcIsChosenTrait } from "shared/domain/encounters/dnd5e/pcAcquire/originPackage.js";
import { pcChangesOriginPackage } from "shared/domain/encounters/dnd5e/pcAcquire/savedIncreases.js";
import { itemAbilityScore } from "shared/domain/encounters/dnd5e/pcItemEffects.js";
import { pcWornRows } from "shared/domain/encounters/dnd5e/pcTypedArmor.js";
import { pcArmorBonus, pcEffectOwners, pcHitPointBonus, pcItemHitPoints, pcSettledMaximum, pcVitalEffects } from "shared/domain/encounters/dnd5e/pcVitals.js";
import { isBound } from "../adapter.js";
import type { AcquireAnswers, AcquireLineView, AcquirePreview } from "../features/acquireDraft.js";
import styles from "./VitalsPreview.module.css";

const signed = (value: number) => value > 0 ? `+${value}` : String(value);

/**
 * The hit points each item that counts adds to `build` through Constitution, over the own score the sheet holds: what a
 * save owes is measured there (`pcSettledMaximum`), so a score it changes is no item's doing.
 */
function itemContributions(build: PcBuild, sheet: PcSheet, hp: Map<string, number>) {
  const { con } = sheet.entity.abilityScores;
  const counting = sheet.calculated.itemModifiers.filter(({ effect, overruled }) => effect.kind === "abilityScore" && effect.ability === "con" && !overruled)
    // A set score comes first, then the bonuses, as they are worked out.
    .sort((a, b) => Number(isBonus(a)) - Number(isBonus(b))).map(modifier => ({ ...modifier }));
  let prior = 0;
  counting.forEach(({ item }, i) => {
    const total = pcItemHitPoints(build, con, itemAbilityScore(counting.slice(0, i + 1), "con", con));
    hp.set(item, (hp.get(item) ?? 0) + total - prior);
    prior = total;
  });
}

const isBonus = ({ effect }: PcItemModifier) => effect.kind === "abilityScore" && effect.mode === "bonus";

/** Attribute the shared totals in owner order, including its grouping of repeated hidden grants, then the items. */
function contributions(build: PcBuild, sheet: PcSheet) {
  const owners = pcEffectOwners(build).filter(({ origin }) =>
    origin.applied?.some(mark => mark.startsWith("effect.hp=") || mark.startsWith("effect.armorBonus=")));
  const hp = new Map<string, number>();
  const ac = new Map<string, number>();
  let priorHp = 0;
  let priorAc = 0;
  const worn = pcWornRows(build, sheet.inventory.items);
  owners.forEach(({ origin }, i) => {
    const effects = pcVitalEffects(build, owners.slice(0, i + 1));
    const bonus = pcHitPointBonus(build, build.classes, effects);
    const armor = pcArmorBonus(build, worn, effects);
    hp.set(origin.name, (hp.get(origin.name) ?? 0) + bonus - priorHp);
    ac.set(origin.name, (ac.get(origin.name) ?? 0) + armor - priorAc);
    priorHp = bonus;
    priorAc = armor;
  });
  itemContributions(build, sheet, hp);
  return { hp, ac };
}

/** Credit is one total. It cannot tell us which benefits are already in the maximum, nor what a Constitution change left owed. */
export function pendingBenefits(sheet: PcSheet) {
  const held = changes(new Map(), contributions(sheet.build, sheet).hp);
  return `Current benefits: ${held.join(", ") || "none"}. Pending: ${signed(sheet.calculated.hp.owed)} HP from benefits or Constitution.`;
}

function changes(before: Map<string, number>, after: Map<string, number>) {
  return [...new Set([...before.keys(), ...after.keys()])].flatMap(name => {
    const delta = (after.get(name) ?? 0) - (before.get(name) ?? 0);
    return delta ? [`${name} ${signed(delta)}`] : [];
  });
}

function previewMaximum(sheet: PcSheet, build: PcBuild, con: number, base = sheet.entity.hp, typed = false, gained = 0) {
  const bound = isBound(sheet.context);
  const { owed, ...confirmedMaximum } = pcSettledMaximum(build, sheet.inventory.items, {
    base: bound ? sheet.entity.hp : base, credit: sheet.build.hpCredit, held: sheet.entity.abilityScores.con, con, typed, bound, gained,
  });
  return { owed, confirmedMaximum };
}

/** A reset takes only the chosen plan lines, leaving other available features out. */
export function withRestoredFeats(build: PcBuild, lines: AcquireLineView[]): PcBuild {
  const feats = lines.flatMap(view => view.ticked && view.grantedFeature ? [view.grantedFeature] : []);
  return feats.length ? { ...build, features: [...build.features, ...feats] } : build;
}

/** Whether `next` drops a feature whose Compendium entry this viewer cannot see: only the save knows what it had given. */
function dropsHiddenFeature(sheet: PcSheet, next: PcBuild) {
  const kept = new Set(next.features.map(feature => feature.id));
  return sheet.build.features.some(({ id, source }) => source.catalogId === undefined && sheet.catalogStates?.[`feature:${id}`] !== undefined && !kept.has(id));
}

const isHiddenOrigin = (origin: PcOrigin | undefined, state: unknown): origin is PcOrigin =>
  origin !== undefined && origin.catalogId === undefined && state !== undefined;

/** The species or background of `sheet` whose entry this viewer cannot see, while `next` still reads the same: the save keeps its link. */
function keepsHiddenOrigin({ build, catalogStates }: PcSheet, next: PcBuild, kind: "species" | "background") {
  const [held, sent] = [build[kind], next[kind]];
  return isHiddenOrigin(held, catalogStates?.[kind]) && sent !== undefined && sent.catalogId === undefined && pcSameOriginText(sent, held);
}

/** Whether `next` drops a species or background this viewer cannot see: only the save knows what it had given. */
function dropsHiddenOrigin(sheet: PcSheet, next: PcBuild) {
  return (["species", "background"] as const).some(kind => isHiddenOrigin(sheet.build[kind], sheet.catalogStates?.[kind]) && !keepsHiddenOrigin(sheet, next, kind));
}

/** Whether `next` holds an origin, a lineage or a starting class this viewer cannot see: only the save knows which origin gives the ability increases then. */
export function holdsHiddenOrigin(sheet: PcSheet, next: PcBuild) {
  const { catalogStates } = sheet;
  if (!catalogStates) return false;
  const start = next.classes.find(entry => entry.id === next.startingClassId) ?? next.classes[0];
  return keepsHiddenOrigin(sheet, next, "species") || keepsHiddenOrigin(sheet, next, "background")
    || (start !== undefined && start.origin.catalogId === undefined && catalogStates[`class:${start.id}`] !== undefined)
    || next.features.some(feature => pcIsChosenTrait(next, feature) && feature.source.catalogId === undefined && catalogStates[`feature:${feature.id}`] !== undefined);
}

/**
 * The selection belongs to this draft. Validate the raw build before attaching an ID granted by its acquire requests.
 * `unread`: the change gives up something that could not be read. Its maximum is then `uncertain`: the save settles it,
 * so the number shown is not confirmed. `base` counts a change of Constitution already. While an encounter holds the hit
 * points it stays out, and `gained` (`pcConstitutionGain`) is owed instead.
 */
export function previewVitals(
  sheet: PcSheet, preview: Pick<AcquirePreview, "build" | "entity">, answers: AcquireAnswers,
  { base, typed = false, unread = false, gained }: { base?: number; typed?: boolean; unread?: boolean; gained?: number } = {},
) {
  const { build } = preview;
  const { owed, confirmedMaximum } = previewMaximum(sheet, build, preview.entity.abilityScores.con, base, typed, gained);
  const { maximum } = confirmedMaximum;
  // Before the first save (revision zero) the save may find that nobody typed the AC, and derives it from then on.
  const shown = sheet.revisions.build === 0 ? pcWithDerivedFirstArmor(build, sheet.entity, sheet.inventory.items) : build;
  const project = (build: PcBuild) => calculatePcSheetPreview({ ...sheet, entity: { ...sheet.entity, ...preview.entity }, build });
  const { ac, size } = project(shown);
  const before = contributions(sheet.build, sheet);
  const after = contributions(build, sheet);
  const hpSources = changes(before.hp, after.hp);
  const acSources = changes(before.ac, after.ac);
  // The formula's own total excludes temporary effects included in the current AC.
  const offers = ac.formulas.filter(entry => !sheet.calculated.ac.formulas.some(held => held.id === entry.id))
    .map(entry => ({ ...entry, total: project({ ...shown, armor: { ...shown.armor, manual: null, selectedId: entry.id } }).ac.total }));
  const key = offers.map(entry => entry.id).sort().join();
  const selected = answers.armor?.offers === key ? answers.armor.selected : offers.find(entry => entry.classGranted)?.id;
  const chosen = ac.manual === undefined ? offers.find(entry => entry.id === selected) : undefined;
  const uncertain = !typed && (unread || dropsHiddenFeature(sheet, build) || dropsHiddenOrigin(sheet, build)
    || (pcChangesOriginPackage(sheet.build, build) && holdsHiddenOrigin(sheet, build)));
  const confirm = (save: PcBuildSave): PcBuildSave => ({
    ...save, ...(!uncertain && { confirmedMaximum }),
    ...(chosen && { build: { ...save.build, armor: { ...save.build.armor, selectedId: chosen.id } } }),
  });
  return { maximum, owed, confirm, hpSources, acSources, ac, size, species: build.species?.name, offers, key, chosen, uncertain };
}

export function VitalsPreview({ sheet, vitals, answers, onAnswers, disabled, showHp = true }: {
  sheet: PcSheet; vitals: ReturnType<typeof previewVitals>; answers: AcquireAnswers;
  onAnswers: (next: AcquireAnswers) => void; disabled: boolean; showHp?: boolean;
}) {
  const { maximum, owed, hpSources, acSources, ac, size, offers, key, chosen, uncertain } = vitals;
  const old = sheet.calculated;
  const sources = hpSources.length ? ` (${hpSources.join(", ")})` : "";
  const hp = isBound(sheet.context)
    ? owed ? `Max HP ${signed(owed)} pending after the encounter${sources}` : undefined
    : showHp && (maximum !== sheet.entity.hp || owed || sources) ? `Max HP ${sheet.entity.hp} → ${maximum}${sources}` : undefined;
  const total = chosen?.total ?? ac.total;
  const changedAc = acSources.length > 0 || (!chosen && total !== old.ac.total);
  const changedSize = size !== old.size;
  const pending = sheet.calculated.hp.owed !== 0;
  if (!pending && !hp && !uncertain && !changedAc && !changedSize && !offers.length) return null;
  return (
    <div className={styles.effects}>
      {pending && <p>{pendingBenefits(sheet)}</p>}
      {hp && <p>{hp}</p>}
      {uncertain && <p>{isBound(sheet.context) ? "What is pending after the encounter may change when this is saved." : "Maximum HP may change when this is saved."}</p>}
      {changedSize && <p>Size {old.size} → {size} ({vitals.species ?? "species"})</p>}
      {changedAc && (ac.manual === undefined
        ? <p>Armor Class {old.ac.total} → {total}{acSources.length > 0 && ` (${acSources.join(", ")})`}</p>
        : <p>Manual AC {ac.manual} takes precedence{acSources.length > 0 && ` over ${acSources.join(", ")}`}.</p>)}
      {offers.map(entry => (
        <div key={entry.id}>
          <p>{entry.eligible ? `Armor Class ${entry.total} with ${entry.label} (now ${old.ac.total})` : `${entry.label}: ${entry.reason} Fallback AC ${entry.total}.`}</p>
          {ac.manual === undefined ? (
            <label className={styles.offer}>
              <input type="checkbox" checked={chosen?.id === entry.id} disabled={disabled}
                onChange={event => onAnswers({ ...answers, armor: { offers: key, selected: event.target.checked ? entry.id : undefined } })} />
              Use it
            </label>
          ) : !changedAc && <p>Manual AC {ac.manual} takes precedence.</p>}
        </div>
      ))}
    </div>
  );
}

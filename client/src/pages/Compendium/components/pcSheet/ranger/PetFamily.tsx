import type { BeastMasteryAnswer, PrimalBeast, PrimalBeastAction, PrimalBeastGrant, WeaponMasteryPick } from "shared/DTO/pcSheets/ranger.js";
import type { PcFeatureId, PcSheet } from "shared/DTO/pcSheets/types.js";
import { needsMasteryAnswer } from "shared/domain/encounters/dnd5e/pcBeastMastery.js";
import { PET_FAMILIES, PET_FAMILY_IDS, SPECIALIZATIONS, type PetFamily } from "shared/domain/encounters/dnd5e/pcPetFamilies.js";
import { BEASTS, beastMastery, petFamily } from "shared/domain/encounters/dnd5e/pcRangerBeast.js";
import { Button } from "src/components/Button/Button.js";
import { isBound, usePcSheetAdapter } from "../adapter.js";
import { Check, Entry, Pick } from "../artificer/Controls.js";
import { formatModifier } from "../play/AbilitiesAndSkills.js";
import styles from "../artificer/Workshop.module.css";

/** A Warcraft Hunter's choices for one body, before they are sent. `featureId`: the Primal Companion they were made for. */
export interface PetDraft { family?: PetFamily; tamed?: boolean; mastery?: BeastMasteryAnswer; featureId?: PcFeatureId }

const masteryKey = ({ ref, key, weapon }: Omit<WeaponMasteryPick, "label">) => `${ref}/${key}/${weapon}`;
const familyName = (id: PetFamily) => `${PET_FAMILIES[id].name} · ${PET_FAMILIES[id].form === "land" ? "Land" : PET_FAMILIES[id].form === "sea" ? "Sea" : "Sky"}`;
const FAMILIES = PET_FAMILY_IDS.map(id => [id, familyName(id)] as const);

/** A chosen weapon whose mastery another window has since taken away. */
export const lostMastery = (grant: PrimalBeastGrant | undefined, { mastery }: PetDraft) => !!mastery
  && !(grant && (mastery === "none" || grant.warcraft?.masteries.some(row => masteryKey(row) === masteryKey(mastery))));

/** What a summon or a rest sends. Without a family that is ready, only the mastery travels, always as it was picked: the
 * server refuses one that is gone. */
export function petSelection(grant: PrimalBeastGrant, { family, tamed, mastery }: PetDraft, summons = true) {
  return {
    ...(grant.warcraft && summons && family && { family, ...(PET_FAMILIES[family].special && tamed && { tamed: true as const }) }),
    ...(mastery && { mastery }),
  };
}
export const petReady = (grant: PrimalBeastGrant, { family, tamed }: PetDraft) =>
  !grant.warcraft || (!!family && (!PET_FAMILIES[family].special || !!tamed));

export function FamilyChoice({ grant, value, change }: { grant: PrimalBeastGrant; value: PetDraft; change(value: PetDraft): void }) {
  const pet = value.family && PET_FAMILIES[value.family];
  return <>
    <Pick<PetFamily> label="Pet family" choices={FAMILIES} value={value.family} change={family => change({ ...value, family, tamed: false })} />
    {pet ? <p className={styles.hint}>
      {BEASTS[pet.form].name}{grant.warcraft?.specialized && ` · ${SPECIALIZATIONS[pet.specialization].name}`} · Mastery {pet.mastery}
    </p> : <p className={styles.hint}>The family decides the form, so the form chosen in Build is not used.</p>}
    {pet?.special && <Check checked={!!value.tamed} change={tamed => change({ ...value, tamed })}>
      Taming a {pet.name} needs an ability to tame it. I confirmed this with my GM
    </Check>}
  </>;
}

/** One held weapon mastery for the beast's. `family`: of the beast that will be present. `asks`: a different family needs an answer.
 * `outdated`: the picked answer no longer counts, so none is shown and each can be picked anew. */
export function MasteryChoice({ grant, family, value, change, asks, outdated }: {
  grant: PrimalBeastGrant; family?: PetFamily; value: PetDraft; change(value: PetDraft): void; asks?: boolean; outdated?: boolean;
}) {
  const { sheet } = usePcSheetAdapter();
  const held = beastMastery(sheet);
  const masteries = grant.warcraft?.masteries ?? [];
  if (!held || (!masteries.length && !held.given)) return <p className={styles.hint}>You have no weapon mastery to give up for the beast’s.</p>;
  const { given } = held;
  const idle = needsMasteryAnswer(given, family);
  const kept: [string, string][] = given && !outdated && !(asks && idle)
    ? [["", `No change · ${held.pick?.label ?? "a weapon"} stays given up${idle ? `, only for a ${PET_FAMILIES[given.family].name}` : ""}`]] : [];
  const choices: [string, string][] = given || outdated ? [...kept, ["none", "Give up none"]] : [["", "Give up none"]];
  const picked = outdated ? undefined : value.mastery;
  return <>
    <Pick<string> label={`Weapon mastery to give up${family ? ` for ${PET_FAMILIES[family].mastery}` : ""}`} value={!picked || picked === "none" ? picked ?? "" : masteryKey(picked)}
      choices={[...choices, ...(family ? masteries.map(pick => [masteryKey(pick), pick.label] as [string, string]) : [])]}
      change={id => {
        const pick = masteries.find(row => masteryKey(row) === id);
        change({ ...value, mastery: id === "none" ? id : pick && { ref: pick.ref, key: pick.key, weapon: pick.weapon } });
      }} />
    {asks && idle && !picked && <p className={styles.hint}>The mastery you gave up was for a {PET_FAMILIES[given!.family].name}. Choose one for this family, or none.</p>}
    <p className={styles.hint}>You lose that weapon’s mastery and the beast’s Strike gains its family’s. You can change this at each Long Rest.</p>
  </>;
}

export function MasteryNote() {
  const { sheet } = usePcSheetAdapter();
  const held = beastMastery(sheet);
  if (!held?.given) return null;
  const { given: { family }, property, pick, active } = held;
  if (active) return <p>Mastery · {property}, in place of your {pick?.label} mastery</p>;
  return <p>{pick ? `You gave up your ${pick.label} mastery for ${property}. Only a living ${PET_FAMILIES[family].name} can use it.`
    : `The beast’s ${property} waits until the Weapon Mastery that pays for it is chosen again in Build.`}</p>;
}

/** Beast Mastery's specialization. Distance, hits and the Ranger's own numbers stay with the table. */
export function Specialization({ grant, beast, level, wis, locked, run }: {
  grant: PrimalBeastGrant; beast: PrimalBeast; level: number; wis: number; locked: boolean;
  run(action: PrimalBeastAction, describe: string): Promise<boolean>;
}) {
  const { sheet, context, beastBoard } = usePcSheetAdapter();
  const pet = petFamily(grant, beast);
  if (!pet || !grant.warcraft?.specialized) return null;
  const { stamp, apart } = beast;
  const { name, spell, range, concentration } = SPECIALIZATIONS[pet.specialization];
  const spent = !!sheet.play.beastSpellSpent;
  const bound = isBound(context);
  return <Entry title={`${name} · Pet Specialization`} meta={apart ? "Out of range" : "Within 60 ft."}>
    <Check checked={!apart} disabled={locked}
      change={within => void run({ type: "distance", stamp, within }, within ? `The beast is within 60 ft. ${name} works.` : `The beast is out of range. ${name} stops.`)}>
      The beast is within 60 ft. of me
    </Check>
    {apart ? <p className={styles.hint}>{name} and {spell} wait until it is.</p> : <>
      {pet.specialization === "cunning" && <p>Your Speed and all of the beast’s speeds are 10 ft. higher. The beast’s are counted above. Add yours at the table.</p>}
      {pet.specialization === "ferocity" && <p>When the beast is Bloodied and its Strike hits, you and the beast each regain HP equal to your Wisdom modifier ({formatModifier(wis)}).</p>}
      {pet.specialization === "tenacity" && <p>Both HP maximums are {level} higher. The beast’s is counted above. Yours is {ownMaximum(sheet, level)}: keep it at the table.</p>}
      <p>{spell} · The beast can cast it as its action without components, on itself and on you if you are {range === "touch" ? "within its touch." : `within ${range}`} Once per Long Rest, whichever beast you have.
        {concentration && " It concentrates on the spell itself, so your own concentration stays."}</p>
    </>}
    {bound ? (spent || !apart && !!beast.hp) && <p className={styles.hint}>{spent ? "Beast’s spell used" : beastBoard ? "Choose the spell as the beast’s action in Companion turn." : "Use My Sheet on the bound copy to have it cast."}</p>
      : <div className={styles.line}>
        <Button size="sm" disabled={locked || spent || !!apart || !beast.hp}
          onClick={() => void run({ type: "spell", stamp }, `The beast cast ${spell}. It can cast again after your next Long Rest.`)}>
          {spent ? "Beast’s spell used" : `Beast casts ${spell}`}
        </Button>
      </div>}
  </Entry>;
}
const ownMaximum = ({ vitals: { maxHp } }: PcSheet, level: number) => `${maxHp + level} in place of ${maxHp}`;

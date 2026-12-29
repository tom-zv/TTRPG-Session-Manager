import { useState } from "react";
import type { BeastDamage, PrimalBeastGrant } from "shared/DTO/pcSheets/ranger.js";
import type { PcPlayState, PcRestKind, PcSheet } from "shared/DTO/pcSheets/types.js";
import { needsMasteryAnswer } from "shared/domain/encounters/dnd5e/pcBeastMastery.js";
import { PET_FAMILIES } from "shared/domain/encounters/dnd5e/pcPetFamilies.js";
import { activeSpecialization, BEASTS, beastMastery, beastMax, petFamily, primalBeastCasting, primalBeastStats, primalCompanion } from "shared/domain/encounters/dnd5e/pcRangerBeast.js";
import { Button } from "src/components/Button/Button.js";
import { usePcSheetAdapter } from "../adapter.js";
import { fits, NumberField, Pick } from "../artificer/Controls.js";
import { formatModifier } from "../play/AbilitiesAndSkills.js";
import workshop from "../artificer/Workshop.module.css";
import styles from "../rest/RestDialog.module.css";
import { FamilyChoice, lostMastery, MasteryChoice, petReady, petSelection, type PetDraft } from "./PetFamily.js";
import { damageChoices, onlyDamage } from "./PrimalCompanion.js";

/** Names the body it was entered for, so it never reaches a later one. */
export interface PrimalBeastDraft { stamp: number; hitDice: number[]; replace?: boolean; damage?: BeastDamage; pet?: PetDraft }

export function primalBeastRest(sheet: PcSheet, draft: PrimalBeastDraft | undefined) {
  if (!draft) return {};
  // A choice for an earlier body still names it, so the rest is refused instead of going on without the choice.
  const { stamp, hitDice, replace, damage, pet = {} } = draft;
  const grant = primalCompanion(sheet)?.grant;
  const form = nextForm(grant, pet);
  const type = form && (onlyDamage(form) ?? damageChoices(form).find(([id]) => id === damage)?.[0]);
  const summons = !!replace && !!type && !!grant && petReady(grant, pet)
    && !needsMasteryAnswer(beastMastery(sheet)?.given, pet.family, pet.mastery);
  const choice = grant ? petSelection(grant, pet, summons) : {};
  return {
    short: hitDice.length ? { stamp, hitDice } : undefined,
    long: summons ? { stamp, replace: type, ...choice } : !replace && choice.mastery ? { stamp, ...choice } : undefined,
  };
}

/** A Warcraft Hunter's family decides the form. Everyone else saved it in Build. */
const nextForm = (grant: PrimalBeastGrant | undefined, { family }: PetDraft) => grant?.warcraft ? family && PET_FAMILIES[family].form : grant?.form;

/** A choice made for a body or a weapon mastery that is no longer there. The player reviews it before the rest can finish. */
function outdated(sheet: PcSheet, draft: PrimalBeastDraft | undefined) {
  if (!draft || !(draft.replace || draft.hitDice.length || draft.pet?.mastery)) return false;
  const companion = primalCompanion(sheet);
  return companion?.beast?.stamp !== draft.stamp || lostMastery(companion.grant, draft.pet ?? {});
}

/** Whether the choice needs the player: it is for an earlier body, or a ticked replacement still lacks an answer. */
export function primalBeastOpen(sheet: PcSheet, kind: PcRestKind, draft: PrimalBeastDraft | undefined) {
  return outdated(sheet, draft) || (kind === "long" && !!draft?.replace && !primalBeastRest(sheet, draft).long);
}

export function primalBeastRestChanges(sheet: PcSheet, play: PcPlayState) {
  const spell = sheet.play.beastSpellSpent && !play.beastSpellSpent ? [{ label: "Beast’s spell", ends: "Ready again" }] : [];
  const companion = primalCompanion(sheet);
  const before = companion?.beast;
  const after = play.primalBeast;
  if (!companion || !before || !after) return spell;
  const shared = [...spell, ...masteryChanges(sheet, play)];
  if (before === after) return shared;
  const { grant, level } = companion;
  const pet = petFamily(grant, after);
  const { name } = BEASTS[after.form];
  if (after.stamp !== before.stamp) return [{ label: "Primal Companion replaced", ends: `${pet ? `${pet.name} · ` : ""}${name} arrives · ${after.hp} HP` }, ...shared];
  const max = beastMax(grant, before, level);
  const hp = Math.min(before.hp, max);
  const left = (spent = 0) => Math.max(0, level - spent);
  const dice = left(before.hitDiceSpent) - left(after.hitDiceSpent);
  return [
    ...(after.hp !== hp ? [{ label: `${name} HP`, before: hp, after: after.hp, of: max }] : []),
    ...(before.tempHp && !after.tempHp ? [{ label: `${name} temporary HP`, before: before.tempHp, after: 0 }] : []),
    ...(dice ? [{ label: `${name} Hit Dice`, before: left(before.hitDiceSpent), after: left(after.hitDiceSpent), of: level }] : []),
    ...shared,
  ];
}

function masteryChanges(sheet: PcSheet, play: PcPlayState) {
  const before = beastMastery(sheet);
  const after = beastMastery({ ...sheet, play });
  if (after?.given?.family === before?.given?.family && after?.pick?.weapon === before?.pick?.weapon) return [];
  return [{ label: "Beast’s weapon mastery", ends: after?.given ? `${after.property}, in place of your ${after.pick?.label} mastery` : "Given up no more. Your own mastery works again" }];
}

export function PrimalBeastRest({ kind, value, change, after }: {
  kind: PcRestKind; value?: PrimalBeastDraft; change(value: PrimalBeastDraft | undefined): void;
  /** The beast as the previewed rest leaves it. */
  after?: PcPlayState["primalBeast"];
}) {
  const { sheet, rollDie } = usePcSheetAdapter();
  const [roll, setRoll] = useState<number>();
  const companion = primalCompanion(sheet);
  if (outdated(sheet, value)) return <fieldset className={`${styles.fieldset} ${workshop.workshop}`}>
    <legend>Primal Companion</legend>
    <p role="alert">Your beast has changed since you made this choice. Clear it, then check the present beast before you finish the rest.</p>
    <div className={workshop.line}><Button size="sm" onClick={() => change(undefined)}>Clear my earlier choice</Button></div>
  </fieldset>;
  if (!companion?.beast) return null;
  const { beast, grant, level } = companion;
  const stats = primalBeastStats(beast.form, level, primalBeastCasting(sheet, grant), activeSpecialization(grant, beast));
  const draft = value?.stamp === beast.stamp ? value : { stamp: beast.stamp, hitDice: [] };
  if (kind === "short") {
    const hp = Math.min(beast.hp, stats.max);
    const left = stats.dice - (beast.hitDiceSpent ?? 0) - draft.hitDice.length;
    if (!hp || (hp >= stats.max && !draft.hitDice.length)) return null;
    const disabled = left <= 0 || (after?.hp ?? hp) >= stats.max;
    const add = (die: number) => {
      change({ ...draft, hitDice: [...draft.hitDice, die] });
      setRoll(undefined);
    };
    return <fieldset className={`${styles.fieldset} ${workshop.workshop}`}>
      <legend>{stats.name} · Hit Dice</legend>
      <p className={styles.muted}>Each die heals its roll {formatModifier(stats.con)} (its Constitution). {Math.max(0, left)} of {stats.dice} d{stats.die} left.</p>
      <NumberField label={`Beast’s d${stats.die} result`} min={1} max={stats.die} value={roll} change={setRoll} />
      <div className={workshop.line}>
        <Button size="sm" disabled={disabled || !fits(roll, 1, stats.die)} onClick={() => roll && add(roll)}>Add the beast’s result</Button>
        {rollDie && <Button size="sm" variant="ghost" disabled={disabled} onClick={() => add(rollDie(stats.die))}>Roll for the beast</Button>}
      </div>
      {!!draft.hitDice.length && <div className={workshop.line}>
        <output>Rolled {draft.hitDice.join(", ")}</output>
        <Button size="sm" variant="ghost" onClick={() => change({ ...draft, hitDice: draft.hitDice.slice(0, -1) })}>Remove the last</Button>
      </div>}
    </fieldset>;
  }
  const pet = draft.pet ?? {};
  const setPet = (next: PetDraft) => change({ ...draft, pet: next });
  const form = nextForm(grant, pet);
  const offered = !!grant.warcraft || !!form;
  return <fieldset className={`${styles.fieldset} ${workshop.workshop}`}>
    <legend>Primal Companion</legend>
    <p className={styles.muted}>{!beast.hp && !beast.returning ? "The rest does not revive your fallen beast. " : beast.returning ? "Bring your returning beast back on Play first if it should rest with you. " : ""}
      {offered ? "Leave this open to keep your present beast." : "Choose its next form in Build to replace it at this rest."}</p>
    {offered && <label className={styles.checkRow}>
      <input type="checkbox" checked={!!draft.replace} onChange={event => change({ ...draft, replace: event.target.checked })} />
      Summon a new {grant.warcraft || !form ? "beast" : BEASTS[form].name} within 5 ft. · the present one vanishes
    </label>}
    {draft.replace && grant.warcraft && <FamilyChoice grant={grant} value={pet} change={setPet} />}
    {form && draft.replace && !onlyDamage(form) && <Pick<BeastDamage> label="Strike damage" choices={damageChoices(form)} value={draft.damage}
      change={damage => change({ ...draft, damage })} />}
    {grant.warcraft && (!draft.replace || pet.family) && <MasteryChoice grant={grant} family={draft.replace ? pet.family : beast.family} value={pet} change={setPet} asks={draft.replace} />}
  </fieldset>;
}

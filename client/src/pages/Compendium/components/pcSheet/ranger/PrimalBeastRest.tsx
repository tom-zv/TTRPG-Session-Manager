import { useState } from "react";
import type { BeastDamage } from "shared/DTO/pcSheets/ranger.js";
import type { PcPlayState, PcRestKind, PcSheet } from "shared/DTO/pcSheets/types.js";
import { BEASTS, primalBeastCasting, primalBeastStats, primalCompanion } from "shared/domain/encounters/dnd5e/pcRangerBeast.js";
import { Button } from "src/components/Button/Button.js";
import { usePcSheetAdapter } from "../adapter.js";
import { fits, NumberField, Pick } from "../artificer/Controls.js";
import { formatModifier } from "../play/AbilitiesAndSkills.js";
import workshop from "../artificer/Workshop.module.css";
import styles from "../rest/RestDialog.module.css";
import { damageChoices, onlyDamage } from "./PrimalCompanion.js";

/** Kept with the body it was entered for, so it never reaches a later one. */
export interface PrimalBeastDraft { stamp: number; hitDice: number[]; replace?: boolean; damage?: BeastDamage }

export function primalBeastRest(sheet: PcSheet, draft: PrimalBeastDraft | undefined) {
  const companion = primalCompanion(sheet);
  if (!draft || companion?.beast?.stamp !== draft.stamp) return {};
  const { stamp, hitDice, replace, damage } = draft;
  const { form } = companion.grant;
  const type = form && (onlyDamage(form) ?? damage);
  return { short: hitDice.length ? { stamp, hitDice } : undefined, long: replace && type ? { stamp, replace: type } : undefined };
}

/** Whether a ticked replacement still lacks its damage type. The rest waits rather than keeping the old beast silently. */
export function primalBeastOpen(sheet: PcSheet, kind: PcRestKind, draft: PrimalBeastDraft | undefined) {
  return kind === "long" && !!draft?.replace && primalCompanion(sheet)?.beast?.stamp === draft.stamp && !primalBeastRest(sheet, draft).long;
}

export function primalBeastRestChanges(sheet: PcSheet, play: PcPlayState) {
  const companion = primalCompanion(sheet);
  const before = companion?.beast;
  const after = play.primalBeast;
  if (!companion || !before || !after || before === after) return [];
  const { name } = BEASTS[after.form];
  if (after.stamp !== before.stamp) return [{ label: "Primal Companion replaced", ends: `${name} arrives · ${after.hp} HP` }];
  const max = BEASTS[before.form].hp * (companion.level + 1);
  const hp = Math.min(before.hp, max);
  const left = (spent = 0) => Math.max(0, companion.level - spent);
  const dice = left(before.hitDiceSpent) - left(after.hitDiceSpent);
  return [
    ...(after.hp !== hp ? [{ label: `${name} HP`, before: hp, after: after.hp, of: max }] : []),
    ...(before.tempHp && !after.tempHp ? [{ label: `${name} temporary HP`, before: before.tempHp, after: 0 }] : []),
    ...(dice ? [{ label: `${name} Hit Dice`, before: left(before.hitDiceSpent), after: left(after.hitDiceSpent), of: companion.level }] : []),
  ];
}

export function PrimalBeastRest({ kind, value, change, after }: {
  kind: PcRestKind; value?: PrimalBeastDraft; change(value: PrimalBeastDraft): void;
  /** The beast as the previewed rest leaves it. */
  after?: PcPlayState["primalBeast"];
}) {
  const { sheet, rollDie } = usePcSheetAdapter();
  const [roll, setRoll] = useState<number>();
  const companion = primalCompanion(sheet);
  if (!companion?.beast) return null;
  const { beast, grant, level } = companion;
  const stats = primalBeastStats(beast.form, level, primalBeastCasting(sheet, grant));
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
  const { form } = grant;
  return <fieldset className={`${styles.fieldset} ${workshop.workshop}`}>
    <legend>Primal Companion</legend>
    <p className={styles.muted}>{!beast.hp && !beast.returning ? "The rest does not revive your fallen beast. " : beast.returning ? "Bring your returning beast back on Play first if it should rest with you. " : ""}
      {form ? "Leave this open to keep your present beast." : "Choose its next form in Build to replace it at this rest."}</p>
    {form && <label className={styles.checkRow}>
      <input type="checkbox" checked={!!draft.replace} onChange={event => change({ ...draft, replace: event.target.checked })} />
      Summon a new {BEASTS[form].name} within 5 ft. · the present one vanishes
    </label>}
    {form && draft.replace && !onlyDamage(form) && <Pick<BeastDamage> label="Strike damage" choices={damageChoices(form)} value={draft.damage}
      change={damage => change({ ...draft, damage })} />}
  </fieldset>;
}

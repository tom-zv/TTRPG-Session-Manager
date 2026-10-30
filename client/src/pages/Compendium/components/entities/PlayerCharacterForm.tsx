import React, { useId, useState } from "react";
import {
  ABILITY_KEYS,
  PLAYER_CHARACTER_LIMITS,
  PLAYER_CHARACTER_SIZES,
  validatePlayerCharacter,
  type PlayerCharacterInput,
} from "shared/domain/encounters/dnd5e/playerCharacter.js";
import { ENTITY_LIMITS } from "shared/domain/encounters/dnd5e/entityValidation.js";
import type { WriteIssue } from "shared/domain/writeValidation.js";
import { Button } from "src/components/Button/Button.js";
import { WriteValidationError } from "src/api/writeFailure.js";
import { calcMod, formatSignedNumber } from "src/pages/EncounterManager/components/dnd5e/Shared/dnd5eUtils.js";
import styles from "./PlayerCharacterForm.module.css";

type PlayerCharacterFormProps = {
  /** The starting values: the defaults for a new character, the sheet's for an edit. */
  initial: PlayerCharacterInput;
  title: string;
  intro?: React.ReactNode;
  submitLabel: string;
  pending: boolean;
  /** The last failed save. Field issues are shown at their fields, anything else above the buttons. */
  error: Error | null;
  onSubmit: (input: PlayerCharacterInput) => void;
  /** Omitted when there is nothing to go back to (a player's first character). */
  onCancel?: () => void;
};

// Numbers are held as typed, so a cleared field stays empty instead of jumping to 0.
type Draft = Omit<PlayerCharacterInput, "ac" | "hp" | "speed" | "abilityScores" | "imageUrl"> & {
  ac: string;
  hp: string;
  speed: string;
  abilityScores: Record<typeof ABILITY_KEYS[number], string>;
  imageUrl: string;
};

const ABILITY_LABELS: Record<typeof ABILITY_KEYS[number], string> = {
  str: "Strength", dex: "Dexterity", con: "Constitution", int: "Intelligence", wis: "Wisdom", cha: "Charisma",
};

const toDraft = (input: PlayerCharacterInput): Draft => ({
  name: input.name,
  size: input.size,
  ac: String(input.ac),
  hp: String(input.hp),
  speed: String(input.speed),
  abilityScores: Object.fromEntries(ABILITY_KEYS.map(key => [key, String(input.abilityScores[key])])) as Draft["abilityScores"],
  imageUrl: input.imageUrl ?? "",
});

// A blank or non-numeric field reaches the validator as NaN, which it reports at that field.
const toNumber = (value: string) => (value.trim() === "" ? Number.NaN : Number(value));

const fromDraft = (draft: Draft): unknown => ({
  name: draft.name,
  size: draft.size,
  ac: toNumber(draft.ac),
  hp: toNumber(draft.hp),
  speed: toNumber(draft.speed),
  abilityScores: Object.fromEntries(ABILITY_KEYS.map(key => [key, toNumber(draft.abilityScores[key])])),
  imageUrl: draft.imageUrl,
});

/** The player's part of their character's sheet: create or edit. Validated with the server's rules. */
export const PlayerCharacterForm: React.FC<PlayerCharacterFormProps> = ({
  initial, title, intro, submitLabel, pending, error, onSubmit, onCancel,
}) => {
  const id = useId();
  const [draft, setDraft] = useState(() => toDraft(initial));
  const [localIssues, setLocalIssues] = useState<WriteIssue[]>([]);
  const serverIssues = error instanceof WriteValidationError ? error.issues : [];
  const issues = localIssues.length > 0 ? localIssues : serverIssues;
  const issueAt = (path: string) => issues.find(issue => issue.path === path)?.message;
  const generalError = error && !(error instanceof WriteValidationError) ? error.message : null;

  const update = (patch: Partial<Draft>) => setDraft(current => ({ ...current, ...patch }));
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const result = validatePlayerCharacter(fromDraft(draft));
    if (!result.ok) {
      setLocalIssues(result.issues);
      document.getElementById(`${id}-${result.issues[0].path}`)?.focus();
      return;
    }
    setLocalIssues([]);
    onSubmit(result.value);
  };

  const field = (path: string) => ({
    id: `${id}-${path}`,
    "aria-invalid": issueAt(path) ? true : undefined,
    "aria-describedby": issueAt(path) ? `${id}-${path}-issue` : undefined,
  });
  const issueText = (path: string) => issueAt(path) && (
    <span id={`${id}-${path}-issue`} className={styles.issue}>{issueAt(path)}</span>
  );
  const numberField = (path: "ac" | "hp" | "speed", label: string, [min, max]: readonly [number, number], suffix?: string) => (
    <div className={styles.field}>
      <label className={styles.label} htmlFor={`${id}-${path}`}>{label}</label>
      <span className={styles.withSuffix}>
        <input
          {...field(path)}
          type="number"
          inputMode="numeric"
          min={min}
          max={max}
          value={draft[path]}
          onChange={event => update({ [path]: event.target.value })}
        />
        {suffix && <span className={styles.suffix} aria-hidden="true">{suffix}</span>}
      </span>
      {issueText(path)}
    </div>
  );

  return (
    <form className={styles.form} onSubmit={submit} aria-labelledby={`${id}-title`} noValidate>
      <div className={styles.heading}>
        <h2 id={`${id}-title`} className={styles.title}>{title}</h2>
        {intro && <p className={styles.intro}>{intro}</p>}
      </div>

      <div className={styles.field}>
        <label className={styles.label} htmlFor={`${id}-name`}>Name</label>
        <input
          {...field("name")}
          value={draft.name}
          maxLength={ENTITY_LIMITS.name}
          autoComplete="off"
          onChange={event => update({ name: event.target.value })}
        />
        {issueText("name")}
      </div>

      <div className={styles.vitals}>
        <div className={styles.field}>
          <label className={styles.label} htmlFor={`${id}-size`}>Size</label>
          <select {...field("size")} value={draft.size} onChange={event => update({ size: event.target.value as Draft["size"] })}>
            {PLAYER_CHARACTER_SIZES.map(size => (
              <option key={size} value={size}>{size[0].toUpperCase() + size.slice(1)}</option>
            ))}
          </select>
          {issueText("size")}
        </div>
        {numberField("ac", "Armor Class", PLAYER_CHARACTER_LIMITS.ac)}
        {numberField("hp", "Max HP", PLAYER_CHARACTER_LIMITS.hp)}
        {numberField("speed", "Speed", PLAYER_CHARACTER_LIMITS.speed, "ft")}
      </div>

      <fieldset className={styles.abilities}>
        <legend className={styles.label}>Ability scores</legend>
        {ABILITY_KEYS.map(key => {
          const path = `abilityScores.${key}`;
          const score = toNumber(draft.abilityScores[key]);
          return (
            <div key={key} className={styles.ability}>
              <label className={styles.abilityKey} htmlFor={`${id}-${path}`}>
                <abbr title={ABILITY_LABELS[key]}>{key.toUpperCase()}</abbr>
              </label>
              <input
                {...field(path)}
                type="number"
                inputMode="numeric"
                min={PLAYER_CHARACTER_LIMITS.abilityScore[0]}
                max={PLAYER_CHARACTER_LIMITS.abilityScore[1]}
                aria-label={ABILITY_LABELS[key]}
                value={draft.abilityScores[key]}
                onChange={event => update({ abilityScores: { ...draft.abilityScores, [key]: event.target.value } })}
              />
              <span className={styles.modifier} aria-hidden="true">
                {Number.isInteger(score) ? formatSignedNumber(calcMod(score)) : "–"}
              </span>
            </div>
          );
        })}
        {ABILITY_KEYS.map(key => issueAt(`abilityScores.${key}`) && (
          <span key={key} id={`${id}-abilityScores.${key}-issue`} className={`${styles.issue} ${styles.abilityIssue}`}>
            {ABILITY_LABELS[key]}: {issueAt(`abilityScores.${key}`)}
          </span>
        ))}
      </fieldset>

      <div className={styles.field}>
        <label className={styles.label} htmlFor={`${id}-imageUrl`}>
          Token image URL <span className={styles.optional}>(optional)</span>
        </label>
        <input
          {...field("imageUrl")}
          type="url"
          value={draft.imageUrl}
          maxLength={ENTITY_LIMITS.imageUrl}
          placeholder="https://…"
          onChange={event => update({ imageUrl: event.target.value })}
        />
        {issueText("imageUrl")}
      </div>

      <div className={styles.actions}>
        {generalError && <p className={styles.error} role="alert">{generalError}</p>}
        {onCancel && <Button variant="ghost" onClick={onCancel} disabled={pending}>Cancel</Button>}
        <Button type="submit" variant="primary" loading={pending}>{submitLabel}</Button>
      </div>
    </form>
  );
};

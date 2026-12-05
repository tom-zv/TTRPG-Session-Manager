import { useEffect, useId, useImperativeHandle, useRef, useState, type Ref } from "react";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type {
  PcAbility, PcBuild, PcBuildSave, PcClass, PcClassId, PcModifierInput, PcOrigin, PcRank, PcSheet, PcSkill,
} from "shared/DTO/pcSheets/types.js";
import { calculatePcSheet, PC_LIMITS, PC_SKILL_ABILITIES, validatePcBuild } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { validatePcBuildSave } from "shared/domain/encounters/dnd5e/pcSheetValidation.js";
import { ABILITY_KEYS, PLAYER_CHARACTER_LIMITS } from "shared/domain/encounters/dnd5e/playerCharacter.js";
import type { WriteIssue } from "shared/domain/writeValidation.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { useUnloadWarning } from "../../sheetEditor/DraftSlot.js";
import { usePcSheetAdapter } from "../adapter.js";
import { OptionLibrary, type PcOptionFilter } from "../features/OptionLibrary.js";
import { catalogOrigin, sameJson } from "../features/buildChanges.js";
import styles from "./PcBuildEditor.module.css";

type Training = keyof PcBuild["training"];
const TRAINING: Record<Training, string> = { armor: "Armor", weapons: "Weapons", tools: "Tools", languages: "Languages" };

const ABILITIES: Record<PcAbility, string> = {
  str: "Strength", dex: "Dexterity", con: "Constitution", int: "Intelligence", wis: "Wisdom", cha: "Charisma",
};

const SKILLS = Object.keys(PC_SKILL_ABILITIES) as PcSkill[];
const RANKS: Record<PcRank, string> = { none: "None", half: "Half", proficient: "Proficient", expertise: "Expertise" };
const titleCase = (name: string) => name[0].toUpperCase() + name.slice(1);
const signed = (value: number) => value >= 0 ? `+${value}` : String(value);

type BuildFields = Pick<PcBuild, "startingClassId" | "species" | "lineage" | "background" | "advancement" | "progressionNotes" | "skills" | "saves"> & {
  classes: (Omit<PcClass, "level"> & { level: string })[];
  abilityScores: Record<PcAbility, string>;
  training: Record<Training, string>;
};

function readBuildFields(sheet: PcSheet): BuildFields {
  const { build, calculated, entity } = sheet;
  const modifierFields = <K extends string>(
    keys: readonly K[], inputs: Partial<Record<K, PcModifierInput>>, totals: Record<K, { override?: number | string }>,
  ) => Object.fromEntries(keys.flatMap(key => {
    const input = inputs[key];
    const override = totals[key].override;
    if (input?.totalOverride === undefined && override !== undefined) return [[key, { ...input, totalOverride: override }]];
    return input === undefined ? [] : [[key, input]];
  }));
  return {
    classes: build.classes.map(entry => ({ ...entry, level: String(entry.level) })),
    startingClassId: build.startingClassId,
    species: build.species,
    lineage: build.lineage,
    background: build.background,
    advancement: build.advancement,
    progressionNotes: build.progressionNotes,
    abilityScores: Object.fromEntries(ABILITY_KEYS.map(key => [key, String(entity.abilityScores[key])])) as BuildFields["abilityScores"],
    training: Object.fromEntries((Object.keys(TRAINING) as Training[]).map(key => [key, build.training[key].join("\n")])) as BuildFields["training"],
    skills: modifierFields(SKILLS, build.skills, calculated.skills),
    saves: modifierFields(ABILITY_KEYS, build.saves, calculated.saves),
  };
}

function mergeConflict(base: BuildFields, local: BuildFields, latest: BuildFields) {
  const overlap: string[] = [];
  const adopt = <T,>(label: string, previous: T, edited: T, current: T): T => {
    if (sameJson(previous, edited)) return current;
    if (!sameJson(previous, current) && !sameJson(edited, current)) overlap.push(label);
    return edited;
  };
  const pick = <K extends keyof BuildFields>(key: K, label: string) => adopt(label, base[key], local[key], latest[key]);
  const mergeEntries = <K extends string, T extends Partial<Record<K, unknown>>>(
    keys: readonly K[], label: (key: K) => string, previous: T, edited: T, current: T,
  ) => Object.fromEntries(keys.map(key => [key, adopt(label(key), previous[key], edited[key], current[key])])) as T;

  const fields: BuildFields = {
    classes: pick("classes", "Classes and levels"),
    startingClassId: pick("startingClassId", "Starting class"),
    species: pick("species", "Species"),
    lineage: pick("lineage", "Lineage"),
    background: pick("background", "Background"),
    advancement: pick("advancement", "Advancement"),
    progressionNotes: pick("progressionNotes", "Progression notes"),
    abilityScores: mergeEntries(ABILITY_KEYS, key => ABILITIES[key], base.abilityScores, local.abilityScores, latest.abilityScores),
    training: mergeEntries(Object.keys(TRAINING) as Training[], key => TRAINING[key], base.training, local.training, latest.training),
    skills: mergeEntries(SKILLS, titleCase, base.skills, local.skills, latest.skills),
    saves: mergeEntries(ABILITY_KEYS, key => `${ABILITIES[key]} save`, base.saves, local.saves, latest.saves),
  };
  return { fields, overlap };
}

function buildChange(base: PcSheet, fields: BuildFields): PcBuildSave {
  const { classes, abilityScores, training, ...build } = fields;
  return {
    expectedRevision: base.revisions.build,
    build: {
      ...base.build,
      ...build,
      classes: classes.map(entry => ({ ...entry, level: Number(entry.level) })),
      training: Object.fromEntries((Object.keys(TRAINING) as Training[]).map(key =>
        [key, training[key].split("\n").map(value => value.trim()).filter(Boolean)],
      )) as PcBuild["training"],
    },
    entity: {
      abilityScores: Object.fromEntries(ABILITY_KEYS.map(key =>
        [key, abilityScores[key].trim() ? Number(abilityScores[key]) : NaN],
      )) as PcSheet["entity"]["abilityScores"],
    },
  };
}

type Picker = { label: string; filter: PcOptionFilter; onPick: (option: PcCatalogOptionDetail) => void };
type Draft = { base: PcSheet; fields: BuildFields };

function OriginField({ label, origin, onPick, onClear }: {
  label: string;
  origin?: PcOrigin;
  onPick: () => void;
  onClear: () => void;
}) {
  return (
    <div className={styles.origin}>
      <span>{label}</span>
      <strong>{origin?.name ?? "None selected"}</strong>
      <div className={styles.actions}>
        <Button size="sm" onClick={onPick}>Choose {label.toLowerCase()}</Button>
        {origin && <Button size="sm" variant="ghost" onClick={onClear}>Clear {label.toLowerCase()}</Button>}
      </div>
    </div>
  );
}

function ModifierField({ label, input, onChange }: {
  label: string;
  input?: PcModifierInput;
  onChange: (input: PcModifierInput) => void;
}) {
  const hasOverride = input?.totalOverride != null;
  return (
    <fieldset className={styles.modifier}>
      <legend>{label}</legend>
      <label>
        Proficiency
        <select value={input?.rank ?? ""} onChange={event => onChange({ ...input, rank: (event.target.value || undefined) as PcRank | undefined })}>
          <option value="">Default</option>
          {Object.entries(RANKS).map(([rank, name]) => <option key={rank} value={rank}>{name}</option>)}
        </select>
      </label>
      <label>
        Manual adjustment
        <input type="number" min={-PC_LIMITS.combatBonus} max={PC_LIMITS.combatBonus}
          value={input?.adjustment ?? 0} onChange={event => onChange({ ...input, adjustment: Number(event.target.value) })} />
      </label>
      {hasOverride ? (
        <label>
          Total override
          <input maxLength={PC_LIMITS.label} value={input.totalOverride ?? ""}
            onChange={event => onChange({ ...input, totalOverride: event.target.value })} />
        </label>
      ) : <span className={styles.muted}>Derived total</span>}
      {hasOverride
        ? <Button size="sm" onClick={() => onChange({ ...input, totalOverride: null })}>Derive</Button>
        : <Button size="sm" onClick={() => onChange({ ...input, totalOverride: 0 })}>Override total</Button>}
    </fieldset>
  );
}

export type BuildLeaveGuard = Ref<() => boolean>;

/** One revisioned draft. Changes from the watch appear immediately on a clean form. */
export function PcBuildEditor({ onClose, leaveGuard, onGuardedChange }: {
  onClose: () => void;
  leaveGuard?: BuildLeaveGuard;
  /** Whether leaving now needs `leaveGuard` (unsaved changes or a save in flight); false once unmounted. */
  onGuardedChange?: (guarded: boolean) => void;
}) {
  const { sheet, context, saveBuild, refresh } = usePcSheetAdapter();
  const titleId = useId();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [picker, setPicker] = useState<Picker | null>(null);
  const [pending, setPending] = useState(false);
  const saving = useRef(false);
  const [issues, setIssues] = useState<WriteIssue[]>([]);
  const [message, setMessage] = useState<{ text: string; failed?: boolean; alert?: boolean }>();
  const [overlap, setOverlap] = useState<string[]>([]);
  const base = draft?.base ?? sheet;
  const baseline = readBuildFields(base);
  const fields = draft?.fields ?? baseline;
  const dirty = !!draft && !sameJson(baseline, fields);
  const serverChanged = dirty && sheet.revisions.build !== base.revisions.build;
  const canLeave = () => !saving.current && (!dirty || window.confirm("Discard unsaved build changes?"));
  useImperativeHandle(leaveGuard, () => canLeave);
  useUnloadWarning(dirty || pending, () => dirty || saving.current);
  const guarded = dirty || pending;
  useEffect(() => {
    onGuardedChange?.(guarded);
  }, [onGuardedChange, guarded]);
  useEffect(() => () => onGuardedChange?.(false), [onGuardedChange]);

  const edit = (patch: Partial<BuildFields>) => {
    const next = { ...fields, ...patch };
    setDraft(sameJson(next, baseline) ? null : { base, fields: next });
    setIssues([]);
  };

  const editClass = (id: PcClassId, patch: Partial<BuildFields["classes"][number]>) => {
    edit({ classes: fields.classes.map(entry => entry.id === id ? { ...entry, ...patch } : entry) });
  };
  const moveClass = (index: number, direction: -1 | 1) => {
    const classes = [...fields.classes];
    const next = index + direction;
    [classes[index], classes[next]] = [classes[next], classes[index]];
    edit({ classes });
  };
  const addClass = (option: PcCatalogOptionDetail) => {
    const faces = option.metadata.hitDie?.faces;
    const hitDie = faces === 6 || faces === 8 || faces === 10 || faces === 12 ? faces : 8;
    const id = (crypto.randomUUID?.() ?? `class-${Date.now()}-${Math.random().toString(36).slice(2)}`) as PcClassId;
    edit({
      classes: [...fields.classes, { id, origin: catalogOrigin(option), level: "1", hitDie }],
      startingClassId: fields.startingClassId ?? id,
    });
  };

  const change = buildChange(base, fields);
  const preview = calculatePcSheet(
    { ...base.entity, ...change.entity }, change.build, sheet.play, sheet.inventory.items,
  );
  const slots = preview.pools.filter(pool => pool.kind === "slot" || pool.kind === "pact");

  const save = async () => {
    if (saving.current || !context.capabilities.editBuild || !dirty || message?.failed) return;
    const decoded = validatePcBuildSave(change);
    const invalid = decoded.ok
      ? validatePcBuild(decoded.value.build).map(issue => ({ path: issue.field, message: issue.message }))
      : decoded.issues;
    setIssues(invalid);
    setOverlap([]);
    setMessage(undefined);
    if (!decoded.ok || invalid.length) return;

    saving.current = true;
    setPending(true);
    try {
      const outcome = await saveBuild(decoded.value);
      switch (outcome.kind) {
        case "ok":
          setDraft(null);
          setMessage({ text: "Build saved." });
          break;
        case "conflict": {
          const current = outcome.sheet;
          const merged = mergeConflict(baseline, fields, readBuildFields(current));
          setDraft({ base: current, fields: merged.fields });
          setOverlap(merged.overlap);
          setMessage({ text: "The build changed elsewhere. Your edits are kept and other fields show the current build.", alert: true });
          break;
        }
        case "invalid":
          setIssues(outcome.issues);
          break;
        case "failed":
          setMessage({ text: outcome.message, failed: true, alert: true });
          break;
        case "unavailable":
          setMessage({ text: "This character is not available to you.", alert: true });
          break;
      }
    } finally {
      saving.current = false;
      setPending(false);
    }
  };

  const retry = async () => {
    if (saving.current) return;
    saving.current = true;
    setPending(true);
    try {
      await refresh();
      setMessage({ text: "Sheet refreshed. Review your changes before saving again." });
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : "Could not refresh the sheet.", failed: true, alert: true });
    } finally {
      saving.current = false;
      setPending(false);
    }
  };

  return (
    <>
      <form className={styles.editor} aria-labelledby={titleId} onSubmit={event => { event.preventDefault(); void save(); }}>
        <h2 id={titleId}>Edit build</h2>
        <p className={styles.muted}>{sheet.entity.name}</p>
        <fieldset className={styles.formFields} disabled={pending}>
          <section aria-label="Classes">
            <h3>Classes</h3>
            <label>
              Starting class
              <select value={fields.startingClassId ?? ""} onChange={event => edit({ startingClassId: (event.target.value || undefined) as PcClassId | undefined })}>
                <option value="">Choose starting class</option>
                {fields.classes.map(entry => <option key={entry.id} value={entry.id}>{entry.origin.name}</option>)}
              </select>
            </label>
            <ol className={styles.classes}>
              {fields.classes.map((entry, index) => (
                <li key={entry.id} className={styles.classRow}>
                  <strong>{entry.origin.name}</strong>
                  <div className={styles.grid}>
                    <label>
                      {entry.origin.name} level
                      <input type="number" min={1} max={PC_LIMITS.level} value={entry.level}
                        onChange={event => editClass(entry.id, { level: event.target.value })} />
                    </label>
                    <label>
                      {entry.origin.name} hit die
                      <select value={entry.hitDie} onChange={event => editClass(entry.id, { hitDie: Number(event.target.value) as PcClass["hitDie"] })}>
                        {[6, 8, 10, 12].map(faces => <option key={faces} value={faces}>d{faces}</option>)}
                      </select>
                    </label>
                  </div>
                  <OriginField
                    label={`${entry.origin.name} subclass`}
                    origin={entry.subclass}
                    onPick={() => setPicker({
                      label: `Choose ${entry.origin.name} subclass`,
                      filter: { kind: "subclass", parentId: entry.origin.catalogId },
                      onPick: option => editClass(entry.id, { subclass: catalogOrigin(option) }),
                    })}
                    onClear={() => editClass(entry.id, { subclass: undefined })}
                  />
                  <div className={styles.actions}>
                    <Button size="sm" disabled={index === 0} onClick={() => moveClass(index, -1)}>Move {entry.origin.name} up</Button>
                    <Button size="sm" disabled={index === fields.classes.length - 1} onClick={() => moveClass(index, 1)}>Move {entry.origin.name} down</Button>
                    <Button size="sm" variant="ghost" onClick={() => edit({
                      classes: fields.classes.filter(value => value.id !== entry.id),
                      startingClassId: fields.startingClassId === entry.id ? fields.classes.find(value => value.id !== entry.id)?.id : fields.startingClassId,
                    })}>Remove {entry.origin.name}</Button>
                  </div>
                </li>
              ))}
            </ol>
            <Button onClick={() => setPicker({ label: "Add class", filter: { kind: "class" }, onPick: addClass })}>Add class</Button>
          </section>

          <section aria-label="Origins and advancement">
            <h3>Origins and advancement</h3>
            <div className={styles.grid}>
              <OriginField label="Species" origin={fields.species} onClear={() => edit({ species: undefined, lineage: undefined })}
                onPick={() => setPicker({
                  label: "Choose species", filter: { kind: "species" },
                  onPick: option => edit({ species: catalogOrigin(option), lineage: undefined }),
                })} />
              <OriginField label="Background" origin={fields.background} onClear={() => edit({ background: undefined })}
                onPick={() => setPicker({
                  label: "Choose background", filter: { kind: "background" },
                  onPick: option => edit({ background: catalogOrigin(option) }),
                })} />
              <label>
                Lineage
                <input value={fields.lineage ?? ""} maxLength={PC_LIMITS.label}
                  onChange={event => edit({ lineage: event.target.value || undefined })} />
              </label>
              {fields.species?.catalogId !== undefined && <Button onClick={() => setPicker({
                label: "Choose lineage", filter: { kind: "lineage", parentId: fields.species?.catalogId },
                onPick: option => edit({ lineage: option.name }),
              })}>Choose lineage</Button>}
              <label>
                Advancement method
                <select value={fields.advancement} onChange={event => edit({ advancement: event.target.value === "xp" ? "xp" : "milestone" })}>
                  <option value="milestone">Milestones</option>
                  <option value="xp">XP</option>
                </select>
              </label>
            </div>
            <label>
              Progression notes
              <textarea value={fields.progressionNotes ?? ""} maxLength={PC_LIMITS.text}
                onChange={event => edit({ progressionNotes: event.target.value || undefined })} />
            </label>
          </section>

          <section aria-label="Manual ability score adjustments">
            <h3>Ability scores</h3>
            <p className={styles.muted}>Enter each final score, including manual adjustments.</p>
            <div className={styles.grid}>
              {ABILITY_KEYS.map(key => (
                <label key={key}>
                  {ABILITIES[key]} score
                  <input type="number" min={PLAYER_CHARACTER_LIMITS.abilityScore[0]} max={PLAYER_CHARACTER_LIMITS.abilityScore[1]}
                    value={fields.abilityScores[key]} onChange={event => edit({ abilityScores: { ...fields.abilityScores, [key]: event.target.value } })} />
                  {fields.abilityScores[key].trim() && fields.abilityScores[key] !== baseline.abilityScores[key] && (
                    <small>Manual adjustment {signed(Number(fields.abilityScores[key]) - Number(baseline.abilityScores[key]))}</small>
                  )}
                </label>
              ))}
            </div>
          </section>

          <section aria-label="Training and languages">
            <h3>Training and languages</h3>
            <p className={styles.muted}>Enter one proficiency or language per line.</p>
            <div className={styles.grid}>
              {(Object.keys(TRAINING) as Training[]).map(key => (
                <label key={key}>
                  {TRAINING[key]}
                  <textarea value={fields.training[key]} onChange={event => edit({ training: { ...fields.training, [key]: event.target.value } })} />
                </label>
              ))}
            </div>
          </section>

          <details>
            <summary>Skill overrides</summary>
            <div className={styles.modifiers}>
              {SKILLS.map(key => <ModifierField key={key} label={titleCase(key)} input={fields.skills[key]}
                onChange={input => edit({ skills: { ...fields.skills, [key]: input } })} />)}
            </div>
          </details>
          <details>
            <summary>Saving throw overrides</summary>
            <div className={styles.modifiers}>
              {ABILITY_KEYS.map(key => <ModifierField key={key} label={`${ABILITIES[key]} save`} input={fields.saves[key]}
                onChange={input => edit({ saves: { ...fields.saves, [key]: input } })} />)}
            </div>
          </details>
        </fieldset>

        <section className={styles.preview} aria-label="Build preview">
          <h3>Build preview</h3>
          <ul>
            <li>Level {preview.level}</li>
            <li>Proficiency bonus {signed(preview.proficiency)}</li>
            <li>Maximum HP {sheet.vitals.maxHp}</li>
            {slots.map(pool => <li key={pool.id}>{pool.label} · {pool.capacity} {pool.capacity === 1 ? "slot" : "slots"}</li>)}
          </ul>
        </section>
        {serverChanged && <p role="status">The server has a newer build. Your unsaved changes are still here.</p>}
        {message && <p role={message.alert ? "alert" : "status"}>{message.text}</p>}
        {overlap.length > 0 && <p>Changed on both sides: {overlap.join(", ")}.</p>}
        {issues.length > 0 && (
          <ul className={styles.errors} role="alert">
            {issues.map(({ path, message: issue }) => <li key={`${path}:${issue}`}>{path ? `${path}: ` : ""}{issue}</li>)}
          </ul>
        )}
        <div className={styles.actions}>
          <Button disabled={pending} onClick={() => { if (canLeave()) onClose(); }}>{dirty ? "Cancel" : "Close"}</Button>
          {message?.failed
            ? <Button disabled={pending} onClick={() => void retry()}>Retry</Button>
            : <Button type="submit" variant="primary" disabled={pending || !dirty || !context.capabilities.editBuild}>{pending ? "Saving…" : "Save"}</Button>}
        </div>
      </form>
      {picker && (
        <Dialog isOpen title={picker.label} onClose={() => setPicker(null)}>
          <OptionLibrary mode="library" layout="compact" filter={picker.filter}
            onPick={option => { picker.onPick(option); setPicker(null); }} />
        </Dialog>
      )}
    </>
  );
}

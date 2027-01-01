import { useId, useState, type ReactNode } from "react";
import type { PcCatalogKind, PcCatalogOptionSummary } from "shared/DTO/pcCatalog/types.js";
import { Button } from "src/components/Button/Button.js";
import { jsonDragType } from "src/utils/dragPayload.js";
import { useDragSource } from "src/hooks/useDragSource.js";
import { useDropTarget } from "src/hooks/useDropTarget.js";
import { CATALOG_KIND_LABELS } from "../../pcSheet/features/buildChanges.js";
import { OptionPicker } from "../../pcSheet/features/OptionAuthoringForm.js";
import { fail } from "../../sheetEditor/fieldSpec.js";
import { LiveSpecField, LiveToggle } from "../../sheetEditor/live/LiveField.js";
import { addFeature, classTable, moveFeature, PREVIEW_MODIFIER, removeFeature, slotlessPreparedLevel, stepFeature, type ClassTableColumns, type ClassTableFeature, type ClassTableRow } from "./classTableModel.js";
import { InlineFeatureForm, type NewFeature } from "./InlineFeatureForm.js";
import { parseWhole, referenceLens, withField, type OptionField } from "./model/optionFields.js";
import { TABLE_LEVELS } from "./model/progressionTable.js";
import { linkName, useOptionEdit, useOptionLinks } from "./OptionEditContext.js";
import styles from "./ClassTable.module.css";

const FEATURE_DRAG = jsonDragType("application/x-ttrpg-class-table-feature",
  (key): key is string => typeof key === "string" && key.length > 0);
const ORDINALS = ["1st", "2nd", "3rd", "4th", "5th", "6th", "7th", "8th", "9th"];

/**
 * Creating a feature inline: the feature is written first, then this option with the new link. A
 * failed second write leaves the feature in the catalog and its link in the draft.
 */
export type InlineCreation = {
  /** Writes the new feature; resolves with it, or with why it was not created. */
  create: (feature: NewFeature) => Promise<{ ok: true; option: PcCatalogOptionSummary } | { ok: false; message: string }>;
  /** Adds the created feature at a level, last in it, to the draft as it is now. */
  link: (option: PcCatalogOptionSummary, level: number) => void;
  /** Saves this option, keeping the editor open; resolves with why it did not save, or null. */
  save: (explicit: boolean) => Promise<string | null>;
};

type Created = { name: string; level: number; saving: boolean; error?: string };

/** A level's features, which another feature can be dropped on. */
function FeatureCell({ level, children }: { level: number; children: ReactNode }) {
  const edit = useOptionEdit();
  const { dropAreaProps } = useDropTarget({
    acceptedTypes: [FEATURE_DRAG],
    onDrop: key => {
      if (edit.claim()) edit.commit({ references: moveFeature(edit.draft.references, key, level) });
    },
  });
  return (
    <td {...dropAreaProps} className={`${styles.features} ${dropAreaProps.className}`} data-level={level}>
      {children}
    </td>
  );
}

/** A level field that moves the feature: it goes last in its new level. */
const levelField = (key: string, name: string): OptionField => ({
  id: `references[${key}].level`,
  label: `${name} level`,
  inputMode: "numeric",
  read: (draft, modes) => String(referenceLens(key).get(draft, modes)?.level ?? ""),
  parse: (text, draft, modes) => {
    const reference = referenceLens(key).get(draft, modes);
    if (!reference) return fail("This entry was removed.");
    const level = parseWhole(text.trim(), 1, TABLE_LEVELS);
    if (typeof level !== "number") return fail(level.error);
    return { ok: true, patch: { references: level === reference.level ? draft.references : moveFeature(draft.references, key, level) } };
  },
});

function FeatureEntry({ feature, level, kind, first, last }: { feature: ClassTableFeature; level: number; kind: PcCatalogKind; first: boolean; last: boolean }) {
  const edit = useOptionEdit();
  const { links } = useOptionLinks();
  const name = linkName(links, feature.optionId);
  const { handleDragStart, handleDragEnd } = useDragSource({ type: FEATURE_DRAG });
  const { dropAreaProps } = useDropTarget({
    acceptedTypes: [FEATURE_DRAG],
    onDrop: key => {
      if (key !== feature.key && edit.claim()) edit.commit({ references: moveFeature(edit.draft.references, key, level, feature.key) });
    },
  });
  const change = (references: typeof edit.draft.references) => {
    if (edit.claim()) edit.commit({ references });
  };
  const lens = referenceLens(feature.key);
  return (
    <li
      {...dropAreaProps}
      className={`${styles.feature} ${dropAreaProps.className}`}
      draggable
      onDragStart={event => handleDragStart(event, feature.key)}
      onDragEnd={handleDragEnd}
    >
      <span className={styles.grip} aria-hidden="true">⠿</span>
      <span className={styles.featureName}>{name}</span>
      <LiveSpecField spec={levelField(feature.key, name)} className={styles.level} />
      {kind === "class" && (
        <LiveToggle
          id={`references[${feature.key}].grantsSubclass`}
          label={`${name} grants the subclass`}
          text="subclass"
          pressed={feature.grantsSubclass}
          onToggle={on => {
            const reference = lens.get(edit.draft, edit.modes);
            return reference ? edit.commit(lens.set(withField(reference, "grantsSubclass", on || undefined), edit.draft, edit.modes)) : "This entry was removed.";
          }}
        />
      )}
      <span className={styles.featureActions}>
        <Button size="sm" variant="ghost" aria-label={`Move ${name} up`} disabled={first} onClick={() => change(stepFeature(edit.draft.references, feature.key, -1))}>↑</Button>
        <Button size="sm" variant="ghost" aria-label={`Move ${name} down`} disabled={last} onClick={() => change(stepFeature(edit.draft.references, feature.key, 1))}>↓</Button>
        <Button size="sm" variant="danger-ghost" aria-label={`Remove ${name} from level ${level}`} onClick={() => change(removeFeature(edit.draft.references, feature.key))}>Remove</Button>
      </span>
    </li>
  );
}

const slotText = (row: ClassTableRow, level: number) => (row.slots[level - 1] ?? 0) > 0 ? String(row.slots[level - 1]) : "–";

function ValueCells({ row, columns }: { row: ClassTableRow; columns: ClassTableColumns }) {
  return (
    <>
      {columns.cantrips && <td className={styles.value}>{row.cantrips ?? "–"}</td>}
      {columns.spells && <td className={styles.value}>{row.spells ?? "–"}</td>}
      {Array.from({ length: columns.slotLevels }, (_, index) => <td key={index} className={styles.value}>{slotText(row, index + 1)}</td>)}
      {columns.pact && <td className={styles.value}>{row.pact && row.pact.slots > 0 ? `${row.pact.slots} × ${ORDINALS[row.pact.slotLevel - 1]}` : "–"}</td>}
      {row.resources.map((value, index) => <td key={columns.resources[index].key} className={styles.value}>{value ?? "–"}</td>)}
    </>
  );
}

/**
 * The Class table of a class or subclass: each level's features beside what its rules give there.
 * Features are added from the catalog or created here, moved between levels by dragging or by their
 * level field, and ordered within a level. The computed columns follow the draft's rules.
 */
export function ClassTable({ featureKind, entryLevel, parentName, inline, unsaved }: {
  /** The kind of feature this option lists by level. */
  featureKind: PcCatalogKind;
  /** A subclass: the parent class's subclass level. */
  entryLevel?: number;
  parentName?: string;
  /** Absent while the option is new: a feature can be created once the option exists. */
  inline?: InlineCreation;
  /** Shown instead of "New feature" while there is no `inline`. */
  unsaved?: string;
}) {
  const edit = useOptionEdit();
  const { remember, globalOnly } = useOptionLinks();
  const { draft } = edit;
  const table = classTable(draft, entryLevel);
  const { columns } = table;
  const [addLevel, setAddLevel] = useState("");
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<Created>();
  const levelId = useId();
  const resourceFormula = draft.resources?.some(resource => resource.capacity.kind === "formula" && resource.capacity.ability);
  const formula = resourceFormula || draft.spellcasting?.countFormula !== undefined;

  const saveAgain = async (entry: Created, explicit: boolean) => {
    if (!inline) return;
    setCreated({ ...entry, saving: true, error: undefined });
    const error = await inline.save(explicit);
    // Saved: the editor starts again from the stored option, so this table is gone.
    setCreated(error === null ? undefined : { ...entry, saving: false, error });
  };
  const create = async (feature: NewFeature): Promise<string | undefined> => {
    if (!inline) return "Save this option first.";
    const result = await inline.create(feature);
    if (!result.ok) return result.message;
    inline.link(result.option, feature.level);
    setCreating(false);
    await saveAgain({ name: result.option.name, level: feature.level, saving: true }, false);
    return undefined;
  };

  const subclassNote = draft.kind !== "subclass" || parentName === undefined ? undefined
    : entryLevel === undefined ? `${parentName} has no subclass level set.` : `${parentName} chooses its subclass at level ${entryLevel}.`;
  const slotsFrom = slotlessPreparedLevel(table, draft.spellcasting);
  return (
    <div className={styles.root} role="group" aria-label="Features by level">
      {subclassNote && <p className={styles.hint}>{subclassNote}</p>}
      {slotsFrom !== undefined && (
        <p className={styles.hint}>
          No slots until level {slotsFrom.level}. {slotsFrom.byToggle ? 'Turn on "Slots from level 1", or start' : "Start"} the {columns.spells?.toLowerCase()} table at level {slotsFrom.level}.
        </p>
      )}
      <div className={styles.scroll}>
        <table className={styles.table}>
          <caption className={styles.hint}>
            Values from this option's rules{formula ? `, with +${PREVIEW_MODIFIER} for an ability modifier` : ""}. Drag a feature to another level, or change its level.
          </caption>
          <thead>
            <tr>
              <th scope="col">Level</th>
              <th scope="col"><abbr title="Proficiency bonus">PB</abbr></th>
              <th scope="col">Features</th>
              {columns.cantrips && <th scope="col">Cantrips</th>}
              {columns.spells && <th scope="col">{columns.spells}</th>}
              {Array.from({ length: columns.slotLevels }, (_, index) => <th key={index} scope="col" title={`Level ${index + 1} spell slots`}>{ORDINALS[index]}</th>)}
              {columns.pact && <th scope="col">Pact slots</th>}
              {columns.resources.map(resource => <th key={resource.key} scope="col">{resource.label}</th>)}
            </tr>
          </thead>
          <tbody>
            {table.rows.map(row => (
              <tr key={row.level} className={row.subclass ? styles.subclassRow : undefined}>
                <th scope="row">
                  {row.level}
                  {row.subclass && <span className={styles.subclassMark}>{draft.kind === "subclass" ? "Subclass level" : "Subclass"}</span>}
                </th>
                <td className={styles.value}>+{row.proficiency}</td>
                <FeatureCell level={row.level}>
                  {row.features.length > 0 && (
                    <ul className={styles.featureList} aria-label={`Level ${row.level} features`}>
                      {row.features.map((feature, index) => (
                        <FeatureEntry key={feature.key} feature={feature} level={row.level} kind={draft.kind} first={index === 0} last={index === row.features.length - 1} />
                      ))}
                    </ul>
                  )}
                </FeatureCell>
                <ValueCells row={row} columns={columns} />
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {table.unleveled.length > 0 && (
        <ul className={styles.featureList} aria-label="Features without a level">
          {table.unleveled.map(feature => <FeatureEntry key={feature.key} feature={feature} level={0} kind={draft.kind} first last />)}
        </ul>
      )}
      <div className={styles.add}>
        <label htmlFor={levelId}>Add at level</label>
        <select id={levelId} value={addLevel} onChange={event => setAddLevel(event.target.value)}>
          <option value="">the feature's own</option>
          {Array.from({ length: TABLE_LEVELS }, (_, index) => <option key={index} value={index + 1}>{index + 1}</option>)}
        </select>
        <OptionPicker key={featureKind} label="Feature" kinds={[featureKind]} value={undefined} globalOnly={globalOnly} onChange={option => {
          if (!option || !edit.claim()) return;
          remember(option);
          edit.commit({ references: addFeature(edit.draft.references, option.id, Number(addLevel) || option.level || 1) });
        }} />
        {inline
          ? !creating && <Button size="sm" onClick={() => setCreating(true)}>New {CATALOG_KIND_LABELS[featureKind].toLowerCase()}…</Button>
          : <p className={styles.hint}>{unsaved}</p>}
      </div>
      {creating && (
        <InlineFeatureForm
          kindLabel={CATALOG_KIND_LABELS[featureKind]}
          initialLevel={Number(addLevel) || 1}
          onSubmit={create}
          onCancel={() => setCreating(false)}
        />
      )}
      {created && (
        <div className={styles.created} role={created.error ? "alert" : "status"}>
          {created.saving
            ? <p>Created “{created.name}”. Saving {draft.name || "this option"}…</p>
            : (
              <>
                <p>
                  “{created.name}” was created and is in the table at level {created.level}, but {draft.name || "this option"} was not saved: {created.error}
                </p>
                <Button size="sm" onClick={() => void saveAgain(created, true)}>Retry save</Button>
              </>
            )}
        </div>
      )}
    </div>
  );
}

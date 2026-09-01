import { useState } from "react";
import { PC_CATALOG_KINDS, type PcCatalogKind, type PcCatalogReferenceInput } from "shared/DTO/pcCatalog/types.js";
import { Button } from "src/components/Button/Button.js";
import { OptionPicker, PARENT_KINDS } from "../../pcSheet/features/OptionAuthoringForm.js";
import { LiveSpecField } from "../../sheetEditor/live/LiveField.js";
import { numberField, referenceKeys, referenceLens } from "./model/optionFields.js";
import { Group } from "./EditorParts.js";
import { linkName, useOptionEdit, useOptionLinks } from "./OptionEditContext.js";
import styles from "./OptionEditor.module.css";

/** The class, species or other option this one belongs to. A stored parent this view cannot show is kept until cleared. */
export function ParentField() {
  const edit = useOptionEdit();
  const { links, remember, globalOnly } = useOptionLinks();
  const kinds = PARENT_KINDS[edit.draft.kind];
  const { parentId } = edit.draft;
  if (!kinds) return null;
  return (
    <Group legend="Belongs to">
      {parentId !== undefined ? (
        <div className={styles.inlineRow}>
          <span>{linkName(links, parentId)}{!links[parentId] && <span className={styles.hint}> (stored link, not shown in this view)</span>}</span>
          <Button size="sm" onClick={() => { if (edit.claim()) edit.commit({ parentId: undefined }); }}>Clear parent</Button>
        </div>
      ) : (
        <OptionPicker key={edit.draft.kind} label="Parent" kinds={kinds} value={undefined} globalOnly={globalOnly} onChange={option => {
          if (!option || !edit.claim()) return;
          remember(option);
          edit.commit({ parentId: option.id });
        }} />
      )}
    </Group>
  );
}

type LinkRelation = Exclude<PcCatalogReferenceInput["relation"], "progression">;
const RELATION_LABELS: Record<LinkRelation, string> = { feature: "Feature", grant: "Granted", variant: "Variant", mention: "Mentioned" };

function LinkRows({ relations, label }: { relations: readonly LinkRelation[]; label: string }) {
  const edit = useOptionEdit();
  const { links } = useOptionLinks();
  const { references } = edit.draft;
  const keys = referenceKeys(references);
  const rows = references.flatMap((reference, index) => reference.relation !== "progression" && relations.includes(reference.relation)
    ? [{ reference: { ...reference, relation: reference.relation }, key: keys[index], index }] : []);
  if (rows.length === 0) return <p className={styles.hint}>None listed.</p>;
  return (
    <ul className={styles.links} aria-label={label}>
      {rows.map(({ reference, key, index }) => {
        const name = linkName(links, reference.optionId);
        const lens = referenceLens(key);
        return (
          <li key={key}>
            <span className={styles.hint}>{RELATION_LABELS[reference.relation]}: </span>
            {name}
            {(reference.relation === "feature" || reference.relation === "grant") && (
              <> · level <LiveSpecField spec={numberField(lens, "level", { id: `references[${key}].level`, label: `${name} level`, placeholder: "any" }, { min: 1, max: 20 })} /></>
            )}{" "}
            {/* A variant is owned by the option that names this one as its parent. */}
            {reference.relation !== "variant" && (
              <Button size="sm" variant="danger-ghost" aria-label={`Remove link ${name}`} onClick={() => {
                if (edit.claim()) edit.commit({ references: references.filter((_, position) => position !== index) });
              }}>Remove</Button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

const FEATURE_KINDS: readonly PcCatalogKind[] = ["classFeature", "subclassFeature", "optionalFeature"];

/** Links a picked option. */
function LinkPicker({ relation, label, kinds }: { relation: "feature" | "grant"; label: string; kinds: readonly PcCatalogKind[] }) {
  const edit = useOptionEdit();
  const { remember, globalOnly } = useOptionLinks();
  return (
    <OptionPicker key={kinds.join()} label={label} kinds={kinds} value={undefined} globalOnly={globalOnly} onChange={option => {
      if (!option || !edit.claim()) return;
      remember(option);
      edit.commit({ references: [...edit.draft.references, { relation, optionId: option.id }] });
    }} />
  );
}

/** Links to other options: what the option gives. A class's or subclass's features by level are in its Class table. */
export function LinkFields() {
  const [adding, setAdding] = useState<"feature" | "grant">();
  return (
    <>
      <Group legend="Linked options">
        <LinkRows relations={["feature", "grant", "variant", "mention"]} label="Linked options" />
        {adding && (
          <div className={styles.picker}>
            <LinkPicker relation={adding} label={adding === "grant" ? "Granted option" : "Linked feature"} kinds={adding === "grant" ? PC_CATALOG_KINDS : FEATURE_KINDS} />
            <Button size="sm" onClick={() => setAdding(undefined)}>Done</Button>
          </div>
        )}
        {!adding && (
          <span className={styles.entryActions}>
            <Button size="sm" onClick={() => setAdding("grant")}>Add granted option</Button>
            <Button size="sm" onClick={() => setAdding("feature")}>Add linked feature</Button>
          </span>
        )}
      </Group>
    </>
  );
}

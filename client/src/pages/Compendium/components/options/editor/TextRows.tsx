import { useRef } from "react";
import { Button } from "src/components/Button/Button.js";
import { PC_CATALOG_LIMITS } from "shared/DTO/pcCatalog/validation.js";
import { LiveSpecField, RemoveLiveEntry, useLiveTarget } from "../../sheetEditor/live/LiveField.js";
import { LiveSourceText } from "../../sheetEditor/live/LiveSourceText.js";
import type { OptionDraft, OptionModes } from "./model/optionDraft.js";
import { addRow, moveRow, removeRow, rowLens, textField, withField } from "./model/optionFields.js";
import { Group, LinkedOptionList } from "./EditorParts.js";
import { useOptionEdit } from "./OptionEditContext.js";
import styles from "./OptionEditor.module.css";

/** The option's text sections or its prerequisites: rich text, an optional title, order and the options each needs. */
export function TextRows({ list, legend, noun }: { list: "sections" | "prerequisites"; legend: string; /** "Section" or "Prerequisite". */ noun: string }) {
  const edit = useOptionEdit();
  const rows = edit.draft[list] ?? [];
  const keys = edit.modes[list];
  const lower = noun.toLowerCase();
  const change = ({ patch, modes }: { patch: Partial<OptionDraft>; modes: Partial<OptionModes> }) => edit.commit(patch, modes);
  return (
    <Group legend={legend}>
      {list === "prerequisites" && <p className={styles.hint}>Shown to players as guidance. Nothing enforces it.</p>}
      {rows.map((row, index) => {
        const key = keys[index];
        const lens = rowLens(list, key);
        const id = `${list}[${key}]`;
        const place = `${noun} ${index + 1}`;
        return (
          <div key={key} className={styles.entry} role="group" aria-label={place}>
            <div className={styles.entryHead}>
              <strong><LiveSpecField spec={textField(lens, "title", { id: `${id}.title`, label: `${place} title`, placeholder: "No title" })} /></strong>
              <span className={styles.entryActions}>
                <Button size="sm" variant="ghost" iconOnly aria-label={`Move ${lower} ${index + 1} up`} disabled={index === 0} onClick={() => { if (edit.claim()) change(moveRow(list, key, -1, edit.draft, edit.modes)); }}>↑</Button>
                <Button size="sm" variant="ghost" iconOnly aria-label={`Move ${lower} ${index + 1} down`} disabled={index === rows.length - 1} onClick={() => { if (edit.claim()) change(moveRow(list, key, 1, edit.draft, edit.modes)); }}>↓</Button>
                <RemoveLiveEntry label={`Remove ${lower} ${index + 1}`} onRemove={() => change(removeRow(list, key, edit.draft, edit.modes))} focusId={list} />
              </span>
            </div>
            <LiveSourceText<OptionDraft, OptionModes>
              id={`${id}.text`}
              label={`${place} text`}
              placeholder="Write the text. Type { to link a spell or item."
              read={(draft, modes) => lens.get(draft, modes)?.text}
              parse={(text, draft, modes) => {
                const value = lens.get(draft, modes);
                if (!value) return { ok: false, message: "This text was removed." };
                return text.length > PC_CATALOG_LIMITS.text
                  ? { ok: false, message: `Use at most ${PC_CATALOG_LIMITS.text} characters.` }
                  : { ok: true, patch: lens.set({ ...value, text }, draft, modes) };
              }}
            />
            <details className={styles.guards} open={(row.requiresOptionIds?.length ?? 0) > 0 || undefined}>
              <summary>Shown only with…</summary>
              <p className={styles.hint}>Readers who cannot see every option listed here do not get this text.</p>
              <LinkedOptionList
                label={`Options ${lower} ${index + 1} needs`}
                noun="needed option"
                ids={row.requiresOptionIds ?? []}
                onChange={ids => edit.commit(lens.set(withField(row, "requiresOptionIds", ids.length > 0 ? ids : undefined), edit.draft, edit.modes))}
              />
              {row.requiresPendingKeys && <p className={styles.hint}>{row.requiresPendingKeys.length} more not imported yet (kept).</p>}
            </details>
          </div>
        );
      })}
      <AddRowButton
        id={list}
        label={`Add ${lower}`}
        onAdd={() => {
          const added = addRow(list, { text: "" }, edit.draft, edit.modes);
          change(added);
          edit.requestLiveFocus(`${list}[${added.key}].text`);
        }}
      />
    </Group>
  );
}

/** An add button that issue jumps and removals can focus. */
export function AddRowButton({ id, label, onAdd }: { id: string; label: string; onAdd: () => void }) {
  const edit = useOptionEdit();
  const ref = useRef<HTMLButtonElement>(null);
  useLiveTarget([id], ref);
  return <Button ref={ref} size="sm" onClick={() => { if (edit.claim()) onAdd(); }}>{label}</Button>;
}

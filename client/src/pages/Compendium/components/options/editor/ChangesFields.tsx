import { asDraft, remember, startChange } from "shared/domain/dnd5e/changeForm.js";
import { statChangeIssues, statChangeTexts, validOwnChange, type OwnChange } from "shared/domain/dnd5e/statChange.js";
import { ChangeFields } from "../../changes/ChangeFields.js";
import { EditTarget } from "../../sheetEditor/EditTarget.js";
import { PopoverForm } from "../../sheetEditor/PopoverForm.js";
import { useEditorState } from "../../sheetEditor/SheetEditContext.js";
import { RemoveLiveEntry } from "../../sheetEditor/live/LiveField.js";
import { Group } from "./EditorParts.js";
import { optionHost } from "./model/changeHosts.js";
import type { OptionDraft } from "./model/optionDraft.js";
import { useOptionEdit } from "./OptionEditContext.js";
import styles from "./OptionEditor.module.css";

type Entry = NonNullable<OptionDraft["changes"]>[number];

/** The answer that a change belongs to, by its names. */
function answerText({ branch }: Entry, { groups = [] }: OptionDraft): string | undefined {
  const group = branch && groups.find(({ id }) => id === branch.groupId);
  return branch && (group?.alternatives.find(({ id }) => id === branch.alternativeId)?.label ?? branch.alternativeId);
}

/** One row, checked when it is done. The answer that it belongs to stays with it. */
function ChangeEditor({ index }: { index?: number }) {
  const edit = useOptionEdit(), host = optionHost("ownFeature", edit.draft.kind);
  const existing = index === undefined ? undefined : edit.draft.changes?.[index];
  const [{ row, memory }, setForm] = useEditorState("change.form", () => {
    const row = existing ? asDraft(existing.row) : startChange(host.targets[0], host);
    return { row, memory: remember(row, existing ? undefined : true) };
  });
  const [damageToo, setDamageToo] = useEditorState("change.damageToo", false);
  const [checked, setChecked] = useEditorState("change.checked", false);
  const issues = checked ? statChangeIssues(row) : [];
  const apply = () => {
    setChecked(true);
    const rows = [row, ...damageToo && row.to === "attack" ? [{ ...row, to: "damage" }] : []] as unknown[];
    if (!rows.every(validOwnChange)) return false;
    return edit.commit(({ changes = [] }) => ({ changes: index === undefined ? [...changes, ...(rows as OwnChange[]).map(next => ({ row: next }))]
      : changes.map((entry, at) => at === index ? { ...entry, row: rows[0] as OwnChange } : entry) })) === undefined;
  };
  return (
    <PopoverForm onApply={apply}>
      <ChangeFields row={row} memory={memory} host={host} issues={issues} change={(row, memory) => setForm({ row, memory })} damageToo={existing ? undefined : { on: damageToo, set: setDamageToo }} />
    </PopoverForm>
  );
}

/** What the option changes about whoever has it, all the time. Hit Points, speeds and defenses have fields of their own. */
export function ChangesFields() {
  const edit = useOptionEdit();
  const { changes = [] } = edit.draft;
  return (
    <Group legend="Changes to its owner's numbers">
      {changes.map((entry, index) => {
        const answer = answerText(entry, edit.draft), text = `${statChangeTexts([entry.row])[0]}${answer ? ` (with ${answer})` : ""}`;
        return (
          <div key={index} className={styles.change}>
            <EditTarget id={`changes.${index}`} label={`Change, ${text}`} editor={<ChangeEditor index={index} />}>{text}</EditTarget>
            <RemoveLiveEntry label={`Remove change ${text}`} focusId="changes" onRemove={() => edit.commit(latest => {
              const left = latest.changes?.toSpliced(index, 1);
              return { changes: left?.length ? left : undefined };
            })} />
          </div>
        );
      })}
      <EditTarget id="changes" label="change" placeholder editor={<ChangeEditor />} />
    </Group>
  );
}

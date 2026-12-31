import React from "react";
import { FiArrowDown, FiArrowUp } from "react-icons/fi";
import type { UseStep } from "shared/domain/dnd5e/useRules.js";
import { lastingText, stepText } from "shared/domain/dnd5e/useRulesText.js";
import { EditTarget } from "../sheetEditor/EditTarget.js";
import { Field, PopoverForm } from "../sheetEditor/PopoverForm.js";
import { useEditorState } from "../sheetEditor/SheetEditContext.js";
import { RemoveLiveEntry } from "../sheetEditor/live/LiveField.js";
import { StepEditor } from "./StepEditor.js";
import { LeftEffectEditor } from "./LeftEffectEditor.js";
import { useRulesEdit } from "./RulesEdit.js";
import { removeEffect, shapesFor, STEP_SHAPES } from "./rulesForm.js";
import cardStyles from "../spells/SpellCard.module.css";
import styles from "./UseRules.module.css";

const SHAPE_NAMES = Object.keys(STEP_SHAPES) as (keyof typeof STEP_SHAPES)[];

/** What the steps cannot say. An empty text removes it. */
const NoteEditor: React.FC = () => {
  const { rules, validate, commit } = useRulesEdit();
  const [text, setText] = useEditorState("rules.note", rules.note ?? "");
  const [problem, setProblem] = useEditorState<string | null>("rules.note.problem", null);
  const apply = () => {
    const { steps, effect } = rules, note = text.trim();
    const checked = validate({ steps, ...(effect && { effect }), ...(note && { note }) });
    if (checked.ok) return commit(() => checked.value) === undefined;
    setProblem(checked.issues[0].message);
    return false;
  };
  return (
    <PopoverForm onApply={apply} error={problem}>
      <Field label="Note">
        {id => <input id={id} data-sheet-field-id="note" value={text} onChange={event => { setText(event.target.value); setProblem(null); }} />}
      </Field>
    </PopoverForm>
  );
};

/**
 * What a use does and leaves, in the lines of the reading view. Each line opens its editor, in both
 * presentations as an item's effects do. A new step starts from one of the common shapes.
 */
export const UseRulesFields: React.FC = () => {
  const { owner, id, name, extra, before, rules, level, commit, sheet } = useRulesEdit();
  const { steps, effect, note } = rules;
  const of = name === undefined ? "" : `${name}: `;
  const text = (index: number) => stepText(steps[index], { level, effect, owner });
  const changeSteps = (change: (latest: UseStep[]) => UseStep[]) => commit(latest => ({ ...latest, steps: change(latest.steps) }));
  const move = (index: number, to: number) => {
    if (sheet.claim()) changeSteps(latest => latest.toSpliced(index, 1).toSpliced(to, 0, latest[index]));
  };
  return (
    <dl className={cardStyles.cast}>
      <div>
        <dt>{owner === "spell" ? "When cast" : "When used"}</dt>
        <dd>
          {steps.length > 0 && (
            <ol className={cardStyles.castLines}>
              {steps.map((_, index) => (
                <li key={index} className={styles.line}>
                  <EditTarget id={`${id}.steps.${index}`} label={`${of}Step ${index + 1}, ${text(index)}`} size="tall" editor={<StepEditor index={index} />}>
                    <span className={styles.value}>{text(index)}</span>
                  </EditTarget>
                  {steps.length > 1 && (
                    <>
                      <button type="button" className={styles.tool} aria-label={`${of}Move step ${index + 1} up`} title="Move up"
                        disabled={index === 0} onClick={() => move(index, index - 1)}><FiArrowUp aria-hidden="true" /></button>
                      <button type="button" className={styles.tool} aria-label={`${of}Move step ${index + 1} down`} title="Move down"
                        disabled={index === steps.length - 1} onClick={() => move(index, index + 1)}><FiArrowDown aria-hidden="true" /></button>
                    </>
                  )}
                  <RemoveLiveEntry label={`${of}Remove step ${index + 1}`} focusId={before}
                    onRemove={() => changeSteps(latest => latest.toSpliced(index, 1))} />
                </li>
              ))}
            </ol>
          )}
          <div className={styles.add}>
            {SHAPE_NAMES.map(shape => (
              <EditTarget key={shape} id={`${id}.add.${shape}`} label={shape} placeholder size="tall" editor={<StepEditor index={steps.length} start={shapesFor(owner)[shape]} />} />
            ))}
          </div>
        </dd>
      </div>
      <div>
        <dt>Effect</dt>
        <dd className={styles.line}>
          {effect ? (
            <>
              <EditTarget id={`${id}.effect`} label={`${of}Effect, ${lastingText(effect, owner)}`} size="wide" editor={<LeftEffectEditor />}><span className={styles.value}>{lastingText(effect, owner)}</span></EditTarget>
              <RemoveLiveEntry label={`${of}Remove the effect`} focusId={before} onRemove={() => commit(latest => removeEffect(latest, extra))} />
            </>
          ) : <EditTarget id={`${id}.effect`} label="what it leaves" placeholder size="wide" editor={<LeftEffectEditor />} />}
        </dd>
      </div>
      <div>
        <dt>Note</dt>
        <dd className={styles.line}>
          <EditTarget id={`${id}.note`} label={note ? `${of}Note, ${note}` : "note for the table"} placeholder={!note} editor={<NoteEditor />}>
            {note && <span className={styles.value}>{note}</span>}
          </EditTarget>
        </dd>
      </div>
    </dl>
  );
};

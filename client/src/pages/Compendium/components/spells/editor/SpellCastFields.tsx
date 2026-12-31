import React from "react";
import { FiArrowDown, FiArrowUp } from "react-icons/fi";
import type { CastStep } from "shared/domain/dnd5e/spellCast.js";
import { castStepText, spellEffectText } from "shared/domain/dnd5e/spellCastText.js";
import { EditTarget } from "../../sheetEditor/EditTarget.js";
import { SpecsEditor } from "../../sheetEditor/SpecsEditor.js";
import { RemoveLiveEntry } from "../../sheetEditor/live/LiveField.js";
import { CastStepEditor } from "./CastStepEditor.js";
import { SpellEffectEditor } from "./SpellEffectEditor.js";
import { useActiveSpellEdit } from "./SpellEditContext.js";
import { CAST_NOTE_FIELD } from "./model/fields.js";
import { removeEffect, STEP_SHAPES } from "./model/castForm.js";
import cardStyles from "../SpellCard.module.css";
import styles from "./CastEditor.module.css";

const SHAPE_NAMES = Object.keys(STEP_SHAPES) as (keyof typeof STEP_SHAPES)[];

/**
 * What a cast does and leaves, in the lines of the reading view. Each line opens its editor, in both
 * presentations as an item's effects do. A new step starts from one of the common shapes.
 */
export const SpellCastFields: React.FC = () => {
  const edit = useActiveSpellEdit();
  const { cast, level } = edit.draft;
  const { steps, effect, note } = cast;
  const text = (index: number) => castStepText(steps[index], { level: Number(level), effect });
  const changeSteps = (change: (latest: CastStep[]) => CastStep[]) => edit.commit(latest => ({ cast: { ...latest.cast, steps: change(latest.cast.steps) } }));
  const move = (index: number, to: number) => {
    if (edit.claim()) changeSteps(latest => latest.toSpliced(index, 1).toSpliced(to, 0, latest[index]));
  };
  return (
    <dl className={cardStyles.cast}>
      <div>
        <dt>When cast</dt>
        <dd>
          {steps.length > 0 && (
            <ol className={cardStyles.castLines}>
              {steps.map((_, index) => (
                <li key={index} className={styles.line}>
                  <EditTarget id={`cast.steps.${index}`} label={`Step ${index + 1}, ${text(index)}`} size="tall" editor={<CastStepEditor index={index} />}>
                    <span className={styles.value}>{text(index)}</span>
                  </EditTarget>
                  {steps.length > 1 && (
                    <>
                      <button type="button" className={styles.tool} aria-label={`Move step ${index + 1} up`} title="Move up"
                        disabled={index === 0} onClick={() => move(index, index - 1)}><FiArrowUp aria-hidden="true" /></button>
                      <button type="button" className={styles.tool} aria-label={`Move step ${index + 1} down`} title="Move down"
                        disabled={index === steps.length - 1} onClick={() => move(index, index + 1)}><FiArrowDown aria-hidden="true" /></button>
                    </>
                  )}
                  <RemoveLiveEntry label={`Remove step ${index + 1}`} focusId="castingTime"
                    onRemove={() => changeSteps(latest => latest.toSpliced(index, 1))} />
                </li>
              ))}
            </ol>
          )}
          <div className={styles.add}>
            {SHAPE_NAMES.map(name => (
              <EditTarget key={name} id={`cast.add.${name}`} label={name} placeholder size="tall" editor={<CastStepEditor index={steps.length} start={STEP_SHAPES[name]} />} />
            ))}
          </div>
        </dd>
      </div>
      <div>
        <dt>Effect</dt>
        <dd className={styles.line}>
          {effect ? (
            <>
              <EditTarget id="cast.effect" label={`Effect, ${spellEffectText(effect)}`} size="wide" editor={<SpellEffectEditor />}><span className={styles.value}>{spellEffectText(effect)}</span></EditTarget>
              <RemoveLiveEntry label="Remove the effect" focusId="castingTime" onRemove={() => edit.commit(latest => ({ cast: removeEffect(latest.cast) }))} />
            </>
          ) : <EditTarget id="cast.effect" label="what it leaves" placeholder size="wide" editor={<SpellEffectEditor />} />}
        </dd>
      </div>
      <div>
        <dt>Note</dt>
        <dd className={styles.line}>
          <EditTarget id={CAST_NOTE_FIELD.id} label={note ? `Note, ${note}` : "note for the table"} placeholder={!note} editor={<SpecsEditor specs={[CAST_NOTE_FIELD]} />}>
            {note && <span className={styles.value}>{note}</span>}
          </EditTarget>
        </dd>
      </div>
    </dl>
  );
};

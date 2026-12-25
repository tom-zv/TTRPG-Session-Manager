import { useEffect, useRef, useState, type DragEvent, type FC, type HTMLAttributes, type ReactNode } from "react";
import {
  FiAlertTriangle,
  FiCheck,
  FiCloudRain,
  FiCrosshair,
  FiEdit2,
  FiLayers,
  FiMove,
  FiMusic,
  FiPlay,
  FiTrash2,
  FiVolume2,
  FiZap,
} from "react-icons/fi";
import type { PreparedAction } from "shared/domain/notes/obsidian.js";
import type { NoteAction, NoteActionForm, NoteEffect, NoteEffectType } from "shared/domain/notes/types.js";
import { Button } from "src/components/Button/Button.js";
import { ConfirmDialog } from "src/components/ConfirmDialog/ConfirmDialog.js";
import { useRunState } from "../../hooks/useActionRunner.js";
import { describeEffect } from "../../services/actionRunner.js";
import styles from "./NoteMarkdown.module.css";

/** A reference to the Compendium is no action: nothing here can be given one. */
export type PreparedCue = Exclude<PreparedAction, { kind: "reference" }>;

interface ActionControlProps {
  action: PreparedCue;
  /** Link form only: the wrapped phrase, shown in place of the label. */
  children?: ReactNode;
  /** Shows Edit and Delete beside the action or invalid chip. */
  editable?: boolean;
  /** A change is being saved. */
  editsDisabled?: boolean;
  onEdit?: (button: HTMLElement) => void;
  onDelete?: () => void;
  /** The cue starts to move: dragged, or without an event picked up to be placed with a click or key. */
  onPickUp?: (event?: DragEvent<HTMLElement>) => void;
  /** A drag of the cue ended, wherever. */
  onPutDown?: () => void;
  /** Shown in a preview or an embedded passage: what the cue would do, with nothing that runs it. */
  inert?: boolean;
}

/** For example "Plays Playlist #3 + Ambience #5 + Opens Encounter #12". */
function summarize(effects: NoteEffect[]): string {
  return effects
    .map((effect, index) => {
      const opens = effect.type === "encounter";
      const sameVerb = index > 0 && (effects[index - 1].type === "encounter") === opens;
      const verb = sameVerb ? "" : opens ? "Opens " : "Plays ";
      return verb + describeEffect(effect);
    })
    .join(" + ");
}

function effectIcon(type: NoteEffectType): ReactNode {
  switch (type) {
    case "playlist":
      return <FiMusic aria-hidden="true" />;
    case "ambience":
      return <FiCloudRain aria-hidden="true" />;
    case "sfx":
      return <FiVolume2 aria-hidden="true" />;
    case "macro":
      return <FiLayers aria-hidden="true" />;
    case "encounter":
      return <FiCrosshair aria-hidden="true" />;
  }
}

interface CueElementProps extends HTMLAttributes<HTMLElement> {
  /** The cue is a phrase of the text, and has to wrap with it. */
  inText: boolean;
  disabled: boolean;
  onClick: () => void;
}

/** A button. Browsers keep a `<button>` in one piece, so a linked phrase is a span that acts as one. */
const CueElement: FC<CueElementProps> = ({ inText, disabled, onClick, ...props }) => inText ? (
  <span
    {...props}
    role="button"
    tabIndex={0}
    aria-disabled={disabled || undefined}
    onClick={() => { if (!disabled) onClick(); }}
    onKeyDown={event => {
      if (event.key !== "Enter" && event.key !== " ") return;
      // Space would scroll the note.
      event.preventDefault();
      if (!disabled && !event.repeat) onClick();
    }}
  />
) : <button {...props} type="button" disabled={disabled} onClick={onClick} />;

interface ActionButtonProps {
  action: NoteAction;
  form: NoteActionForm;
  children?: ReactNode;
  onDragStart?: (event: DragEvent<HTMLElement>) => void;
  onDragEnd?: () => void;
}

const ActionButton: FC<ActionButtonProps> = ({ action, form, children, onDragStart, onDragEnd }) => {
  const { pending, run } = useRunState();
  const [failures, setFailures] = useState("");
  const [notices, setNotices] = useState("");
  const [justRan, setJustRan] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
  }, []);

  const handleClick = async () => {
    setFailures("");
    setNotices("");
    setJustRan(false);
    const outcomes = await run(action);
    if (!outcomes) return;
    const errors = outcomes.flatMap(outcome => (outcome.ok ? [] : [outcome.message])).join("; ");
    setFailures(errors);
    setNotices(outcomes.flatMap(outcome => (outcome.ok && outcome.notice ? [outcome.notice] : [])).join("; "));
    if (!errors) {
      setJustRan(true);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setJustRan(false), 1200);
    }
  };

  const primaryType = action.effects[0]?.type ?? "sfx";
  const uniqueTypes = [...new Set(action.effects.map(effect => effect.type))];

  return (
    <>
      <CueElement
        inText={form === "link"}
        className={styles.action}
        data-form={form}
        data-effect={primaryType}
        data-state={pending ? "pending" : justRan ? "success" : undefined}
        // A link with its own label is named by it; otherwise the visible text is the name.
        aria-label={form === "link" && action.label ? action.label : undefined}
        title={summarize(action.effects)}
        disabled={pending}
        draggable={onDragStart !== undefined}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        onClick={() => void handleClick()}
      >
        {form === "link" ? (
          <>
            {children ?? action.label}
            <FiZap className={styles.actionLinkIcon} aria-hidden="true" />
          </>
        ) : (
          <>
            <span className={styles.actionTriggerIcon} aria-hidden="true">
              {justRan ? <FiCheck /> : <FiPlay />}
            </span>
            <span className={styles.actionLabel}>{action.label}</span>
            {(form === "block" || form === "shelf" || form === "side") && uniqueTypes.length > 0 && (
              <span className={styles.actionEffectIcons} aria-hidden="true">
                {uniqueTypes.map(type => (
                  <span key={type} className={styles.effectPip} data-effect={type}>
                    {effectIcon(type)}
                  </span>
                ))}
              </span>
            )}
          </>
        )}
      </CueElement>
      {(failures || notices) && " "}
      <span role="status" className={styles.actionStatus}>
        {failures}
        {failures && notices && "; "}
        {notices && <span className={styles.actionNotice}>{notices}</span>}
      </span>
    </>
  );
};

type EditButtonsProps = Pick<ActionControlProps, "editsDisabled" | "onEdit" | "onDelete" | "onPickUp"> & { name: string };

const EditButtons: FC<EditButtonsProps> = ({ name, editsDisabled, onEdit, onDelete, onPickUp }) => {
  // The name the question was asked about: if the action is renamed or replaced meanwhile, the answer is void.
  const [askedAbout, setAskedAbout] = useState<string | null>(null);
  const trashRef = useRef<HTMLButtonElement>(null);
  const asking = askedAbout !== null && askedAbout === name;
  if (askedAbout !== null && !asking) setAskedAbout(null);
  return (
    <span className={styles.actionEditCluster}>
      {onPickUp && (
        <Button
          variant="ghost" size="sm" iconOnly icon={<FiMove aria-hidden="true" />}
          aria-label={`Move action ${name}`}
          title={`Move action ${name} (or drag it)`}
          disabled={editsDisabled}
          onClick={() => onPickUp()}
        />
      )}
      <Button
        variant="ghost" size="sm" iconOnly icon={<FiEdit2 aria-hidden="true" />}
        aria-label={`Edit action ${name}`}
        title={`Edit action ${name}`}
        disabled={editsDisabled}
        aria-haspopup="dialog"
        onClick={event => onEdit?.(event.currentTarget)}
      />
      <Button
        ref={trashRef}
        variant="ghost" size="sm" iconOnly icon={<FiTrash2 aria-hidden="true" />}
        className={styles.actionDelete}
        aria-label={`Delete action ${name}`}
        title={`Delete action ${name}`}
        disabled={editsDisabled}
        onClick={() => setAskedAbout(name)}
      />
      <ConfirmDialog
        isOpen={asking}
        title="Delete action?"
        message={`Delete action ${name}? This cannot be undone.`}
        confirmLabel="Delete"
        danger
        returnFocusRef={trashRef}
        onConfirm={() => {
          setAskedAbout(null);
          onDelete?.();
        }}
        onCancel={() => setAskedAbout(null)}
      />
    </span>
  );
};

const InertCue: FC<{ action: NoteAction; form: NoteActionForm; children?: ReactNode }> = ({ action, form, children }) => {
  const summary = summarize(action.effects);
  // A margin cue would float out of the passage's frame.
  const shown = form === "side" ? "inline" : form;
  return (
    <span className={styles.actionWrap} data-form={shown}>
      <span className={styles.action} data-form={shown} data-effect={action.effects[0]?.type ?? "sfx"} data-inert="" title={summary}>
        {form === "link" ? (
          <>
            {children ?? action.label}
            <FiZap className={styles.actionLinkIcon} aria-hidden="true" />
          </>
        ) : (
          <>
            <span className={styles.actionTriggerIcon} aria-hidden="true"><FiPlay /></span>
            <span className={styles.actionLabel}>{action.label}</span>
          </>
        )}
        <span className="visually-hidden"> (inactive here: {summary})</span>
      </span>
    </span>
  );
};

export const ActionControl: FC<ActionControlProps> = ({ action, children, editable = false, onPickUp, onPutDown, inert = false, ...edit }) => {
  if (action.kind === "invalid") {
    return (
      <span className={styles.actionWrap} data-form="inline">
        <span role="note" className={styles.actionInvalid}>
          <FiAlertTriangle className={styles.actionInvalidIcon} aria-hidden="true" />
          Invalid action: {action.reason}
        </span>
        {editable && <EditButtons name={`(invalid: ${action.reason})`} {...edit} />}
      </span>
    );
  }
  if (inert) return <InertCue action={action.action} form={action.form}>{children}</InertCue>;
  return (
    <span
      className={styles.actionWrap}
      data-form={action.form}
      // Where the marker is in the note, for placing other cues beside it.
      data-cue-range={`${action.range.start}-${action.range.end}`}
    >
      <ActionButton
        action={action.action}
        form={action.form}
        onDragStart={editable && !edit.editsDisabled ? onPickUp : undefined}
        onDragEnd={onPutDown}
      >
        {children}
      </ActionButton>
      {editable && <EditButtons name={action.action.label} onPickUp={onPickUp} {...edit} />}
    </span>
  );
};

import { useEffect, useRef, useState, type FC, type ReactNode } from "react";
import {
  FiAlertTriangle,
  FiCheck,
  FiCloudRain,
  FiCrosshair,
  FiEdit2,
  FiLayers,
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

interface ActionControlProps {
  action: PreparedAction;
  /** Link form only: the wrapped phrase, shown in place of the label. */
  children?: ReactNode;
  /** Shows Edit and Delete beside the action or invalid chip. */
  editable?: boolean;
  /** A change is being saved. */
  editsDisabled?: boolean;
  onEdit?: (button: HTMLElement) => void;
  onDelete?: () => void;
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

interface ActionButtonProps {
  action: NoteAction;
  form: NoteActionForm;
  children?: ReactNode;
}

const ActionButton: FC<ActionButtonProps> = ({ action, form, children }) => {
  const { pending, run } = useRunState();
  const [failures, setFailures] = useState("");
  const [justRan, setJustRan] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
  }, []);

  const handleClick = async () => {
    setFailures("");
    setJustRan(false);
    const outcomes = await run(action);
    if (!outcomes) return;
    const errors = outcomes.flatMap(outcome => (outcome.ok ? [] : [outcome.message])).join("; ");
    setFailures(errors);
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
      <button
        type="button"
        className={styles.action}
        data-form={form}
        data-effect={primaryType}
        data-state={pending ? "pending" : justRan ? "success" : undefined}
        // A link with its own label is named by it; otherwise the visible text is the name.
        aria-label={form === "link" && action.label ? action.label : undefined}
        title={summarize(action.effects)}
        disabled={pending}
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
            {form === "block" && uniqueTypes.length > 0 && (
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
      </button>
      {failures && " "}
      <span role="status" className={styles.actionStatus}>{failures}</span>
    </>
  );
};

type EditButtonsProps = Pick<ActionControlProps, "editsDisabled" | "onEdit" | "onDelete"> & { name: string };

const EditButtons: FC<EditButtonsProps> = ({ name, editsDisabled, onEdit, onDelete }) => {
  // The name the question was asked about: if the action is renamed or replaced meanwhile, the answer is void.
  const [askedAbout, setAskedAbout] = useState<string | null>(null);
  const trashRef = useRef<HTMLButtonElement>(null);
  const asking = askedAbout !== null && askedAbout === name;
  if (askedAbout !== null && !asking) setAskedAbout(null);
  return (
    <span className={styles.actionEditCluster}>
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
        variant="danger-ghost" size="sm" iconOnly icon={<FiTrash2 aria-hidden="true" />}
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

export const ActionControl: FC<ActionControlProps> = ({ action, children, editable = false, ...edit }) => {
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
  return (
    <span className={styles.actionWrap} data-form={action.form}>
      <ActionButton action={action.action} form={action.form}>
        {children}
      </ActionButton>
      {editable && <EditButtons name={action.action.label} {...edit} />}
    </span>
  );
};

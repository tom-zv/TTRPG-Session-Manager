import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { FiAlignCenter, FiAlignLeft, FiAlignRight, FiGrid, FiMinus } from "react-icons/fi";
import { Button } from "src/components/Button/Button.js";
import { Popover, type PopoverAnchor } from "src/components/Popover/Popover.js";
import type { TableActionState, TableAlignment } from "shared/domain/notes/markdownTable.js";
import type { TableCommand } from "./surface/noteSurface.js";
import styles from "./TableToolbar.module.css";

interface TableToolbarProps {
  actions: TableActionState;
  /** Set while saving, reloading or composing so every table button is disabled with a reason. */
  busyReason?: string | null;
  onCommand: (command: TableCommand) => void;
}

function RowAboveIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2" y="9" width="12" height="5" rx="1" />
      <path d="M8 2v4M6 4h4" />
    </svg>
  );
}

function RowBelowIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2" y="2" width="12" height="5" rx="1" />
      <path d="M8 10v4M6 12h4" />
    </svg>
  );
}

function DeleteRowIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2" y="3" width="12" height="4.5" rx="1" />
      <path d="M6 10.5l4 4M10 10.5l-4 4" />
    </svg>
  );
}

function ColLeftIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="9" y="2" width="5" height="12" rx="1" />
      <path d="M4 6v4M2 8h4" />
    </svg>
  );
}

function ColRightIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2" y="2" width="5" height="12" rx="1" />
      <path d="M12 6v4M10 8h4" />
    </svg>
  );
}

function DeleteColIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2.5" y="2" width="4.5" height="12" rx="1" />
      <path d="M10.5 6l4 4M14.5 6l-4 4" />
    </svg>
  );
}

interface ActionButtonProps {
  label: string;
  icon: ReactNode;
  disabledReason: string | null;
  pressed?: boolean;
  danger?: boolean;
  onActivate: () => void;
}

function ActionButton({ label, icon, disabledReason, pressed, danger, onActivate }: ActionButtonProps) {
  const blocked = disabledReason !== null;
  return (
    <button
      type="button"
      className={danger ? `${styles.button} ${styles.danger}` : styles.button}
      aria-label={label}
      aria-disabled={blocked || undefined}
      aria-pressed={pressed}
      title={blocked ? disabledReason : label}
      // Keep focus in the editor on pointer clicks so the caret stays in its cell.
      onMouseDown={event => event.preventDefault()}
      onClick={() => {
        if (!blocked) onActivate();
      }}
    >
      {icon}
    </button>
  );
}

const ALIGNMENTS: ReadonlyArray<{ value: TableAlignment; label: string; icon: ReactNode }> = [
  { value: "left", label: "Align left", icon: <FiAlignLeft aria-hidden="true" /> },
  { value: "center", label: "Align center", icon: <FiAlignCenter aria-hidden="true" /> },
  { value: "right", label: "Align right", icon: <FiAlignRight aria-hidden="true" /> },
  { value: "none", label: "No alignment", icon: <FiMinus aria-hidden="true" /> },
];

/** Compact toolbar for editing the Markdown table at the caret; stands inline with the editor commands. */
export function TableToolbar({ actions, busyReason = null, onCommand }: TableToolbarProps) {
  const reason = (own: string | null) => busyReason ?? own;

  return (
    <div className={styles.toolbar} role="group" aria-label="Table commands" data-table-toolbar="">
      <div className={styles.group}>
        <ActionButton
          label="Row above"
          icon={<RowAboveIcon />}
          disabledReason={reason(actions.insertRowAbove)}
          onActivate={() => onCommand({ kind: "insertRow", position: "above" })}
        />
        <ActionButton
          label="Row below"
          icon={<RowBelowIcon />}
          disabledReason={reason(actions.insertRowBelow)}
          onActivate={() => onCommand({ kind: "insertRow", position: "below" })}
        />
        <ActionButton
          label="Delete row"
          icon={<DeleteRowIcon />}
          disabledReason={reason(actions.deleteRow)}
          danger
          onActivate={() => onCommand({ kind: "deleteRow" })}
        />
      </div>
      <span className={styles.divider} aria-hidden="true" />
      <div className={styles.group}>
        <ActionButton
          label="Column left"
          icon={<ColLeftIcon />}
          disabledReason={reason(actions.insertColumnLeft)}
          onActivate={() => onCommand({ kind: "insertColumn", side: "left" })}
        />
        <ActionButton
          label="Column right"
          icon={<ColRightIcon />}
          disabledReason={reason(actions.insertColumnRight)}
          onActivate={() => onCommand({ kind: "insertColumn", side: "right" })}
        />
        <ActionButton
          label="Delete column"
          icon={<DeleteColIcon />}
          disabledReason={reason(actions.deleteColumn)}
          danger
          onActivate={() => onCommand({ kind: "deleteColumn" })}
        />
      </div>
      <span className={styles.divider} aria-hidden="true" />
      <div className={styles.group}>
        {ALIGNMENTS.map(({ value, label, icon }) => (
          <ActionButton
            key={value}
            label={label}
            icon={icon}
            disabledReason={reason(actions.setAlignment)}
            pressed={actions.alignment === value}
            onActivate={() => onCommand({ kind: "align", alignment: value })}
          />
        ))}
      </div>
    </div>
  );
}

/** The table commands behind one button, for panes without room for the toolbar. Stays open between commands. */
export function TableMenu({ focusText, ...toolbar }: TableToolbarProps & {
  /** Puts the caret back in the text, where it was when the button was pressed with the pointer. */
  focusText: () => void;
}) {
  const id = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [opened, setOpened] = useState<"pointer" | "keyboard" | null>(null);
  const anchor = useMemo((): PopoverAnchor => ({
    getBoundingClientRect: () => triggerRef.current?.getBoundingClientRect() ?? new DOMRect(),
    contains: node => triggerRef.current?.contains(node) ?? false,
    focus: options => {
      if (opened === "pointer") focusText();
      else triggerRef.current?.focus(options);
    },
  }), [focusText, opened]);
  const anchorRef = useRef<PopoverAnchor | null>(anchor);
  useLayoutEffect(() => {
    anchorRef.current = anchor;
  }, [anchor]);

  useLayoutEffect(() => {
    if (opened === "keyboard") contentRef.current?.querySelector("button")?.focus();
  }, [opened]);

  return (
    <>
      <Button
        ref={triggerRef}
        size="sm"
        variant="ghost"
        icon={<FiGrid aria-hidden="true" />}
        aria-label="Table"
        title="Table: rows, columns and alignment"
        aria-haspopup="dialog"
        aria-expanded={opened !== null}
        aria-controls={opened ? id : undefined}
        className={styles.menuButton}
        // Keep focus in the editor on pointer clicks so the caret stays in its cell.
        onMouseDown={event => event.preventDefault()}
        // A press from the keyboard is a click without a count.
        onClick={event => setOpened(opened ? null : event.detail === 0 ? "keyboard" : "pointer")}
      />
      {opened && (
        <Popover id={id} label="Table" anchorRef={anchorRef} className={styles.menu} onClose={() => setOpened(null)}>
          <div ref={contentRef}><TableToolbar {...toolbar} /></div>
        </Popover>
      )}
    </>
  );
}

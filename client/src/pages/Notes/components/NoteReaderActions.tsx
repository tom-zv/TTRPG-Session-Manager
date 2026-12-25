import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { FiMoreHorizontal } from "react-icons/fi";
import { Button } from "src/components/Button/Button.js";
import { Popover } from "src/components/Popover/Popover.js";
import styles from "./Notes.module.css";

const COMPACT_HEADER_WIDTH = 420;

export interface NoteReaderAction {
  label: string;
  ariaLabel?: string;
  icon: ReactNode;
  onClick: (anchor: HTMLButtonElement) => void;
  title?: string;
  pressed?: boolean;
  disabled?: boolean;
  /** Without its name while the header is wide enough for a row of buttons. */
  iconOnly?: boolean;
  /** The main action: last in the row, in the corner where the editor has Save, and first in the menu. */
  isMain?: boolean;
  className?: string;
}

export function NoteReaderActions({ actions, isActive, onClosePicker }: {
  actions: NoteReaderAction[];
  isActive: boolean;
  /** While the trigger anchors the picker, pressing it again dismisses that picker. */
  onClosePicker?: () => void;
}) {
  const actionsRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const optionsRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const [compact, setCompact] = useState(false);
  const [open, setOpen] = useState(false);

  useLayoutEffect(() => {
    const header = actionsRef.current?.parentElement;
    if (!header) return;
    const measure = () => {
      const { width } = header.getBoundingClientRect();
      if (width > 0) setCompact(width <= COMPACT_HEADER_WIDTH);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    return () => observer.disconnect();
  }, []);

  if (open && (!compact || !isActive)) setOpen(false);

  useLayoutEffect(() => {
    const options = optionsRef.current;
    if (open && options) {
      (options.querySelector<HTMLButtonElement>("button:not(:disabled)") ?? options).focus();
    }
  }, [open]);

  const ordered = compact ? actions : [...actions].sort((a, b) => Number(a.isMain ?? false) - Number(b.isMain ?? false));
  const buttons = ordered.map(action => {
    const iconOnly = !compact && (action.iconOnly || action.pressed !== undefined);
    return (
      <Button
        key={action.label}
        variant="ghost"
        size="sm"
        iconOnly={iconOnly}
        aria-label={action.ariaLabel ?? action.label}
        icon={action.icon}
        title={action.title ?? action.label}
        aria-pressed={action.pressed}
        disabled={action.disabled}
        className={[styles.readerAction, action.isMain && styles.readerMainAction, action.className].filter(Boolean).join(" ")}
        onClick={event => {
          // Compact options unmount on selection. Keep the picker beside the persistent trigger.
          const anchor = compact ? triggerRef.current : event.currentTarget;
          if (!anchor) return;
          if (compact) {
            setOpen(false);
            anchor.focus();
          }
          action.onClick(anchor);
        }}
      >
        {action.label}
      </Button>
    );
  });

  return (
    <div className={styles.readerHeaderActions} ref={actionsRef}>
      {compact ? (
        <>
          <Button
            ref={triggerRef}
            variant="ghost"
            size="sm"
            iconOnly
            icon={<FiMoreHorizontal aria-hidden="true" />}
            aria-label="Note actions"
            aria-haspopup="dialog"
            aria-expanded={open || Boolean(onClosePicker)}
            aria-controls={open ? menuId : undefined}
            title="Note actions"
            onClick={onClosePicker ?? (() => setOpen(value => !value))}
          />
          {open && isActive && (
            <Popover
              id={menuId}
              label="Note actions"
              anchorRef={triggerRef}
              className={styles.readerActionsPopover}
              onClose={() => setOpen(false)}
            >
              <div ref={optionsRef} className={styles.readerActionsOptions} tabIndex={-1}>{buttons}</div>
            </Popover>
          )}
        </>
      ) : buttons}
    </div>
  );
}

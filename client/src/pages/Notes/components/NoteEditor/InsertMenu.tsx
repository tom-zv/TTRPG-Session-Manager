import {
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { FiBookOpen, FiChevronDown, FiColumns, FiGrid, FiImage, FiLayers, FiList, FiPlus } from "react-icons/fi";
import { Button } from "src/components/Button/Button.js";
import { Popover, type PopoverAnchor } from "src/components/Popover/Popover.js";
import styles from "./InsertMenu.module.css";

interface InsertMenuProps {
  disabled: boolean;
  /** Visible command label, hidden at narrow pane widths by the parent command bar. */
  label: ReactNode;
  /** Asked each time the menu opens, because it reads the whole note. */
  roundBlockedReason: () => string | null;
  fileBlockedReason: () => string | null;
  referenceBlockedReason: () => string | null;
  recapBlockedReason: () => string | null;
  insertTableDisabledReason: string | null;
  insertTemplateDisabledReason: string | null;
  onInsertRound: () => void;
  onInsertFile: () => void;
  onInsertReference: () => void;
  onInsertTable: () => void;
  onInsertTemplate: () => void;
  onInsertRecap: () => void;
  /** Returns focus to the editor text when closed after a pointer open. */
  focusText: () => void;
}

interface MenuItem {
  key: string;
  label: string;
  icon: ReactNode;
  /** The shortcut in the text. */
  keys?: string;
  disabledReason: string | null;
  onActivate: () => void;
}

/**
 * The editor's Insert menu: puts rounds, pictures and PDFs, references to the Compendium, tables, templates and recaps of
 * fights behind one button at every width, following the TableMenu popover pattern.
 */
export function InsertMenu({
  disabled,
  label,
  roundBlockedReason,
  fileBlockedReason,
  referenceBlockedReason,
  recapBlockedReason,
  insertTableDisabledReason,
  insertTemplateDisabledReason,
  onInsertRound,
  onInsertFile,
  onInsertReference,
  onInsertTable,
  onInsertTemplate,
  onInsertRecap,
  focusText,
}: InsertMenuProps) {
  const id = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [opened, setOpened] = useState<"pointer" | "keyboard" | null>(null);
  const [roundReason, setRoundReason] = useState<string | null>(null);
  const [fileReason, setFileReason] = useState<string | null>(null);
  const [referenceReason, setReferenceReason] = useState<string | null>(null);
  const [recapReason, setRecapReason] = useState<string | null>(null);

  if (opened && disabled) setOpened(null);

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

  const items: readonly MenuItem[] = [
    {
      key: "round",
      label: "Insert round",
      icon: <FiColumns aria-hidden="true" />,
      disabledReason: roundReason,
      onActivate: onInsertRound,
    },
    {
      key: "file",
      label: "Insert picture or PDF",
      icon: <FiImage aria-hidden="true" />,
      disabledReason: fileReason,
      onActivate: onInsertFile,
    },
    {
      key: "reference",
      label: "From the Compendium…",
      icon: <FiBookOpen aria-hidden="true" />,
      keys: "Alt+K",
      disabledReason: referenceReason,
      onActivate: onInsertReference,
    },
    {
      key: "table",
      label: "Insert table",
      icon: <FiGrid aria-hidden="true" />,
      disabledReason: insertTableDisabledReason,
      onActivate: onInsertTable,
    },
    {
      key: "template",
      label: "Insert template",
      icon: <FiLayers aria-hidden="true" />,
      disabledReason: insertTemplateDisabledReason,
      onActivate: onInsertTemplate,
    },
    {
      key: "recap",
      label: "Recap of a fight…",
      icon: <FiList aria-hidden="true" />,
      disabledReason: recapReason,
      onActivate: onInsertRecap,
    },
  ];

  const handleListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const buttons = Array.from(contentRef.current?.querySelectorAll<HTMLButtonElement>("button") ?? []);
    if (buttons.length === 0) return;
    event.preventDefault();
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "Home") {
      buttons[0]!.focus();
    } else if (event.key === "End") {
      buttons[buttons.length - 1]!.focus();
    } else {
      const step = event.key === "ArrowDown" ? 1 : -1;
      const next = current < 0 ? 0 : (current + step + buttons.length) % buttons.length;
      buttons[next]!.focus();
    }
  };

  return (
    <>
      <Button
        ref={triggerRef}
        size="sm"
        variant="ghost"
        icon={<FiPlus aria-hidden="true" />}
        title="Insert"
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={opened !== null}
        aria-controls={opened ? id : undefined}
        // Keep focus and selection in the editor on pointer clicks.
        onMouseDown={event => event.preventDefault()}
        onClick={event => {
          if (!opened) {
            setRoundReason(roundBlockedReason());
            setFileReason(fileBlockedReason());
            setReferenceReason(referenceBlockedReason());
            setRecapReason(recapBlockedReason());
          }
          setOpened(opened ? null : event.detail === 0 ? "keyboard" : "pointer");
        }}
      >
        {label}
        <FiChevronDown className={styles.caret} aria-hidden="true" />
      </Button>
      {opened && (
        <Popover id={id} label="Insert" anchorRef={anchorRef} className={styles.menu} onClose={() => setOpened(null)}>
          <div ref={contentRef} className={styles.list} role="group" aria-label="Insert commands" onKeyDown={handleListKeyDown}>
            {items.map(item => {
              const blocked = item.disabledReason !== null;
              return (
                <button
                  key={item.key}
                  type="button"
                  className={styles.item}
                  aria-label={item.label}
                  aria-keyshortcuts={item.keys}
                  aria-disabled={blocked || undefined}
                  title={item.disabledReason ?? (item.keys ? `${item.label} (${item.keys})` : item.label)}
                  onMouseDown={event => event.preventDefault()}
                  onClick={() => {
                    if (blocked) return;
                    setOpened(null);
                    item.onActivate();
                  }}
                >
                  <span className={styles.itemRow}>
                    <span className={styles.itemIcon}>{item.icon}</span>
                    <span className={styles.itemLabel}>{item.label}</span>
                    {item.keys && <kbd className={styles.itemKeys}>{item.keys}</kbd>}
                  </span>
                  {item.disabledReason && <span className={styles.itemReason}>{item.disabledReason}</span>}
                </button>
              );
            })}
          </div>
        </Popover>
      )}
    </>
  );
}

import React, { useCallback, useContext, useId, useRef } from "react";
import { FiSliders } from "react-icons/fi";
import { useKeyboardShortcuts, useShortcutRegistrySnapshot } from "src/app/contexts/KeyboardShortcutsContext.js";
import { KeyHint } from "src/components/KeyboardShortcuts/KeyHint.js";
import { useBrowserChrome } from "./BrowserChrome.js";
import { BrowserActiveContext } from "./BrowserLayout.js";
import styles from "./Browser.module.css";

type BrowserToolbarProps = {
  /** The search landmark's name, e.g. "Filter spells". */
  label: string;
  search: {
    value: string;
    onChange: (value: string) => void;
    placeholder: string;
    maxLength?: number;
    /** The search box's accessible name, e.g. "Search spells by name". */
    label: string;
  };
  searchInputRef?: React.Ref<HTMLInputElement>;
  /** A sort select beside the search box. */
  sort?: React.ReactNode;
  /** Filters inside the tray, below the search row; also enables the Filters toggle. */
  children?: React.ReactNode;
  /** Tray filters in effect, shown on the Filters toggle. The search box is not counted. */
  activeCount?: number;
  /** E.g. "12 of 300 spells". */
  resultLabel: string;
  /** Shown while any filter (search included) is in effect. */
  onClear?: () => void;
  /** Extra controls at the end of the result bar, e.g. "New spell". */
  actions?: React.ReactNode;
};

/**
 * The toolbar's count: "1 spell", "12 spells", or "3 of 12 spells" while filters hide some (the noun
 * counts the total). No count while the list loads or has failed (`total` undefined).
 */
export const resultCountLabel = (noun: { one: string; other: string }, total: number | undefined, shown = total): string => {
  if (total === undefined) return "";
  if (shown !== total) return `${shown} of ${total} ${noun.other}`;
  return `${total} ${total === 1 ? noun.one : noun.other}`;
};

/**
 * Every Compendium browser's toolbar, laid out the same way so switching sections does not move
 * the search box: search and sort first, then a tray of filters and the result bar. The tray
 * folds away in focus mode (see BrowserChrome) and with the Filters toggle.
 */
export const BrowserToolbar: React.FC<BrowserToolbarProps> = ({
  label,
  search,
  searchInputRef,
  sort,
  children,
  activeCount = 0,
  resultLabel,
  onClear,
  actions,
}) => {
  const { condensed, setMode } = useBrowserChrome();
  // Only a GM has quick open, which then holds Ctrl+K.
  const quickOpen = useShortcutRegistrySnapshot().groups.some(group => group.id === "quick-open");
  const isActive = useContext(BrowserActiveContext);
  const trayId = useId();
  const internalSearchRef = useRef<HTMLInputElement | null>(null);

  const assignSearchRef = useCallback((node: HTMLInputElement | null) => {
    internalSearchRef.current = node;
    if (typeof searchInputRef === "function") searchInputRef(node);
    else if (searchInputRef && "current" in searchInputRef) {
      (searchInputRef as React.MutableRefObject<HTMLInputElement | null>).current = node;
    }
  }, [searchInputRef]);

  useKeyboardShortcuts({
    id: `compendium-toolbar-${trayId}`,
    title: "Compendium",
    priority: 12,
    enabled: isActive,
    shortcuts: [
      {
        id: "compendium-search",
        bindings: quickOpen ? [{ key: "/" }] : [{ key: "/" }, { key: "k", ctrlOrMeta: true, allowInInput: true }],
        label: "Focus search",
        section: "view",
        action: () => {
          const input = internalSearchRef.current;
          if (!input || input.offsetParent === null) return false;
          input.focus();
          input.select();
        },
      },
      ...(children
        ? [
            {
              id: "compendium-toggle-filters",
              bindings: [{ key: "f" }],
              label: "Toggle Filters tray",
              section: "view" as const,
              action: () => {
                setMode(condensed ? "expanded" : "manual");
              },
            },
          ]
        : []),
    ],
  });

  return (
    <div className={styles.filters} role="search" aria-label={label}>
      <div className={styles.filterRow}>
        <div className={styles.searchWrap}>
          <input
            ref={assignSearchRef}
            type="search"
            className={styles.searchInput}
            placeholder={search.placeholder}
            aria-label={search.label}
            value={search.value}
            maxLength={search.maxLength}
            onChange={event => search.onChange(event.target.value)}
            onKeyDown={event => {
              if (event.key === "Escape") {
                event.preventDefault();
                if (search.value) search.onChange("");
                else event.currentTarget.blur();
              }
            }}
          />
          {!search.value && <KeyHint keys={["/"]} variant="inline" className={styles.searchHint} />}
        </div>
        {sort}
        {children && (
          <button
            type="button"
            className={`${styles.trayToggle} ${condensed ? "" : styles.trayToggleOpen}`}
            aria-expanded={!condensed}
            aria-controls={trayId}
            aria-keyshortcuts="f"
            title={condensed ? "Show filters (f)" : "Hide filters (f)"}
            onClick={() => setMode(condensed ? "expanded" : "manual")}
          >
            <FiSliders aria-hidden="true" />
            Filters
            {activeCount > 0 && (
              <span className={styles.trayCount}>
                {activeCount}
                <span className="visually-hidden"> active</span>
              </span>
            )}
          </button>
        )}
      </div>

      {/* Folded away (and out of the Tab order) in focus mode. */}
      <div id={trayId} className={styles.tray} inert={condensed}>
        <div className={styles.trayInner}>
          {children}
          <div className={styles.resultBar}>
            <span aria-live="polite">{resultLabel}</span>
            {onClear && (
              <button type="button" className={styles.linkButton} onClick={onClear}>
                Clear filters
              </button>
            )}
            {actions && <span className={styles.resultActions}>{actions}</span>}
          </div>
        </div>
      </div>
    </div>
  );
};

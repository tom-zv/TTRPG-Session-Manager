import { useId, useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent } from "react";
import { FiArrowLeft, FiArrowRight, FiChevronDown, FiColumns, FiFileText, FiPlus, FiX } from "react-icons/fi";
import { useLocation } from "react-router-dom";
import { Button } from "src/components/Button/Button.js";
import { Popover } from "src/components/Popover/Popover.js";
import { useContextMenu } from "src/pages/Compendium/components/ActionMenu/useContextMenu.js";
import { allowNoteDrop, NOTE_TAB_MIME, readNoteDragPayload, type NoteDragPayload } from "../services/noteDrag.js";
import type { NoteHistoryDirection, NotePane } from "../services/workspaceState.js";
import styles from "./Notes.module.css";

const COMPACT_TAB_BAR_WIDTH = 320;

const tabNameOf = (path: string | null) =>
  path === null ? "New tab" : path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/, "");

interface NoteTabBarProps {
  pane: NotePane;
  dirtyTabIds: ReadonlySet<string>;
  /** `replace` is set for keyboard selection, which should not add a history entry per tab. */
  onSelectTab: (tabId: string, replace?: boolean) => void;
  onNavigateHistory: (direction: NoteHistoryDirection) => void;
  onCloseTab: (tabId: string) => void;
  onCloseTabs: (tabIds: readonly string[]) => void;
  onSplitWithNote?: (path: string) => void;
  onNewTab: () => void;
  onNoteDrop: (payload: NoteDragPayload, toIndex: number) => void;
  isActivePane?: boolean;
  onSplitRight?: () => void;
  onClosePane?: () => void;
}

export function NoteTabBar({
  pane, dirtyTabIds, onSelectTab, onNavigateHistory, onCloseTab, onCloseTabs, onSplitWithNote, onNewTab, isActivePane, onSplitRight, onClosePane, onNoteDrop,
}: NoteTabBarProps) {
  const tabBar = useRef<HTMLDivElement>(null);
  const activeTab = useRef<HTMLButtonElement>(null);
  const tabList = useRef<HTMLDivElement>(null);
  const overflowTrigger = useRef<HTMLButtonElement>(null);
  const overflowOptions = useRef<HTMLDivElement>(null);
  const overflowId = useId();
  const isNotesPage = useLocation().pathname === "/notes";
  const [compact, setCompact] = useState(false);
  const [overflowing, setOverflowing] = useState(false);
  const [overflowOpen, setOverflowOpen] = useState(false);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const selectedTab = pane.tabs.find(tab => tab.id === pane.activeTabId);
  const showOverflow = compact || overflowing;
  if (overflowOpen && (!isNotesPage || !showOverflow)) setOverflowOpen(false);

  useLayoutEffect(() => {
    const bar = tabBar.current;
    const list = tabList.current;
    if (!bar || !list) return;
    const measure = () => {
      const { width } = bar.getBoundingClientRect();
      if (width === 0) return;
      setCompact(width <= COMPACT_TAB_BAR_WIDTH);
      // Count the trigger's space back so widening a pane can remove it as soon as the tabs fit.
      const availableWidth = list.clientWidth + (overflowTrigger.current?.offsetWidth ?? 0);
      setOverflowing(list.scrollWidth > availableWidth);

      // Scroll the tab strip only, even if a pane resize or keyboard shortcut clips the selection.
      const tab = activeTab.current?.parentElement?.getBoundingClientRect();
      if (!tab) return;
      const viewport = list.getBoundingClientRect();
      if (tab.left < viewport.left) list.scrollLeft += tab.left - viewport.left;
      else if (tab.right > viewport.right) list.scrollLeft += tab.right - viewport.right;
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    observer.observe(list);
    return () => observer.disconnect();
  }, [pane.activeTabId, pane.tabs]);

  useLayoutEffect(() => {
    if (!overflowOpen) return;
    const options = overflowOptions.current;
    (options?.querySelector<HTMLButtonElement>('[aria-current="true"]')
      ?? options?.querySelector<HTMLButtonElement>("button")
      ?? options)?.focus();
  }, [overflowOpen]);

  const tabMenu = useContextMenu<string>(tabId => {
    const index = pane.tabs.findIndex(({ id }) => id === tabId);
    const tab = pane.tabs[index];
    if (!tab) return null;
    const { path } = tab;
    const ids = pane.tabs.map(({ id }) => id);
    const others = ids.filter(id => id !== tabId);
    const after = ids.slice(index + 1);
    return {
      label: `Actions for ${tabNameOf(path)}`,
      items: [
        { label: "Close", icon: <FiX />, onSelect: () => onCloseTab(tabId) },
        ...(others.length > 0 ? [{ label: "Close others", onSelect: () => onCloseTabs(others) }] : []),
        ...(after.length > 0 && after.length < others.length ? [{ label: "Close tabs to the right", onSelect: () => onCloseTabs(after) }] : []),
        ...(path !== null && onSplitWithNote
          ? [{ label: "Split pane right", icon: <FiColumns />, ruleBefore: true, onSelect: () => onSplitWithNote(path) }]
          : []),
      ],
    };
  });

  const runPaneAction = (action: () => void) => {
    setOverflowOpen(false);
    overflowTrigger.current?.focus();
    action();
  };

  const insertionIndexAt = (clientX: number) => {
    const items = Array.from(tabList.current?.children ?? []);
    const next = items.findIndex(item => {
      const { left, width } = item.getBoundingClientRect();
      return clientX < left + width / 2;
    });
    return next === -1 ? items.length : next;
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    setDropIndex(null);
    if (!allowNoteDrop(event)) return;
    const payload = readNoteDragPayload(event.dataTransfer);
    if (payload) onNoteDrop(payload, insertionIndexAt(event.clientX));
  };
  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const { tabs } = pane;
    let next: number;
    switch (event.key) {
      case "ArrowLeft": next = (index + tabs.length - 1) % tabs.length; break;
      case "ArrowRight": next = (index + 1) % tabs.length; break;
      case "Home": next = 0; break;
      case "End": next = tabs.length - 1; break;
      case "Delete":
        event.preventDefault();
        onCloseTab(tabs[index]!.id);
        return;
      default: return;
    }
    event.preventDefault();
    const tabId = tabs[next]!.id;
    document.getElementById(`notes-tab-${tabId}`)?.focus({ preventScroll: true });
    onSelectTab(tabId, true);
  };

  return (
    <div
      ref={tabBar}
      className={styles.tabBar}
      data-active-pane={isActivePane}
      data-compact={compact || undefined}
      onDragOver={event => {
        if (allowNoteDrop(event)) setDropIndex(insertionIndexAt(event.clientX));
      }}
      onDragLeave={event => {
        const next = event.relatedTarget;
        if (!(next instanceof Node) || !event.currentTarget.contains(next)) setDropIndex(null);
      }}
      onDragEnd={() => setDropIndex(null)}
      onDrop={onDrop}
    >
      <div className={styles.tabHistory} role="group" aria-label="Active tab history">
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          icon={<FiArrowLeft aria-hidden="true" />}
          aria-label="Back"
          aria-keyshortcuts="Shift+ArrowLeft"
          title="Back in this tab (Shift+←)"
          disabled={!selectedTab?.back.length}
          data-keep-active-pane
          onClick={() => onNavigateHistory("back")}
        />
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          icon={<FiArrowRight aria-hidden="true" />}
          aria-label="Forward"
          aria-keyshortcuts="Shift+ArrowRight"
          title="Forward in this tab (Shift+→)"
          disabled={!selectedTab?.forward.length}
          data-keep-active-pane
          onClick={() => onNavigateHistory("forward")}
        />
      </div>
      <div
        className={styles.tabList}
        ref={tabList}
        role="tablist"
        aria-label="Open notes"
        data-drop-empty={(dropIndex === 0 && pane.tabs.length === 0) || undefined}
      >
        {pane.tabs.map((tab, index) => {
          const name = tabNameOf(tab.path);
          const selected = tab.id === pane.activeTabId;
          const dirty = dirtyTabIds.has(tab.id);
          return (
            <div
              key={tab.id}
              className={styles.tabItem}
              data-selected={selected}
              data-drop-before={dropIndex === index || undefined}
              data-drop-after={(dropIndex === pane.tabs.length && index === pane.tabs.length - 1) || undefined}
              role="presentation"
              onContextMenu={event => tabMenu.open(event, tab.id)}
              onMouseDown={event => { if (event.button === 1) event.preventDefault(); }}
              onAuxClick={event => {
                if (event.button !== 1) return;
                event.preventDefault();
                onCloseTab(tab.id);
              }}
            >
              <button
                type="button"
                className={styles.tabButton}
                role="tab"
                id={`notes-tab-${tab.id}`}
                ref={selected ? activeTab : undefined}
                aria-selected={selected}
                aria-controls={`notes-panel-${tab.id}`}
                tabIndex={selected ? 0 : -1}
                title={tab.path ?? name}
                data-dirty={dirty || undefined}
                draggable
                onDragStart={event => {
                  event.dataTransfer.setData(NOTE_TAB_MIME, JSON.stringify({ tabId: tab.id, paneId: pane.id, path: tab.path }));
                  event.dataTransfer.effectAllowed = "move";
                }}
                onClick={() => onSelectTab(tab.id)}
                onKeyDown={event => onTabKeyDown(event, index)}
              >
                <FiFileText aria-hidden="true" />
                <span className={styles.tabName}>{name}</span>
                {dirty && <span className={styles.dirtyDot} aria-hidden="true" />}
              </button>
              <Button
                variant="ghost"
                size="sm"
                iconOnly
                className={styles.tabCloseButton}
                icon={<FiX aria-hidden="true" />}
                aria-label={`Close ${name}`}
                // One Tab stop per tab list: only the selected tab's close button; Delete closes any focused tab.
                tabIndex={selected ? 0 : -1}
                data-keep-active-pane
                onClick={() => onCloseTab(tab.id)}
              />
            </div>
          );
        })}
      </div>
      <Button
        variant="ghost"
        size="sm"
        iconOnly
        icon={<FiPlus aria-hidden="true" />}
        aria-label="New tab"
        aria-keyshortcuts="t"
        title="New tab (t)"
        onClick={onNewTab}
      />
      {tabMenu.menu}
      <div className={styles.paneActions}>
        {showOverflow && (
          <Button
            ref={overflowTrigger}
            variant="ghost"
            size="sm"
            iconOnly
            icon={<FiChevronDown aria-hidden="true" />}
            aria-label="Tabs and pane options"
            aria-haspopup="dialog"
            aria-expanded={overflowOpen}
            aria-controls={overflowOpen ? overflowId : undefined}
            title="Tabs and pane options"
            data-keep-active-pane
            onClick={() => setOverflowOpen(open => !open)}
          />
        )}
        {overflowOpen && isNotesPage && (
          <Popover
            id={overflowId}
            label="Tabs and pane options"
            anchorRef={overflowTrigger}
            className={styles.tabOverflow}
            onClose={() => setOverflowOpen(false)}
          >
            <div ref={overflowOptions} className={styles.tabOverflowOptions} tabIndex={-1}>
              {pane.tabs.map(tab => (
                <Button
                  key={tab.id}
                  variant="ghost"
                  size="sm"
                  title={tab.path ?? undefined}
                  aria-current={tab.id === pane.activeTabId || undefined}
                  onClick={() => {
                    setOverflowOpen(false);
                    document.getElementById(`notes-tab-${tab.id}`)?.focus({ preventScroll: true });
                    onSelectTab(tab.id);
                  }}
                >
                  <span>{tabNameOf(tab.path)}</span>
                  {dirtyTabIds.has(tab.id) && <span className={styles.dirtyDot} role="img" aria-label="Unsaved changes" />}
                </Button>
              ))}
              {compact && (
                <div role="group" aria-label="Pane actions" className={styles.tabOverflowCommands}>
                  {pane.activeTabId !== null && (
                    <Button variant="ghost" size="sm" onClick={() => runPaneAction(() => onCloseTab(pane.activeTabId!))}>
                      Close active tab
                    </Button>
                  )}
                  {onSplitRight && (
                    <Button variant="ghost" size="sm" onClick={() => runPaneAction(onSplitRight)}>Split pane right</Button>
                  )}
                  {onClosePane && (
                    <Button variant="ghost" size="sm" onClick={() => runPaneAction(onClosePane)}>Close pane</Button>
                  )}
                </div>
              )}
            </div>
          </Popover>
        )}
        {!compact && (
          <>
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              icon={<FiColumns aria-hidden="true" />}
              aria-label="Split pane right"
              aria-keyshortcuts="s"
              title="Split pane right (s)"
              disabled={onSplitRight === undefined}
              onClick={onSplitRight}
            />
            {onClosePane && (
              <Button
                variant="ghost"
                size="sm"
                iconOnly
                icon={<FiX aria-hidden="true" />}
                aria-label="Close pane"
                title="Close pane"
                data-keep-active-pane
                onClick={onClosePane}
              />
            )}
          </>
        )}
      </div>
    </div>
  );
}

import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent } from "react";
import { FiColumns, FiFileText, FiPlus, FiX } from "react-icons/fi";
import { Button } from "src/components/Button/Button.js";
import { allowNoteDrop, NOTE_TAB_MIME, readNoteDragPayload, type NoteDragPayload } from "../services/noteDrag.js";
import type { NotePane } from "../services/workspaceState.js";
import styles from "./Notes.module.css";

interface NoteTabBarProps {
  pane: NotePane;
  dirtyTabIds: ReadonlySet<string>;
  /** `replace` is set for keyboard selection, which should not add a history entry per tab. */
  onSelectTab: (tabId: string, replace?: boolean) => void;
  onCloseTab: (tabId: string) => void;
  onNewTab: () => void;
  onNoteDrop: (payload: NoteDragPayload, toIndex: number) => void;
  isActivePane?: boolean;
  onSplitRight?: () => void;
  onClosePane?: () => void;
}

export function NoteTabBar({
  pane, dirtyTabIds, onSelectTab, onCloseTab, onNewTab, isActivePane, onSplitRight, onClosePane, onNoteDrop,
}: NoteTabBarProps) {
  const activeTab = useRef<HTMLButtonElement>(null);
  const tabList = useRef<HTMLDivElement>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);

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
  useEffect(() => {
    activeTab.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [pane.activeTabId]);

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
    document.getElementById(`notes-tab-${tabId}`)?.focus();
    onSelectTab(tabId, true);
  };

  return (
    <div
      className={styles.tabBar}
      data-active-pane={isActivePane}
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
      <div
        className={styles.tabList}
        ref={tabList}
        role="tablist"
        aria-label="Open notes"
        data-drop-empty={(dropIndex === 0 && pane.tabs.length === 0) || undefined}
      >
        {pane.tabs.map((tab, index) => {
          const name = tab.path === null ? "New tab" : tab.path.slice(tab.path.lastIndexOf("/") + 1).replace(/\.md$/, "");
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
      <div className={styles.paneActions}>
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          icon={<FiPlus aria-hidden="true" />}
          aria-label="New tab"
          title="New tab"
          onClick={onNewTab}
        />
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          icon={<FiColumns aria-hidden="true" />}
          aria-label="Split pane right"
          title="Split pane right"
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
      </div>
    </div>
  );
}

import { useEffect, useRef, type KeyboardEvent } from "react";
import { FiColumns, FiFileText, FiPlus, FiX } from "react-icons/fi";
import { Button } from "src/components/Button/Button.js";
import type { NotePane } from "../services/workspaceState.js";
import styles from "./Notes.module.css";

interface NoteTabBarProps {
  pane: NotePane;
  dirtyTabIds: ReadonlySet<string>;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onNewTab: () => void;
  isActivePane?: boolean;
  onSplitRight?: () => void;
  onClosePane?: () => void;
}

export function NoteTabBar({
  pane, dirtyTabIds, onSelectTab, onCloseTab, onNewTab, isActivePane, onSplitRight, onClosePane,
}: NoteTabBarProps) {
  const activeTab = useRef<HTMLButtonElement>(null);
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
      default: return;
    }
    event.preventDefault();
    const tabId = tabs[next]!.id;
    document.getElementById(`notes-tab-${tabId}`)?.focus();
    onSelectTab(tabId);
  };

  return (
    <div className={styles.tabBar} data-active-pane={isActivePane}>
      <div className={styles.tabList} role="tablist" aria-label="Open notes">
        {pane.tabs.map((tab, index) => {
          const name = tab.path === null ? "New tab" : tab.path.slice(tab.path.lastIndexOf("/") + 1).replace(/\.md$/, "");
          const selected = tab.id === pane.activeTabId;
          const dirty = dirtyTabIds.has(tab.id);
          return (
            <div
              key={tab.id}
              className={styles.tabItem}
              data-selected={selected}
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

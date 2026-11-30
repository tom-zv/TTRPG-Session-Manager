import { useCallback, type ComponentProps, type SetStateAction, type SyntheticEvent } from "react";
import type { NoteEditSession, NoteTabSession } from "../services/noteTabSession.js";
import type { NotePane as Pane } from "../services/workspaceState.js";
import { NoteTabBar } from "./NoteTabBar.js";
import { NoteView } from "./NoteView.js";
import styles from "./Notes.module.css";

export type PaneViewProps = Omit<ComponentProps<typeof NoteView>, "path" | "isVisible" | "tabSession" | "onUnsavedChange">;

interface NotePaneProps {
  pane: Pane;
  index: number;
  viewProps: PaneViewProps;
  dirtyTabIds: ReadonlySet<string>;
  tabSessions: ReadonlyMap<string, NoteTabSession>;
  onEditSessionChange: (tabId: string, update: SetStateAction<NoteEditSession | null>) => void;
  isActivePane?: boolean;
  onActivatePane: () => void;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onNewTab: () => void;
  onSplitRight?: () => void;
  onClosePane?: () => void;
}

interface NoteTabBodyProps extends PaneViewProps {
  tabId: string;
  path: string | null;
  isVisible: boolean;
  session: NoteTabSession;
  onEditSessionChange: NotePaneProps["onEditSessionChange"];
}

function NoteTabBody({ tabId, isVisible, session, onEditSessionChange, ...viewProps }: NoteTabBodyProps) {
  const updateEdit = useCallback((update: SetStateAction<NoteEditSession | null>) => {
    onEditSessionChange(tabId, update);
  }, [onEditSessionChange, tabId]);
  return (
    <div
      role="tabpanel"
      id={`notes-panel-${tabId}`}
      aria-labelledby={`notes-tab-${tabId}`}
      className={styles.tabBody}
      hidden={!isVisible}
      tabIndex={0}
    >
      <NoteView {...viewProps} isVisible={isVisible} tabSession={{ session, updateEdit }} />
    </div>
  );
}

export function NotePane({
  pane, index, viewProps, dirtyTabIds, tabSessions, onEditSessionChange, isActivePane,
  onActivatePane, onSelectTab, onCloseTab, onNewTab, onSplitRight, onClosePane,
}: NotePaneProps) {
  const activateFromPane = (event: SyntheticEvent<HTMLElement>) => {
    const { target, currentTarget } = event;
    if (!(target instanceof Element) || !currentTarget.contains(target)) return;
    // Switching tabs activates the pane in one action. Closing an inactive pane keeps the current pane.
    if (target.closest('[role="tab"][aria-selected="false"], [data-keep-active-pane]')) return;
    onActivatePane();
  };

  return (
    <section
      className={styles.notePane}
      aria-label={`Pane ${index + 1}`}
      onClickCapture={activateFromPane}
      onFocusCapture={activateFromPane}
    >
      <NoteTabBar
        pane={pane}
        dirtyTabIds={dirtyTabIds}
        onSelectTab={onSelectTab}
        onCloseTab={onCloseTab}
        onNewTab={onNewTab}
        isActivePane={isActivePane}
        onSplitRight={onSplitRight}
        onClosePane={onClosePane}
      />
      {pane.tabs.map(tab => (
        <NoteTabBody
          key={tab.id}
          {...viewProps}
          tabId={tab.id}
          path={tab.path}
          isVisible={tab.id === pane.activeTabId}
          session={tabSessions.get(tab.id)!}
          onEditSessionChange={onEditSessionChange}
        />
      ))}
      {pane.activeTabId === null && <NoteView {...viewProps} path={null} />}
    </section>
  );
}

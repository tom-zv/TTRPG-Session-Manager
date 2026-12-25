import { useRef, useState, useSyncExternalStore, type ComponentProps, type DragEvent, type SyntheticEvent } from "react";
import {
  allowNoteDrop, computePaneDropZone, hasNoteDragPayload, NOTE_TAB_MIME, readNoteDragPayload,
  type NoteDragPayload, type PaneDropZone,
} from "../services/noteDrag.js";
import type { NoteTabSession } from "../services/noteTabSession.js";
import type { NoteArrival, NoteHistoryDirection, NotePane as Pane, SplitSide } from "../services/workspaceState.js";
import { NoteTabBar } from "./NoteTabBar.js";
import { NoteView } from "./NoteView.js";
import styles from "./Notes.module.css";

type PaneViewProps =
  Omit<ComponentProps<typeof NoteView>, "path" | "arrival" | "isVisible" | "tabSession" | "onUnsavedChange">;

interface NotePaneProps {
  pane: Pane;
  index: number;
  viewProps: PaneViewProps;
  dirtyTabIds: ReadonlySet<string>;
  tabSessions: ReadonlyMap<string, NoteTabSession>;
  isActivePane?: boolean;
  onActivatePane: () => void;
  onSelectTab: (tabId: string, replace?: boolean) => void;
  onNavigateHistory: (direction: NoteHistoryDirection) => void;
  onCloseTab: (tabId: string) => void;
  onCloseTabs: (tabIds: readonly string[]) => void;
  /** Shows a tab's note in a pane to the right too; none when no more panes fit. */
  onSplitWithNote?: (path: string) => void;
  onNewTab: () => void;
  canSplitOnDrop: () => boolean;
  onDropOpenNote: (path: string, toIndex?: number) => void;
  onDropSplitNote: (path: string, side: SplitSide) => void;
  onDropMoveTab: (fromPaneId: string, tabId: string, toIndex?: number, side?: SplitSide) => void;
  onDropReorderTab: (fromIndex: number, toIndex: number) => void;
  onSplitRight?: () => void;
  onClosePane?: () => void;
}

interface NoteTabBodyProps extends PaneViewProps {
  tabId: string;
  path: string | null;
  arrival?: NoteArrival;
  isVisible: boolean;
  session: NoteTabSession;
}

function NoteTabBody({ tabId, isVisible, session, ...viewProps }: NoteTabBodyProps) {
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot);
  return (
    <div
      role="tabpanel"
      id={`notes-panel-${tabId}`}
      aria-labelledby={`notes-tab-${tabId}`}
      className={styles.tabBody}
      hidden={!isVisible}
      tabIndex={0}
    >
      <NoteView {...viewProps} isVisible={isVisible} tabSession={{ ...session, state }} />
    </div>
  );
}

export function NotePane({
  pane, index, viewProps, dirtyTabIds, tabSessions, isActivePane,
  onActivatePane, onSelectTab, onCloseTab, onCloseTabs, onSplitWithNote, onNewTab, onSplitRight, onClosePane,
  onNavigateHistory,
  canSplitOnDrop, onDropOpenNote, onDropSplitNote, onDropMoveTab, onDropReorderTab,
}: NotePaneProps) {
  const dragDepth = useRef(0);
  const draggingOwnOnlyTab = useRef(false);
  const [dropZone, setDropZone] = useState<PaneDropZone | null>(null);

  const zoneAt = (event: DragEvent<HTMLElement>) => computePaneDropZone(
    event.clientX,
    event.currentTarget.getBoundingClientRect(),
    canSplitOnDrop() && !(draggingOwnOnlyTab.current && event.dataTransfer.types.includes(NOTE_TAB_MIME)),
  );

  const clearDropPreview = () => {
    dragDepth.current = 0;
    setDropZone(null);
  };

  const dropOnTabBar = (payload: NoteDragPayload, toIndex: number) => {
    if (payload.kind === "note") {
      onDropOpenNote(payload.path, toIndex);
    } else if (payload.paneId !== pane.id) {
      onDropMoveTab(payload.paneId, payload.tabId, toIndex);
    } else {
      const fromIndex = pane.tabs.findIndex(tab => tab.id === payload.tabId);
      // The pointer marks a gap in the original list. Removing the source shifts later gaps left.
      if (fromIndex !== -1) onDropReorderTab(fromIndex, toIndex > fromIndex ? toIndex - 1 : toIndex);
    }
  };

  const dropOnPane = (event: DragEvent<HTMLElement>) => {
    clearDropPreview();
    // The tab bar handles its own drops first.
    if (event.defaultPrevented || !allowNoteDrop(event)) return;
    const payload = readNoteDragPayload(event.dataTransfer);
    if (!payload) return;
    const zone = zoneAt(event);
    const side = zone === "center" ? undefined : zone === "split-left" ? "left" : "right";
    if (payload.kind === "tab") onDropMoveTab(payload.paneId, payload.tabId, undefined, side);
    else if (side) onDropSplitNote(payload.path, side);
    else onDropOpenNote(payload.path);
  };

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
      onDragStart={event => {
        draggingOwnOnlyTab.current = pane.tabs.length === 1 && event.dataTransfer.types.includes(NOTE_TAB_MIME);
      }}
      onDragEnd={() => {
        draggingOwnOnlyTab.current = false;
        clearDropPreview();
      }}
      onDragEnter={event => {
        if (hasNoteDragPayload(event.dataTransfer)) dragDepth.current += 1;
      }}
      onDragOver={event => {
        if (event.defaultPrevented) setDropZone(null);
        else if (allowNoteDrop(event)) setDropZone(zoneAt(event));
      }}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDropZone(null);
      }}
      onDrop={dropOnPane}
    >
      <NoteTabBar
        pane={pane}
        dirtyTabIds={dirtyTabIds}
        onSelectTab={onSelectTab}
        onNavigateHistory={onNavigateHistory}
        onCloseTab={onCloseTab}
        onCloseTabs={onCloseTabs}
        onSplitWithNote={onSplitWithNote}
        onNewTab={onNewTab}
        onNoteDrop={dropOnTabBar}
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
          arrival={tab.arrival}
          isVisible={tab.id === pane.activeTabId}
          session={tabSessions.get(tab.id)!}
        />
      ))}
      {pane.activeTabId === null && <NoteView {...viewProps} path={null} />}
      {dropZone && <div className={styles.paneDropPreview} data-drop-zone={dropZone} aria-hidden="true" />}
    </section>
  );
}

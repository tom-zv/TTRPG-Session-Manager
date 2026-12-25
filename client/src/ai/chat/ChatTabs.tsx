import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { LuChevronDown, LuCopyX, LuEllipsis, LuHistory, LuLock, LuPanelRightClose, LuPencil, LuPlus, LuSettings, LuX } from "react-icons/lu";
import { Button } from "src/components/Button/Button.js";
import { Popover } from "src/components/Popover/Popover.js";
import { ActionMenu, type ActionMenuItem } from "src/pages/Compendium/components/ActionMenu/ActionMenu.js";
import { VAULT_MENU_LOOK } from "src/pages/Notes/components/VaultEntryRow.js";
import { chatTitle, RenameDialog } from "./Chats.js";
import { ProviderIcon } from "./icons.js";
import type { ChatMarkInfo } from "./tabs.js";
import type { TabInfo } from "./useChat.js";
import styles from "./ChatTabs.module.css";

export const ChatMark = ({ mark }: { mark: ChatMarkInfo | null }) =>
  mark && <span className={styles.mark} data-mark={mark.mark} role="img" aria-label={mark.label} title={mark.label} />;

interface ChatTabsProps {
  tabs: TabInfo[];
  activeId: string;
  onSelect: (id: string) => void;
  onNew: () => void;
  onClose: (id: string) => void;
  onCloseOthers: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onShowHistory: () => void;
  onOpenSettings: () => void;
  onLockNow: () => void;
  /** Takes the panel off the page; its answers go on. */
  onHide: () => void;
  /** The button that opened the AI settings, to get the focus back. */
  moreRef: RefObject<HTMLButtonElement | null>;
}

/** Scrolls the strip so that all of the selected tab is in it. */
function showSelected(list: HTMLElement): void {
  const tab = list.querySelector<HTMLElement>('[data-selected="true"]');
  if (!tab) return;
  const left = tab.offsetLeft - list.offsetLeft;
  if (left < list.scrollLeft) list.scrollLeft = left;
  else if (left + tab.offsetWidth > list.scrollLeft + list.clientWidth) list.scrollLeft = left + tab.offsetWidth - list.clientWidth;
}

export const ChatTabs = ({ tabs, activeId, onSelect, onNew, onClose, onCloseOthers, onRename, onShowHistory, onOpenSettings, onLockNow, onHide, moreRef }: ChatTabsProps) => {
  const strip = useRef<HTMLDivElement>(null);
  const listButton = useRef<HTMLButtonElement>(null);
  const [isCut, setIsCut] = useState(false);
  const [isListed, setIsListed] = useState(false);
  const [menuAt, setMenuAt] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const renamed = tabs.find(tab => tab.id === renaming);
  const active = tabs.find(tab => tab.id === activeId);
  if (isListed && !isCut) setIsListed(false);

  useLayoutEffect(() => {
    const list = strip.current;
    if (!list) return;
    const measure = () => setIsCut(list.scrollWidth > list.clientWidth + (listButton.current?.offsetWidth ?? 0) + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    return () => observer.disconnect();
  }, [tabs]);
  useEffect(() => {
    const list = strip.current;
    if (!list) return;
    showSelected(list);
    // A panel made narrower would leave it half out of sight.
    const observer = new ResizeObserver(() => showSelected(list));
    observer.observe(list);
    return () => observer.disconnect();
  }, [activeId, tabs.length, isCut]);

  const focusTab = (id: string) => requestAnimationFrame(() => document.getElementById(`ai-tab-${id}`)?.focus());
  const onKeyDown = (event: KeyboardEvent, index: number) => {
    const target = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: tabs.length - 1 }[event.key];
    const tab = tabs[index]!;
    if (target !== undefined) {
      const next = tabs[(target + tabs.length) % tabs.length]!;
      onSelect(next.id);
      focusTab(next.id);
    } else if (event.key === "Delete") {
      onClose(tab.id);
      const next = tabs[index + 1] ?? tabs[index - 1];
      if (next) focusTab(next.id);
    } else if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) setMenuAt(tab.id);
    else return;
    event.preventDefault();
  };
  // A chat the server does not know yet has no name to change.
  const tabItems = (tab: TabInfo): ActionMenuItem[] => [
    { label: "Rename chat", icon: <LuPencil />, disabled: tab.id.startsWith("+"), onSelect: () => setRenaming(tab.id) },
    { label: "Close tab", icon: <LuX />, onSelect: () => onClose(tab.id) },
    { label: "Close other tabs", icon: <LuCopyX />, disabled: tabs.length < 2, onSelect: () => onCloseOthers(tab.id) },
  ];
  // Asked about in the list button's own mark: a tab outside the strip that waits for an answer.
  const asks = tabs.some(tab => tab.id !== activeId && tab.state === "asking");

  return (
    <div className={styles.bar}>
      <div ref={strip} className={styles.strip} role="tablist" aria-label="Open chats">
        {tabs.map((tab, index) => {
          const isSelected = tab.id === activeId;
          const title = chatTitle(tab.title);
          return (
            <div
              key={tab.id}
              className={styles.tab}
              data-selected={isSelected}
              role="presentation"
              title={title}
              onMouseDown={event => { if (event.button === 1) event.preventDefault(); }}
              onAuxClick={event => { if (event.button === 1) onClose(tab.id); }}
              onContextMenu={event => { event.preventDefault(); setMenuAt(tab.id); }}
            >
              <button
                type="button"
                role="tab"
                id={`ai-tab-${tab.id}`}
                className={styles.tabButton}
                aria-selected={isSelected}
                aria-controls="ai-chat-body"
                tabIndex={isSelected ? 0 : -1}
                onClick={() => onSelect(tab.id)}
                onKeyDown={event => onKeyDown(event, index)}
              >
                <ProviderIcon providerId={tab.providerId} />
                <span className={styles.title}>{title}</span>
                <ChatMark mark={tab.mark} />
              </button>
              <button type="button" className={styles.close} aria-label={`Close ${title}`} title="Close tab" tabIndex={isSelected ? 0 : -1} onClick={() => onClose(tab.id)}>
                <LuX aria-hidden="true" />
              </button>
              {menuAt === tab.id && <TabMenu id={tab.id} title={title} items={tabItems(tab)} onClose={() => setMenuAt(null)} />}
            </div>
          );
        })}
      </div>
      {isCut && (
        <span className={styles.listed} data-asks={asks || undefined}>
          <Button ref={listButton} variant="ghost" size="sm" iconOnly icon={<LuChevronDown aria-hidden="true" />} aria-label={asks ? "All open chats, one waits for your answer" : "All open chats"} title="All open chats" aria-haspopup="dialog" aria-expanded={isListed} onClick={() => setIsListed(open => !open)} />
        </span>
      )}
      {isListed && (
        <Popover id="ai-open-chats" label="Open chats" anchorRef={listButton} align="end" className={styles.popover} onClose={() => setIsListed(false)}>
          {tabs.map(tab => (
            <button key={tab.id} type="button" className={styles.entry} aria-current={tab.id === activeId || undefined} onClick={() => { setIsListed(false); onSelect(tab.id); }}>
              <ProviderIcon providerId={tab.providerId} />
              <span>{chatTitle(tab.title)}</span>
              <ChatMark mark={tab.mark} />
            </button>
          ))}
        </Popover>
      )}
      <Button variant="ghost" size="sm" iconOnly icon={<LuPlus aria-hidden="true" />} aria-label="New chat" title="New chat" onClick={onNew} />
      <div className={styles.actions}>
        <Button variant="ghost" size="sm" iconOnly icon={<LuHistory aria-hidden="true" />} aria-label="All chats" title="All chats" aria-haspopup="dialog" onClick={onShowHistory} />
        <ActionMenu
            triggerRef={moreRef}
            label="More"
            icon={<LuEllipsis aria-hidden="true" />}
            triggerClassName="btn btn-ghost btn-sm btn-icon"
            floating
            look={VAULT_MENU_LOOK}
            items={[...(active ? tabItems(active) : []), { label: "AI settings", icon: <LuSettings />, ruleBefore: true, onSelect: onOpenSettings }, { label: "Lock now", icon: <LuLock />, onSelect: onLockNow }]}
          />
        <Button variant="ghost" size="sm" iconOnly icon={<LuPanelRightClose aria-hidden="true" />} aria-label="Hide chat" title="Hide chat" onClick={onHide} />
      </div>
      {renamed && <RenameDialog title={chatTitle(renamed.title)} onSave={title => onRename(renamed.id, title)} onClose={() => setRenaming(null)} />}
    </div>
  );
};

const TabMenu = ({ id, title, items, onClose }: { id: string; title: string; items: ActionMenuItem[]; onClose: () => void }) => {
  const anchor = useRef<HTMLElement>(document.getElementById(`ai-tab-${id}`));
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => { panel.current?.querySelector("button")?.focus(); }, []);
  return (
    <Popover
      id={`ai-tab-menu-${id}`}
      label={`Actions for ${title}`}
      anchorRef={anchor}
      className={styles.popover}
      onClose={onClose}
      onKeyDown={event => {
        const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
        if (step === 0) return;
        event.preventDefault();
        const buttons = [...event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled)")];
        buttons[(buttons.indexOf(document.activeElement as HTMLElement) + step + buttons.length) % buttons.length]?.focus();
      }}
    >
      <div ref={panel}>
        {items.map(item => (
          <button key={item.label} type="button" className={styles.entry} disabled={item.disabled} onClick={() => { onClose(); item.onSelect?.(); }}>{item.icon}<span>{item.label}</span></button>
        ))}
      </div>
    </Popover>
  );
};

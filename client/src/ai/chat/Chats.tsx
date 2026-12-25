import { useEffect, useRef, useState, type ReactNode } from "react";
import { LuMessageSquare, LuPencil, LuTrash } from "react-icons/lu";
import { MAX_AI_TITLE_LENGTH, type AiChatSummary } from "shared/domain/ai/chat.js";
import { Badge } from "src/components/Badge/Badge.js";
import { Button } from "src/components/Button/Button.js";
import { ConfirmDialog } from "src/components/ConfirmDialog/ConfirmDialog.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { FormErrorAlert } from "src/components/FormControls/index.js";
import { useContextMenu } from "src/pages/Compendium/components/ActionMenu/useContextMenu.js";
import { ProviderIcon } from "./icons.js";
import styles from "./Chats.module.css";

export const chatTitle = (title: string | null) => title ?? "New chat";
/** More than these are found in All chats. */
const RECENT = 6;

function timeAgo(iso: string): string {
  const then = new Date(iso);
  const minutes = Math.floor((Date.now() - then.getTime()) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} h ago`;
  const days = Math.floor(minutes / (24 * 60));
  if (days < 7) return days === 1 ? "yesterday" : `${days} days ago`;
  return then.toLocaleDateString([], { day: "numeric", month: "short", year: then.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
}

/** A chat without messages: who answers, and the chats that are not open in a tab. */
export const EmptyChat = ({ providerId, providerName, recent, error, onOpen, onShowAll }: {
  providerId: string; providerName: string; recent: AiChatSummary[]; error: string | undefined; onOpen: (id: string) => void; onShowAll: () => void;
}) => (
  <div className={styles.empty}>
    <div className={styles.welcome}>
      <span className={styles.emblem}><ProviderIcon providerId={providerId} size={20} /></span>
      <strong>{providerName}</strong>
      <span>Ask anything · @ for notes · / for commands</span>
    </div>
    <FormErrorAlert error={error} />
    {recent.length > 0 && (
      <section className={styles.recent} aria-labelledby="ai-recent">
        <div className={styles.recentHead}>
          <h3 id="ai-recent">Recent chats</h3>
          <Button variant="ghost" size="sm" onClick={onShowAll}>View all</Button>
        </div>
        <ul>
          {recent.slice(0, RECENT).map(chat => (
            <li key={chat.id}>
              <button type="button" className={styles.recentChat} title={chatTitle(chat.title)} onClick={() => onOpen(chat.id)}>
                <ProviderIcon providerId={chat.providerId} />
                <span className={styles.title}>{chatTitle(chat.title)}</span>
                <span className={styles.time}>{timeAgo(chat.updatedAt)}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>
    )}
  </div>
);

export const RenameDialog = ({ title, onSave, onClose }: { title: string; onSave: (title: string) => void; onClose: () => void }): ReactNode => {
  const [text, setText] = useState(title);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => { field.current?.select(); }, []);
  return (
    <Dialog isOpen onClose={onClose} title="Rename chat" initialFocusRef={field}>
      <form
        className={styles.rename}
        onSubmit={event => {
          event.preventDefault();
          onSave(text.trim());
          onClose();
        }}
      >
        <input ref={field} type="text" aria-label="Name" value={text} maxLength={MAX_AI_TITLE_LENGTH} onChange={event => setText(event.target.value)} />
        <div className="dialog-buttons">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={text.trim() === ""}>Rename</Button>
        </div>
      </form>
    </Dialog>
  );
};

/** Every chat, to open, rename or delete. */
export const HistoryDialog = ({ chats, openIds, providerNames, onOpen, onRename, onDelete, onClose }: {
  chats: AiChatSummary[];
  openIds: ReadonlySet<string>;
  providerNames: ReadonlyMap<string, string>;
  onOpen: (id: string) => void;
  onRename: (id: string, title: string) => void;
  /** Answers why it could not be deleted. */
  onDelete: (id: string) => Promise<string | null>;
  onClose: () => void;
}) => {
  const [query, setQuery] = useState("");
  const [renaming, setRenaming] = useState<AiChatSummary | null>(null);
  const [deleting, setDeleting] = useState<AiChatSummary | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const wanted = query.trim().toLowerCase();
  const shown = chats.filter(chat => chatTitle(chat.title).toLowerCase().includes(wanted));
  const open = (id: string) => { onClose(); onOpen(id); };
  const menu = useContextMenu<string>(id => {
    const chat = shown.find(other => other.id === id);
    return chat ? {
      label: `Actions for ${chatTitle(chat.title)}`,
      items: [
        { label: "Open", icon: <LuMessageSquare />, onSelect: () => open(id) },
        { label: "Rename", icon: <LuPencil />, onSelect: () => setRenaming(chat) },
        { label: "Delete", icon: <LuTrash />, danger: true, ruleBefore: true, onSelect: () => setDeleting(chat) },
      ],
    } : null;
  });
  return (
    <Dialog isOpen onClose={onClose} title="All chats" className={styles.dialog}>
      <input type="search" aria-label="Search chats" placeholder="Search chats" value={query} onChange={event => setQuery(event.target.value)} />
      <FormErrorAlert error={problem ?? undefined} />
      <ul className={styles.history}>
        {shown.map(chat => {
          const title = chatTitle(chat.title);
          return (
            <li key={chat.id} onContextMenu={event => menu.open(event, chat.id)}>
              <button type="button" className={styles.historyChat} onClick={() => open(chat.id)}>
                <ProviderIcon providerId={chat.providerId} />
                <span className={styles.historyText}>
                  <span className={styles.historyTitle}>{title}</span>
                  <span className={styles.time}>{providerNames.get(chat.providerId) ?? chat.providerId} · {timeAgo(chat.updatedAt)}</span>
                </span>
                {openIds.has(chat.id) && <Badge tone="accent">Open</Badge>}
              </button>
              <Button variant="ghost" size="sm" iconOnly icon={<LuPencil aria-hidden="true" />} aria-label={`Rename ${title}`} title="Rename" onClick={() => setRenaming(chat)} />
              <Button variant="danger-ghost" size="sm" iconOnly icon={<LuTrash aria-hidden="true" />} aria-label={`Delete ${title}`} title="Delete" onClick={() => setDeleting(chat)} />
            </li>
          );
        })}
      </ul>
      {menu.menu}
      {shown.length === 0 && <p className={styles.none}>{wanted ? "No chat has this in its name." : "No chats yet."}</p>}
      {renaming && <RenameDialog title={chatTitle(renaming.title)} onSave={title => onRename(renaming.id, title)} onClose={() => setRenaming(null)} />}
      <ConfirmDialog
        isOpen={deleting !== null}
        title="Delete chat?"
        message={`“${chatTitle(deleting?.title ?? null)}” and its messages will be gone. Changes it made to notes stay, but can no longer be undone here.`}
        confirmLabel="Delete"
        danger
        onConfirm={() => {
          const { id } = deleting!;
          setDeleting(null);
          setProblem(null);
          void onDelete(id).then(setProblem);
        }}
        onCancel={() => setDeleting(null)}
      />
    </Dialog>
  );
};

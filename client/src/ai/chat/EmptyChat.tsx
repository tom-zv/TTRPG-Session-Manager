import type { AiChatSummary } from "shared/domain/ai/chat.js";
import { FormErrorAlert } from "src/components/FormControls/index.js";
import { ProviderIcon } from "./icons.js";
import styles from "./Chats.module.css";

export const chatTitle = (title: string | null) => title ?? "New chat";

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

/** A chat without messages: who answers, and the chats of before. */
export const EmptyChat = ({ providerId, providerName, recent, error, onOpen }: {
  providerId: string; providerName: string; recent: AiChatSummary[]; error: string | undefined; onOpen: (id: string) => void;
}) => (
  <div className={styles.empty}>
    <div className={styles.welcome}>
      <span className={styles.emblem}><ProviderIcon providerId={providerId} size={20} /></span>
      <strong>{providerName}</strong>
      <span>Ask about your notes, or for a change in them</span>
    </div>
    <FormErrorAlert error={error} />
    {recent.length > 0 && (
      <section className={styles.recent} aria-labelledby="ai-recent">
        <div className={styles.recentHead}><h3 id="ai-recent">Recent chats</h3></div>
        <ul>
          {recent.map(chat => (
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

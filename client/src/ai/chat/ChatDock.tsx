import { useRef, useState } from "react";
import { LuMessageSquare } from "react-icons/lu";
import { Panel, Separator } from "react-resizable-panels";
import type { AiChatState } from "shared/domain/ai/chat.js";
import { Button } from "src/components/Button/Button.js";
import { useMediaQuery } from "src/hooks/useMediaQuery.js";
import { useAiLock } from "../useAiLock.js";
import type { AiChatArea } from "./area.js";
import { ChatPanel } from "./ChatPanel.js";
import { useChat } from "./useChat.js";
import styles from "./ChatPanel.module.css";

export interface AiChatDockProps {
  userId: number;
  area: AiChatArea;
}

const SHOWN_KEY = "ttrpg:ai:chatShown";
/** GM pages are made for a desktop. Below this the notes need all of it. */
const TOO_NARROW = "(max-width: 768px)";
const NARROW = "(max-width: 1200px)";

const MARKS: Record<AiChatState, { mark: string; label: string } | null> = {
  asking: { mark: "asking", label: "Waiting for your answer" },
  failed: { mark: "failed", label: "Failed" },
  working: { mark: "working", label: "Answering" },
  connecting: { mark: "working", label: "Starting" },
  idle: null,
};

const readShown = (): boolean => {
  const saved = localStorage.getItem(SHOWN_KEY);
  return saved ? saved === "true" : !window.matchMedia(NARROW).matches;
};

/**
 * The chat at the right of a page, or a narrow strip that shows it. Goes into a panel `Group` beside
 * the page's own panel. Hidden, it goes on listening, so the strip can tell when something waits.
 */
export const ChatDock = ({ userId, area }: AiChatDockProps) => {
  const { lock, unlock, store, reread } = useAiLock(userId);
  const [isShown, setIsShown] = useState(readShown);
  const [wasAsked, setWasAsked] = useState(false);
  const strip = useRef<HTMLButtonElement>(null);
  const isTooNarrow = useMediaQuery(TOO_NARROW);
  const isOpen = lock.data?.step === null;
  const shown = useChat({ userId, area, isOpen, onLock: next => void store(next), onRefused: () => void reread() });
  const { chat } = shown;
  /** The state of the chat when it was last seen. */
  const [seen, setSeen] = useState<string | null>(null);
  const last = chat?.messages.at(-1);
  const current = last ? `${last.id} ${last.role === "answer" ? last.state : ""}` : null;
  if (isShown && seen !== current) setSeen(current);

  const toggle = (next: boolean) => {
    localStorage.setItem(SHOWN_KEY, String(next));
    setIsShown(next);
    setWasAsked(true);
    if (!next) requestAnimationFrame(() => strip.current?.focus());
  };
  if (isTooNarrow) return null;
  if (!isShown) {
    const isUnseen = last?.role === "answer" && last.state !== "running" && seen !== current;
    const mark = (chat && MARKS[chat.state]) ?? (isUnseen ? { mark: "unseen", label: "Finished, not seen yet" } : null);
    return (
      <div className={styles.rail}>
        <Button ref={strip} variant="ghost" size="sm" iconOnly icon={<LuMessageSquare aria-hidden="true" />} aria-label="Show chat" title="Show chat" onClick={() => toggle(true)} />
        {mark && isOpen && <span className={styles.mark} data-mark={mark.mark} role="img" aria-label={mark.label} title={mark.label} />}
      </div>
    );
  }
  return (
    <>
      <Separator className={styles.handle} aria-label="Width of the chat" />
      <Panel id="chat" defaultSize="400px" minSize="320px" maxSize="50%" groupResizeBehavior="preserve-pixel-size">
        <ChatPanel area={area} lock={lock.data} lockError={lock.error?.message} unlock={unlock} shown={shown} takesFocus={wasAsked} onHide={() => toggle(false)} />
      </Panel>
    </>
  );
};

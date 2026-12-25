import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { LuChevronDown } from "react-icons/lu";
import type { AiAnswer, AiChat } from "shared/domain/ai/chat.js";
import { Button } from "src/components/Button/Button.js";
import type { AiChatArea } from "./area.js";
import { AnswerChanges } from "./ChangedNotes.js";
import { Message } from "./Message.js";
import type { ChatChanges } from "./useChanges.js";
import styles from "./MessageList.module.css";

/** Closer to the end than this, a scroll down goes on following. */
const NEAR_END = 35;

const Dots = () => (
  <span className={styles.dots} aria-hidden="true">
    {Array.from({ length: 9 }, (_, index) => <span key={index} />)}
  </span>
);

const RUNNING_WORDS: Partial<Record<AiChat["state"], string>> = { asking: "Waiting for your answer" };
const ENDED_WORDS: Record<AiAnswer["state"], string> = {
  running: "", done: "", stopped: "Stopped", interrupted: "Interrupted: the server restarted", failed: "Not finished",
};

/** What became of an answer. While it runs the dots stand here, in a line of the same height. */
const Outcome = ({ message, chat, isLast, providerName, onContinue, area, changes }: {
  message: AiAnswer; chat: AiChat; isLast: boolean; providerName: string; onContinue: () => void;
  area: AiChatArea; changes: ChatChanges;
}) => {
  const { state } = message;
  const isRunning = state === "running";
  const words = isRunning
    ? (chat.state === "connecting" ? `Starting ${providerName}…` : RUNNING_WORDS[chat.state])
    : state === "failed" && message.parts.length === 0 ? "No answer" : ENDED_WORDS[state];
  const notes = isRunning ? [] : message.changes ?? [];
  return (
    <>
      {(words || (isLast && notes.length === 0)) && (
        <div className={styles.outcome}>
          {isRunning && <Dots />}
          {words && <span>{words}</span>}
          {state === "interrupted" && isLast && <Button size="sm" onClick={onContinue}>Go on</Button>}
        </div>
      )}
      {notes.length > 0 && <AnswerChanges notes={notes} area={area} changes={changes} />}
      {!isRunning && message.isMissingChanges && <p className={styles.missing}>Notes it changed last may be missing from this list.</p>}
    </>
  );
};

interface MessageListProps {
  userId: number;
  chat: AiChat;
  area: AiChatArea;
  changes: ChatChanges;
  providerName: string;
  onContinue: () => void;
  /** How much a card above the input covers. The end can be scrolled out from under it. */
  covered: number;
}

export const MessageList = ({ userId, chat, area, changes, providerName, onContinue, covered }: MessageListProps) => {
  const box = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const isFollowing = useRef(true);
  const lastTop = useRef(0);
  const [isAway, setIsAway] = useState(false);
  const { messages } = chat;

  const spacer = useRef<HTMLDivElement>(null);
  /** `isWhole` goes on below the last words, until no card covers them. */
  const toEnd = useCallback((isWhole = false, behavior: ScrollBehavior = "instant") => {
    const list = box.current;
    if (list) list.scrollTo({ top: list.scrollHeight - list.clientHeight - (isWhole ? 0 : spacer.current?.offsetHeight ?? 0), behavior });
  }, []);

  const look = useCallback(() => {
    const list = box.current;
    if (!list || list.clientHeight === 0) return;
    const { scrollTop } = list;
    const left = list.scrollHeight - list.clientHeight - (spacer.current?.offsetHeight ?? 0) - scrollTop;
    if (left <= 1) isFollowing.current = true;
    else if (scrollTop < lastTop.current) isFollowing.current = false;
    else if (left <= NEAR_END) isFollowing.current = true;
    lastTop.current = scrollTop;
    setIsAway(left > NEAR_END && !isFollowing.current);
  }, []);

  // A message of one's own always goes to the end, wherever the list was.
  const lastOwn = messages.findLast(message => message.role === "user")?.id;
  const knownOwn = useRef(lastOwn);
  useLayoutEffect(() => {
    if (lastOwn !== knownOwn.current) {
      knownOwn.current = lastOwn;
      isFollowing.current = true;
      setIsAway(false);
    }
    if (isFollowing.current) toEnd();
  }, [messages, chat.state, lastOwn, toEnd]);

  // A strip that appears above, or an input that grows below, takes room from the list. The words
  // being read stay where they are on the screen.
  useLayoutEffect(() => {
    const list = box.current;
    if (!list) return;
    let { top } = list.getBoundingClientRect();
    let isFirst = true;
    const observer = new ResizeObserver(() => {
      if (list.clientHeight === 0) return;
      const now = list.getBoundingClientRect().top;
      // A card that comes while one reads moves nothing; a chat that is opened shows its end in full.
      if (isFollowing.current) toEnd(isFirst);
      else list.scrollTop += now - top;
      top = now;
      isFirst = false;
      look();
    });
    observer.observe(list);
    if (content.current) observer.observe(content.current);
    return () => observer.disconnect();
  }, [look, toEnd]);

  return (
    <div className={styles.frame}>
      <div
        ref={box}
        className={styles.list}
        role="region"
        aria-label="Messages"
        // It scrolls with the keyboard too.
        tabIndex={0}
        onScroll={look}
        onClickCapture={event => {
          // Something is opened to be read, so the list stops running away from it.
          if (event.target instanceof Element && event.target.closest("[aria-expanded]")) isFollowing.current = false;
        }}
      >
        <div ref={content} className={styles.content}>
          {messages.map((message, index) => (
            <div key={message.id} className={styles.item}>
              <Message message={message} area={area} userId={userId} chatId={chat.id} />
              {message.role === "answer" && (
                <Outcome message={message} chat={chat} isLast={index === messages.length - 1} providerName={providerName} onContinue={onContinue} area={area} changes={changes} />
              )}
            </div>
          ))}
        </div>
        <div ref={spacer} style={{ height: covered }} />
      </div>
      {isAway && (
        <button
          type="button"
          className={styles.down}
          style={{ marginBottom: covered }}
          aria-label="To the end"
          title="To the end"
          onClick={() => {
            isFollowing.current = true;
            toEnd(true, "smooth");
          }}
        >
          <LuChevronDown aria-hidden="true" />
        </button>
      )}
    </div>
  );
};

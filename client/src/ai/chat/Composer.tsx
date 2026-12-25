import { useEffect, useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { LuArrowUp, LuPlus, LuSquare, LuX } from "react-icons/lu";
import { MAX_AI_PROMPT_LENGTH, type AiChat, type AiNotice } from "shared/domain/ai/chat.js";
import { Approval } from "./Approval.js";
import type { AiChatArea } from "./area.js";
import { Notice } from "./Notice.js";
import { noteName } from "./noteLinks.js";
import type { Draft } from "./useChat.js";
import styles from "./Composer.module.css";

const formatTokens = (count: number) => (count < 1000 ? String(count) : `${(count / 1000).toFixed(count < 100_000 ? 1 : 0)}K`);

const OFFLINE: AiNotice = { tone: "info", title: "Connection lost", message: "The answer goes on at the server. Connecting again…" };

interface ComposerProps {
  /** Null while there is none yet, or it is being read. */
  chat: AiChat | null;
  area: AiChatArea;
  providerName: string;
  draft: Draft;
  onDraft: (draft: Draft) => void;
  /** A message is on its way, or an answer under way. Typing goes on. */
  isBusy: boolean;
  canStop: boolean;
  isOffline: boolean;
  notice: AiNotice | null;
  onCloseNotice: () => void;
  onRetry: () => void;
  onSend: () => void;
  onStop: () => void;
  onAnswer: (approvalId: string, choiceId: string) => void;
  /** The height a card takes from the end of the messages. */
  onCover: (height: number) => void;
}

export const Composer = ({
  chat, area, providerName, draft, onDraft, isBusy, canStop, isOffline, notice, onCloseNotice, onRetry, onSend, onStop, onAnswer, onCover,
}: ComposerProps) => {
  const input = useRef<HTMLTextAreaElement>(null);
  /** How far back an earlier message was fetched, and its words. */
  const recalled = useRef<{ chatId: string | undefined; index: number; text: string } | null>(null);
  const canSend = draft.text.trim() !== "" && !isBusy && !isOffline;
  const approval = chat?.approvals[0];
  const waiting = (chat?.approvals.length ?? 1) - 1;

  // Together with the new text: a frame later it would move under words typed meanwhile.
  const nextCaret = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (nextCaret.current === null) return;
    input.current?.setSelectionRange(nextCaret.current, nextCaret.current);
    nextCaret.current = null;
  });

  // The answer of an approval takes the button that had the focus with it.
  const hadApproval = useRef(approval !== undefined);
  useEffect(() => {
    if (hadApproval.current && !approval && document.activeElement === document.body) input.current?.focus();
    hadApproval.current = approval !== undefined;
  }, [approval]);

  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const cards = [...(root.current?.querySelectorAll<HTMLElement>("[data-card]") ?? [])];
    const measure = () => onCover(Math.max(0, ...cards.map(card => card.offsetHeight)));
    measure();
    const observer = new ResizeObserver(measure);
    cards.forEach(card => observer.observe(card));
    return () => observer.disconnect();
  }, [approval, notice, isOffline, onCover]);

  /** Fetches an earlier message into an empty input. */
  const recall = (step: 1 | -1): boolean => {
    const own = (chat?.messages ?? []).flatMap(message => (message.role === "user" ? [message.text] : [])).reverse();
    if (recalled.current && (recalled.current.text !== draft.text || recalled.current.chatId !== chat?.id)) recalled.current = null;
    if (!recalled.current && (step === -1 || draft.text.trim() !== "")) return false;
    const index = (recalled.current?.index ?? -1) + step;
    if (index >= own.length) return own.length > 0;
    const text = own[index] ?? "";
    recalled.current = index < 0 ? null : { chatId: chat?.id, index, text };
    onDraft({ ...draft, text });
    nextCaret.current = text.length;
    return true;
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const { key, nativeEvent } = event;
    if (nativeEvent.isComposing) return;
    if (key === "ArrowUp" || key === "ArrowDown") {
      if (!event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey && recall(key === "ArrowUp" ? 1 : -1)) event.preventDefault();
    } else if (key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (canSend) onSend();
    }
  };

  const { activeNote } = area;
  const usage = chat?.usage;
  const share = usage ? Math.round((usage.used / usage.size) * 100) : 0;
  return (
    <div ref={root} className={styles.composer}>
      {/* All of these lie over the end of the messages, so nothing moves when one comes. */}
      {approval && <Approval key={approval.id} approval={approval} waiting={waiting} area={area} onAnswer={choice => onAnswer(approval.id, choice)} />}
      {isOffline ? <Notice notice={OFFLINE} /> : notice && <Notice notice={notice} onClose={onCloseNotice} onRetry={isBusy ? undefined : onRetry} />}
      <div className={styles.box}>
        {activeNote && (
          <div className={styles.context} role="group" aria-label="Sent with your message">
            <span className={styles.chip} data-off={draft.activeNoteOff || undefined}>
              <span className={styles.chipName} title={`The note you are reading: ${activeNote.path}`}>@{noteName(activeNote.path)}</span>
              <button
                type="button"
                className={styles.chipButton}
                title={draft.activeNoteOff ? "Send the note you are reading" : "Do not send the note you are reading"}
                aria-label="Send the note you are reading"
                aria-pressed={!draft.activeNoteOff}
                onClick={() => onDraft({ ...draft, activeNoteOff: !draft.activeNoteOff })}
              >
                {draft.activeNoteOff ? <LuPlus aria-hidden="true" /> : <LuX aria-hidden="true" />}
              </button>
            </span>
          </div>
        )}
        <div className={styles.field}>
          <textarea
            ref={input}
            data-ai-input=""
            dir="auto"
            rows={2}
            maxLength={MAX_AI_PROMPT_LENGTH}
            value={draft.text}
            placeholder={`Message ${providerName}`}
            aria-label={`Message ${providerName}`}
            onChange={event => onDraft({ ...draft, text: event.target.value })}
            onKeyDown={onKeyDown}
          />
        </div>
        <div className={styles.toolbar}>
          {usage && (
            <span
              className={styles.usage}
              data-level={share >= 90 ? "danger" : share >= 80 ? "warning" : share >= 70 ? "caution" : undefined}
              title={`${formatTokens(usage.used)} of ${formatTokens(usage.size)} tokens of context used`}
            >
              {share}%<span className="visually-hidden"> of the context used</span>
            </span>
          )}
          <span className={styles.space} />
          {chat?.model && <span className={styles.model} title={`${providerName}'s own choice of model and effort`}>{[chat.model.name, chat.model.effort].filter(Boolean).join(" · ")}</span>}
          {canStop ? (
            <button type="button" className={styles.send} data-stop="" aria-label="Stop the answer" title="Stop the answer" disabled={isOffline} onClick={() => { onStop(); input.current?.focus(); }}>
              <LuSquare aria-hidden="true" />
            </button>
          ) : (
            <button type="button" className={styles.send} aria-label="Send" title={isOffline ? "Waiting for the connection" : "Send (Enter)"} disabled={!canSend} onClick={() => { onSend(); input.current?.focus(); }}>
              <LuArrowUp aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

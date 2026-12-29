import { useEffect, useRef, useState } from "react";
import { LuCheck, LuChevronDown, LuChevronRight, LuCircle, LuFileDiff, LuListChecks, LuLoader, LuPanelRightClose } from "react-icons/lu";
import type { AiLockDTO } from "shared/DTO/ai/types.js";
import type { AiChat, AiPlanEntry } from "shared/domain/ai/chat.js";
import { findLatestPlan, summarizePlan } from "shared/domain/ai/chatUpdates.js";
import { Button } from "src/components/Button/Button.js";
import { ConfirmDialog } from "src/components/ConfirmDialog/ConfirmDialog.js";
import { FormErrorAlert } from "src/components/FormControls/index.js";
import { AiDialog } from "../LazyAiDialog.js";
import type { useAiLock } from "../useAiLock.js";
import type { AiChatArea } from "./area.js";
import { countNotes, ReviewDialog, UndoCompare } from "./ChangedNotes.js";
import { ChatLock } from "./ChatLock.js";
import { EmptyChat, HistoryDialog } from "./Chats.js";
import { ChatTabs } from "./ChatTabs.js";
import { Composer } from "./Composer.js";
import { MessageList } from "./MessageList.js";
import type { ShownChat } from "./useChat.js";
import styles from "./ChatPanel.module.css";

const PLAN_ICONS = { done: <LuCheck aria-hidden="true" />, running: <LuLoader aria-hidden="true" />, waiting: <LuCircle aria-hidden="true" /> };
const PLAN_WORDS = { done: "Done: ", running: "Now: ", waiting: "" };

/** The plan in one line. Opened, it lies over the messages. */
const PlanStrip = ({ plan }: { plan: AiPlanEntry[] }) => {
  const [isOpen, setIsOpen] = useState(false);
  const { done, total, current } = summarizePlan(plan);
  return (
    <div className={styles.strip}>
      <button type="button" className={styles.planLine} aria-expanded={isOpen} onClick={() => setIsOpen(!isOpen)}>
        <LuListChecks aria-hidden="true" />
        <strong>Plan {done}/{total}</strong>
        {current && <span className={styles.planNow}>· {current.text}</span>}
        {isOpen ? <LuChevronDown aria-hidden="true" /> : <LuChevronRight aria-hidden="true" />}
      </button>
      {isOpen && (
        <ol className={styles.plan}>
          {plan.map((entry, index) => (
            <li key={index} data-state={entry.state}>
              {PLAN_ICONS[entry.state]}
              <span><span className="visually-hidden">{PLAN_WORDS[entry.state]}</span>{entry.text}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
};

/** What a screen reader hears of the chat: turns and questions, never the words as they stream. */
const statusOf = (chat: AiChat, providerName: string, isOffline: boolean): string => {
  if (isOffline) return "";
  if (chat.approvals[0]) return `${providerName} asks: ${chat.approvals[0].title}`;
  if (chat.state === "working" || chat.state === "connecting") return `${providerName} is answering`;
  const last = chat.messages.at(-1);
  if (last?.role !== "answer") return "";
  const done = last.changes?.length ? `Answer finished, ${countNotes(last.changes)} changed` : "Answer finished";
  return { running: "", done, stopped: "Answer stopped", interrupted: "Answer interrupted: the server restarted", failed: "" }[last.state];
};

interface ChatPanelProps {
  userId: number;
  area: AiChatArea;
  lock: AiLockDTO | undefined;
  lockError: string | undefined;
  unlock: ReturnType<typeof useAiLock>["unlock"];
  shown: ShownChat;
  onLockNow: () => void;
  /** The GM just asked for the panel. */
  takesFocus: boolean;
  onHide: () => void;
}

export const ChatPanel = ({ userId, area, lock, lockError, unlock, shown, onLockNow, takesFocus, onHide }: ChatPanelProps) => {
  const panel = useRef<HTMLElement>(null);
  const [covered, setCovered] = useState(0);
  const [isReview, setIsReview] = useState(false);
  const [isHistory, setIsHistory] = useState(false);
  const [isSettings, setIsSettings] = useState(false);
  const more = useRef<HTMLButtonElement>(null);
  const { chat, chatId, notice, isOffline, changes, shownTab } = shown;
  const nameOf = (id: string) => shown.providers.find(provider => provider.id === id)?.name ?? "the agent";
  /** Who the next message goes to, and who answers in the chat as it is. */
  const providerId = shown.models.selection.providerId;
  const providerName = nameOf(providerId);
  const answeringName = chat ? nameOf(chat.providerId) : providerName;
  const isOpen = lock?.step === null;
  const plan = chat && findLatestPlan(chat.messages);
  // With nothing to do the plan of an old answer is of no use.
  const showsPlan = plan && plan.length > 0 && chat.messages.at(-1)?.role === "answer";

  const focusInput = () => panel.current?.querySelector<HTMLElement>("[data-ai-input]")?.focus();
  // The control the GM was in is gone: the button that showed the panel, or the form that unlocked it.
  // A page that loads with the chat in it keeps the focus.
  const lostFocus = useRef(takesFocus);
  const isLocked = lock?.step === "locked";
  useEffect(() => {
    if (isLocked) lostFocus.current = true;
    if (!isOpen || !lostFocus.current) return;
    lostFocus.current = false;
    if (document.activeElement === document.body) focusInput();
  }, [isLocked, isOpen]);

  // Another chat is there to be written in. Moving through the tabs by keyboard keeps the focus on them.
  const lastShown = useRef(shownTab);
  useEffect(() => {
    if (lastShown.current === shownTab) return;
    lastShown.current = shownTab;
    if (!document.activeElement?.matches("[role=tab]:focus-visible")) focusInput();
  }, [shownTab]);

  const openIds = new Set(shown.tabs.map(({ id }) => id));

  // What cannot be used at all is said before anything is asked.
  const missing = shown.providers.find(({ id }) => id === providerId)?.problem ?? null;
  return (
    <section
      ref={panel}
      className={styles.panel}
      aria-label="Chat"
      onKeyDown={event => {
        if (event.key !== "Escape" || event.defaultPrevented || !notice) return;
        event.preventDefault();
        shown.closeNotice();
      }}
    >
      {isOpen ? (
        <ChatTabs
          tabs={shown.tabs}
          activeId={shownTab}
          onSelect={shown.selectChat}
          onNew={() => { shown.newChat(); focusInput(); }}
          onClose={shown.closeChat}
          onCloseOthers={shown.closeOthers}
          onRename={(id, title) => void shown.renameChat(id, title)}
          onShowHistory={() => setIsHistory(true)}
          onOpenSettings={() => setIsSettings(true)}
          onLockNow={onLockNow}
          onHide={onHide}
          moreRef={more}
        />
      ) : (
        <div className={styles.bar}>
          <span className={styles.title}>Chat</span>
          <Button variant="ghost" size="sm" iconOnly icon={<LuPanelRightClose aria-hidden="true" />} aria-label="Hide chat" title="Hide chat" onClick={onHide} />
        </div>
      )}
      {!isOpen && lock && <ChatLock lock={lock} unlock={unlock} hasDraft={shown.draft.text !== ""} takesFocus={takesFocus} />}
      {!lock && <FormErrorAlert error={lockError} />}
      {isOpen && (
        <div id="ai-chat-body" role="tabpanel" aria-labelledby={`ai-tab-${shownTab}`} className={styles.body}>
          {showsPlan && <PlanStrip key={`plan ${chatId}`} plan={plan} />}
          {chat?.profile && chat.messages.length > 0 && (
            <div className={styles.strip}>
              <span className={styles.profile} title={chat.profile.path}>Profile: {chat.profile.name}{chat.profile.readOnly && " · read-only"}</span>
            </div>
          )}
          {changes.left.length > 0 && (
            <div className={styles.strip}>
              <button type="button" className={styles.review} aria-haspopup="dialog" onClick={() => setIsReview(true)}>
                <LuFileDiff aria-hidden="true" />
                {countNotes(changes.left)} changed in this chat · Review
              </button>
            </div>
          )}
          {chatId !== null && chat && chat.messages.length > 0
            ? <MessageList key={chatId} userId={userId} chat={chat} area={area} changes={changes} providerName={answeringName} onContinue={() => void shown.goOn()} covered={covered} />
            : chatId !== null && !chat
              ? <p className={styles.reading} role="status">Reading the chat…</p>
              : (
                <EmptyChat
                  providerId={providerId}
                  providerName={providerName}
                  recent={shown.history.filter(({ id }) => !openIds.has(id))}
                  error={shown.listError}
                  onOpen={id => { shown.openChat(id); focusInput(); }}
                  onShowAll={() => setIsHistory(true)}
                />
              )}
          <Composer
            key={`input ${shownTab}`}
            chat={chat}
            area={area}
            providerName={providerName}
            models={shown.models}
            prompts={shown.library.prompts}
            commands={shown.library.commands}
            newChat={shown.library.newChat}
            context={shown.context}
            draft={shown.draft}
            onDraft={shown.setDraft}
            pictures={shown.pictures}
            onAddPictures={shown.addPictures}
            onRemovePicture={shown.removePicture}
            isBusy={shown.isBusy || (chatId !== null && !chat)}
            canStop={shown.canStop}
            isOffline={isOffline}
            notice={notice ?? (chatId === null ? missing : null)}
            onCloseNotice={shown.closeNotice}
            onRetry={() => void shown.retry()}
            onSend={() => void shown.send()}
            onStop={() => void shown.stop()}
            onAnswer={(approvalId, choiceId) => void shown.answer(approvalId, choiceId)}
            onCover={setCovered}
          />
          {isHistory && (
            <HistoryDialog
              chats={shown.history}
              openIds={openIds}
              providerNames={new Map(shown.providers.map(({ id, name }) => [id, name]))}
              onOpen={id => { shown.openChat(id); focusInput(); }}
              onRename={(id, title) => void shown.renameChat(id, title)}
              onDelete={shown.deleteChat}
              onClose={() => setIsHistory(false)}
            />
          )}
          {isSettings && <AiDialog userId={userId} returnFocusRef={more} onClose={() => setIsSettings(false)} />}
          {isReview && chat && <ReviewDialog key={`review ${chatId}`} area={area} changes={changes} onClose={() => setIsReview(false)} />}
          {changes.comparing && <UndoCompare key={changes.comparing.id} note={changes.comparing} area={area} changes={changes} />}
          <ConfirmDialog
            isOpen={changes.asking !== null}
            title={`Undo ${countNotes(changes.asking ?? [])}?`}
            message="They go back to the text from before the answer. A note you edited since is left as it is."
            confirmLabel="Undo all"
            onConfirm={changes.confirm}
            onCancel={changes.cancel}
          />
        </div>
      )}
      <p className="visually-hidden" role="status">{isOpen && chat ? statusOf(chat, answeringName, isOffline) : ""}</p>
    </section>
  );
};

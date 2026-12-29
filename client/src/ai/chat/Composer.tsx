import { useEffect, useId, useLayoutEffect, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from "react";
import { LuArrowUp, LuPin, LuPlus, LuSquare, LuX } from "react-icons/lu";
import type { AiPromptInfo } from "shared/DTO/ai/library.js";
import { AI_PICTURE_TYPES, MAX_AI_PICTURE_BYTES, MAX_AI_PICTURES, MAX_AI_PINNED, MAX_AI_PROMPT_LENGTH, type AiChat, type AiCommand, type AiNotice } from "shared/domain/ai/chat.js";
import { Approval } from "./Approval.js";
import { AddedPictures } from "./ImageStrip.js";
import { ModelPicker } from "./ModelPicker.js";
import type { ModelChoiceState } from "./useModelChoice.js";
import type { AiChatArea } from "./area.js";
import { Notice } from "./Notice.js";
import { ProfileRow } from "./ProfileRow.js";
import type { NewChatSetup } from "./useLibrary.js";
import { linksIn, noteName } from "./noteLinks.js";
import { suggest } from "./suggest.js";
import { ContextPreview } from "./ContextPreview.js";
import type { Draft, ShownChat } from "./useChat.js";
import type { AddedPicture } from "./usePictures.js";
import styles from "./Composer.module.css";

const formatTokens = (count: number) => (count < 1000 ? String(count) : `${(count / 1000).toFixed(count < 100_000 ? 1 : 0)}K`);

const OFFLINE: AiNotice = { tone: "info", title: "Connection lost", message: "The answer goes on at the server. Connecting again…" };

interface ComposerProps {
  /** Null while there is none yet, or it is being read. */
  chat: AiChat | null;
  area: AiChatArea;
  providerName: string;
  models: ModelChoiceState;
  /** The prompts of the vault that have a command to themselves. */
  prompts: AiPromptInfo[];
  /** The agent's own, which go before them. */
  commands: AiCommand[];
  /** Null once the chat has a message. */
  newChat: NewChatSetup | null;
  context: ShownChat["context"];
  draft: Draft;
  onDraft: (draft: Draft) => void;
  pictures: AddedPicture[];
  onAddPictures: (files: File[]) => void;
  onRemovePicture: (id: string) => void;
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
  chat, area, providerName, models, prompts, commands, newChat, context, draft, onDraft, pictures, onAddPictures, onRemovePicture, isBusy, canStop, isOffline, notice, onCloseNotice, onRetry, onSend, onStop, onAnswer, onCover,
}: ComposerProps) => {
  const input = useRef<HTMLTextAreaElement>(null);
  const listId = useId();
  /** Where the caret was when the words last changed: what stands there can ask for a note or a command. */
  const [caret, setCaret] = useState<number | null>(null);
  const [marked, setMarked] = useState(0);
  const [isDropping, setIsDropping] = useState(false);
  /** Why something was not added. */
  const [problem, setProblem] = useState<string | null>(null);
  /** How far back an earlier message was fetched, and its words. */
  const recalled = useRef<{ chatId: string | undefined; index: number; text: string } | null>(null);
  const canSend = (draft.text.trim() !== "" || pictures.length > 0) && !isBusy && !isOffline;
  const approval = chat?.approvals[0];
  const waiting = (chat?.approvals.length ?? 1) - 1;
  const provider = models.providers.find(({ id }) => id === models.selection.providerId);
  const suggestions = caret === null ? null : suggest(draft.text, caret, area.notePaths, commands, prompts);
  const isSuggesting = suggestions !== null && suggestions.items.length > 0;
  const at = Math.min(marked, Math.max(0, (suggestions?.items.length ?? 1) - 1));

  const change = (part: Partial<Draft>) => onDraft({ ...draft, ...part });
  /** The pins with these added, or those there are when there is no room. */
  const pin = (path: string): string[] => {
    if (draft.pinned.includes(path)) return draft.pinned;
    if (draft.pinned.length < MAX_AI_PINNED) return [...draft.pinned, path];
    setProblem(`At most ${MAX_AI_PINNED} notes can be pinned.`);
    return draft.pinned;
  };
  /** A link to a note, as it is typed: by name, or by path where two notes have the name. */
  const linkWords = (path: string): string => {
    const name = noteName(path);
    const isShared = area.notePaths.some(other => other !== path && noteName(other).toLowerCase() === name.toLowerCase());
    return `@[[${isShared ? path.replace(/\.md$/, "") : name}]] `;
  };

  // Together with the new text: a frame later it would move under words typed meanwhile.
  const nextCaret = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (nextCaret.current === null) return;
    input.current?.focus();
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
  }, [approval, notice, isOffline, onCover, problem]);

  const take = (key: string) => {
    if (!suggestions) return;
    const rest = draft.text.slice(suggestions.to);
    const word = suggestions.kind === "note" ? linkWords(key) : `/${key} `;
    change({
      text: draft.text.slice(0, suggestions.from) + word + rest.replace(/^ /, ""),
      ...(suggestions.kind === "note" && { pinned: pin(key) }),
    });
    setCaret(null);
    nextCaret.current = suggestions.from + word.length;
  };

  /** Fetches an earlier message into an empty input. */
  const recall = (step: 1 | -1): boolean => {
    const own = (chat?.messages ?? []).flatMap(message => (message.role === "user" && message.text ? [message.text] : [])).reverse();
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
    if (isSuggesting) {
      const count = suggestions.items.length;
      const step = key === "ArrowDown" || (event.ctrlKey && key === "n") ? 1 : key === "ArrowUp" || (event.ctrlKey && key === "p") ? -1 : 0;
      if (step !== 0) setMarked((at + step + count) % count);
      else if (key === "Enter" || key === "Tab") take(suggestions.items[at]!.key);
      else if (key === "Escape") setCaret(null);
      else return;
      event.preventDefault();
      // Escape here closes the list, not what is around the chat.
      event.stopPropagation();
      return;
    }
    if (key === "ArrowUp" || key === "ArrowDown") {
      if (!event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey && recall(key === "ArrowUp" ? 1 : -1)) event.preventDefault();
    } else if (key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (canSend) {
        setCaret(null);
        onSend();
      }
    }
  };

  const addPictures = (files: File[]) => {
    if (provider && !provider.takesPictures) return setProblem(`${provider.name} takes no pictures.`);
    const usable = files.filter(file => AI_PICTURE_TYPES.includes(file.type) && file.size <= MAX_AI_PICTURE_BYTES);
    const room = MAX_AI_PICTURES - pictures.length;
    if (usable.length < files.length) setProblem("Only pictures up to 5 MB can be added: PNG, JPEG, GIF or WebP.");
    else setProblem(usable.length > room ? `At most ${MAX_AI_PICTURES} pictures go with a message.` : null);
    if (room > 0 && usable.length > 0) onAddPictures(usable.slice(0, room));
  };
  const onPaste = (event: ClipboardEvent) => {
    const files = [...event.clipboardData.files];
    if (files.length === 0) return;
    event.preventDefault();
    addPictures(files);
  };
  const accepts = ({ dataTransfer }: DragEvent) => dataTransfer.types.includes("Files") || area.isNoteDrag?.(dataTransfer) === true;
  const onDrop = (event: DragEvent) => {
    if (!accepts(event)) return;
    event.preventDefault();
    event.stopPropagation();
    setIsDropping(false);
    if (event.dataTransfer.types.includes("Files")) return addPictures([...event.dataTransfer.files]);
    const path = area.readDroppedNote?.(event.dataTransfer);
    if (!path || !area.notePaths.includes(path)) return;
    const position = input.current?.selectionEnd ?? draft.text.length;
    const before = draft.text.slice(0, position);
    const word = `${before && !/\s$/.test(before) ? " " : ""}${linkWords(path)}`;
    change({ text: before + word + draft.text.slice(position), pinned: pin(path) });
    nextCaret.current = position + word.length;
  };

  const { activeNote } = area;
  const isActivePinned = activeNote !== null && draft.pinned.includes(activeNote.path);
  const showsActive = activeNote !== null && (!isActivePinned || activeNote.lines !== undefined);
  const typedLinks = linksIn(draft.text, area.notePaths)
    .filter((link, index, all) => !(link.path && draft.pinned.includes(link.path)) && all.findIndex(other => other.label === link.label) === index);
  const command = commands.find(({ name }) => draft.text === `/${name} `);
  const usage = chat?.usage;
  const share = usage ? Math.round((usage.used / usage.size) * 100) : 0;
  return (
    <div
      ref={root}
      className={styles.composer}
      onKeyDown={event => {
        if (event.key !== "Escape" || event.defaultPrevented || !problem || notice) return;
        event.preventDefault();
        setProblem(null);
      }}
    >
      {/* All of these lie over the end of the messages, so nothing moves when one comes. */}
      {approval && <Approval key={approval.id} approval={approval} waiting={waiting} area={area} onAnswer={choice => onAnswer(approval.id, choice)} />}
      {!approval && isSuggesting && (
        <ul className={styles.suggestions} id={listId} role="listbox" aria-label={suggestions.kind === "note" ? "Notes" : "Commands"}>
          {suggestions.items.map((item, index) => (
            <li
              key={item.key}
              id={`${listId}-${index}`}
              ref={index === at ? element => element?.scrollIntoView?.({ block: "nearest" }) : undefined}
              role="option"
              aria-selected={index === at}
              // The caret stays in the text.
              onMouseDown={event => event.preventDefault()}
              onClick={() => take(item.key)}
            >
              <span className={styles.suggestionName}>{item.name}{item.tag && <span className={styles.tag}>{item.tag}</span>}</span>
              <span className={styles.suggestionDetail}>{item.detail}</span>
            </li>
          ))}
        </ul>
      )}
      {isOffline ? <Notice notice={OFFLINE} /> : notice && <Notice notice={notice} onClose={onCloseNotice} onRetry={isBusy ? undefined : onRetry} />}
      {problem && !isOffline && !notice && <Notice notice={{ tone: "error", title: "Not added", message: problem }} onClose={() => setProblem(null)} />}
      {newChat && <ProfileRow setup={newChat} onChoose={profile => change({ profile })} />}
      <div
        className={styles.box}
        data-dropping={isDropping || undefined}
        onDragOver={event => {
          if (!accepts(event)) return;
          event.preventDefault();
          event.stopPropagation();
          event.dataTransfer.dropEffect = "copy";
          setIsDropping(true);
        }}
        onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setIsDropping(false); }}
        onDrop={onDrop}
      >
        {draft.prompt && (
          <div className={styles.context}>
            <span className={styles.chip} data-pinned="">
              <span className={styles.chipName} title={`This is the text of ${draft.prompt.path}`}>
                Prompt: {draft.prompt.name}{draft.prompt.readOnly && " · read-only"}
              </span>
              <button type="button" className={styles.chipButton} title="Send the words as an ordinary message" aria-label="Take the prompt off the message" onClick={() => change({ prompt: undefined })}>
                <LuX aria-hidden="true" />
              </button>
            </span>
          </div>
        )}
        {(showsActive || draft.pinned.length > 0) && (
          <div className={styles.context} role="group" aria-label="Sent with your message">
            {showsActive && (
              <span className={styles.chip} data-off={draft.activeNoteOff || undefined}>
                <button type="button" className={styles.chipName} title={`The note you are reading. Open ${activeNote.path}`} onClick={() => area.openNote(activeNote.path)}>
                  @{noteName(activeNote.path)}{activeNote.lines && `:${activeNote.lines.from}-${activeNote.lines.to}`}
                </button>
                {!isActivePinned && (
                  <button type="button" className={styles.chipButton} title="Pin: send it with every message" aria-label={`Pin ${noteName(activeNote.path)}`} onClick={() => change({ pinned: pin(activeNote.path) })}>
                    <LuPin aria-hidden="true" />
                  </button>
                )}
                <button
                  type="button"
                  className={styles.chipButton}
                  title={draft.activeNoteOff ? "Send the note you are reading" : "Do not send the note you are reading"}
                  aria-label="Send the note you are reading"
                  aria-pressed={!draft.activeNoteOff}
                  onClick={() => change({ activeNoteOff: !draft.activeNoteOff })}
                >
                  {draft.activeNoteOff ? <LuPlus aria-hidden="true" /> : <LuX aria-hidden="true" />}
                </button>
              </span>
            )}
            {draft.pinned.map(path => {
              const isMissing = !area.notePaths.includes(path);
              return (
                <span key={path} className={styles.chip} data-pinned="" data-missing={isMissing || undefined}>
                  <LuPin aria-hidden="true" />
                  <button
                    type="button"
                    className={styles.chipName}
                    title={isMissing ? `Missing: ${path} is not there and is not sent` : `Pinned: sent with every message. Open ${path}`}
                    disabled={isMissing}
                    onClick={() => area.openNote(path)}
                  >
                    {noteName(path)}{isMissing && " (missing)"}
                  </button>
                  <button type="button" className={styles.chipButton} title="Unpin" aria-label={`Unpin ${noteName(path)}`} onClick={() => change({ pinned: draft.pinned.filter(pinned => pinned !== path) })}>
                    <LuX aria-hidden="true" />
                  </button>
                </span>
              );
            })}
          </div>
        )}
        <ContextPreview context={context} pictures={pictures} />
        <div className={styles.field}>
          <textarea
            ref={input}
            data-ai-input=""
            dir="auto"
            rows={2}
            maxLength={MAX_AI_PROMPT_LENGTH}
            value={draft.text}
            placeholder={`Message ${providerName} · @ for notes · / for commands`}
            aria-label={`Message ${providerName}`}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={isSuggesting}
            aria-controls={isSuggesting ? listId : undefined}
            aria-activedescendant={isSuggesting ? `${listId}-${at}` : undefined}
            onChange={event => {
              change({ text: event.target.value, ...(event.target.value === "" && { prompt: undefined }) });
              setCaret(event.target.selectionStart);
              setMarked(0);
            }}
            onKeyDown={onKeyDown}
            onBlur={() => setCaret(null)}
            onPaste={onPaste}
          />
          {command?.hint && <div className={styles.hint} aria-hidden="true"><span>{draft.text}</span>{command.hint}</div>}
        </div>
        {typedLinks.length > 0 && (
          <div className={styles.links}>
            {typedLinks.map(link => link.path && (
              <button key={link.start} type="button" className={styles.link} title={`Open ${link.path}`} onClick={() => area.openNote(link.path!)}>{link.label}</button>
            ))}
          </div>
        )}
        {pictures.length > 0 && (
          <div className={styles.pictures}>
            <AddedPictures pictures={pictures} onRemove={onRemovePicture} />
          </div>
        )}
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
          {models.selection.providerId && (
            <ModelPicker
              selection={models.selection}
              providers={models.providers}
              favorites={models.favorites}
              waiting={chat?.next ? { hasMessages: chat.messages.length > 0 } : null}
              disabled={isBusy}
              isRefreshing={models.isRefreshing}
              problem={models.refreshProblem}
              onChooseModel={models.chooseModel}
              onChooseOption={models.chooseOption}
              onToggleFavorite={ref => void models.toggleFavorite(ref)}
              onRefresh={models.refresh}
            />
          )}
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

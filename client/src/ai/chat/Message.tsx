import { memo, useMemo, useState, type MouseEvent, type ReactNode } from "react";
import { LuCheck, LuChevronRight, LuCopy, LuEllipsis, LuPin, LuSparkles, LuX } from "react-icons/lu";
import type { AiAnswer, AiMessage, AiToolCall, AiUserMessage } from "shared/domain/ai/chat.js";
import { useContextMenu } from "src/pages/Compendium/components/ActionMenu/useContextMenu.js";
import { NoteMarkdown } from "src/pages/Notes/components/NoteMarkdown/NoteMarkdown.js";
import { answerBlocks } from "./answerBlocks.js";
import type { AiChatArea } from "./area.js";
import { DiffView } from "./DiffView.js";
import { ToolIcon } from "./icons.js";
import { StoredPictures } from "./ImageStrip.js";
import { linksIn, noteName } from "./noteLinks.js";
import styles from "./Message.module.css";

/** Nothing in an answer adds, edits or runs a cue. */
const READ_ONLY = { range: null };

const Fold = ({ icon, label, state, className, children }: {
  icon: ReactNode; label: string; state?: AiToolCall["state"]; className?: string; children: ReactNode;
}) => {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <div className={[styles.fold, className].filter(Boolean).join(" ")} data-state={state}>
      <button type="button" className={styles.foldRow} aria-expanded={isOpen} title={label} onClick={() => setIsOpen(!isOpen)}>
        {icon}
        <span className={styles.foldLabel}>{label}</span>
        {(state === "waiting" || state === "running") && <LuEllipsis className={styles.busy} role="img" aria-label="Running" />}
        {state === "failed" && <LuX className={styles.failed} role="img" aria-label="Failed" />}
        <LuChevronRight className={styles.chevron} aria-hidden="true" />
      </button>
      {isOpen && <div className={styles.foldBody}>{children}</div>}
    </div>
  );
};

/** What a tool call did or wants to do; an approval shows the same. */
export const ToolDetail = ({ command, diffs, places, output, area }: Pick<AiToolCall, "command" | "diffs" | "places" | "output"> & { area: AiChatArea }) => (
  <>
    {command && <pre className={styles.command}><code>{command}</code></pre>}
    {places?.map(({ path, line }) => {
      const label = `${path}${line === undefined ? "" : `:${line}`}`;
      return area.notePaths.includes(path)
        ? <button key={label} type="button" className={styles.place} title={`Open ${path}`} onClick={() => area.openNote(path)}>{label}</button>
        : <span key={label} className={styles.placeText}>{label}</span>;
    })}
    {diffs?.map((diff, index) => (
      <div key={`${diff.path} ${index}`}>
        {diff.before === null && <p className={styles.newNote}>New: {diff.path}</p>}
        <DiffView before={diff.before} after={diff.after} />
      </div>
    ))}
    {output && <pre className={styles.output} tabIndex={0} aria-label="Output">{output}</pre>}
  </>
);

const ToolCall = memo(function ToolCall({ call, area }: { call: AiToolCall; area: AiChatArea }) {
  const hasDetail = call.command || call.output || call.places?.length || call.diffs?.length;
  return (
    <Fold icon={<ToolIcon kind={call.kind} />} label={call.title} state={call.state}>
      {hasDetail ? <ToolDetail {...call} area={area} /> : <p className={styles.newNote}>It told no more about this.</p>}
    </Fold>
  );
});

const CopyButton = ({ text }: { text: string }) => {
  const [isCopied, setIsCopied] = useState(false);
  const copy = () => {
    navigator.clipboard.writeText(text).then(() => {
      setIsCopied(true);
      window.setTimeout(() => setIsCopied(false), 2000);
    }, () => undefined);
  };
  return (
    <button type="button" className={styles.copy} aria-label={isCopied ? "Copied" : "Copy message"} title={isCopied ? "Copied" : "Copy"} onClick={copy}>
      {isCopied ? <LuCheck aria-hidden="true" /> : <LuCopy aria-hidden="true" />}
    </button>
  );
};

/** Right click copies the whole message; marked text and pictures keep the browser's menu, which can copy those. */
const useCopyMenu = (text: string) => {
  const menu = useContextMenu<null>(() => text ? {
    label: "Message actions",
    items: [{
      label: "Copy message", icon: <LuCopy />,
      onSelect: () => { navigator.clipboard.writeText(text).catch(() => undefined); },
    }],
  } : null);
  const onContextMenu = (event: MouseEvent) => {
    const isPicture = event.target instanceof Element && event.target.closest("img") !== null;
    if (!isPicture && (window.getSelection()?.isCollapsed ?? true)) menu.open(event, null);
  };
  return { menu: menu.menu, onContextMenu };
};

const NoteChip = ({ path, label, area, isPinned }: { path: string | undefined; label: string; area: AiChatArea; isPinned?: boolean }) => {
  const words = <>{isPinned && <LuPin aria-label="Pinned" />}{label}</>;
  return path && area.notePaths.includes(path)
    ? <button type="button" className={styles.chip} title={`Open ${path}`} onClick={() => area.openNote(path)}>{words}</button>
    : <span className={styles.chip} data-missing="">{words}</span>;
};

const UserText = ({ text, area }: { text: string; area: AiChatArea }) => {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const link of linksIn(text, area.notePaths)) {
    parts.push(text.slice(at, link.start), <NoteChip key={link.start} path={link.path} label={link.label} area={area} />);
    at = link.end;
  }
  parts.push(text.slice(at));
  return <p className={styles.userText} dir="auto">{parts}</p>;
};

const contextLabel = ({ path, lines }: NonNullable<AiUserMessage["activeNote"]>) =>
  `@${noteName(path)}${lines ? `:${lines.from}-${lines.to}` : ""}`;

interface Owner {
  userId: number;
  chatId: string;
}

const UserMessage = ({ message, area, userId, chatId }: { message: AiUserMessage; area: AiChatArea } & Owner) => {
  const { menu, onContextMenu } = useCopyMenu(message.text);
  return (
    <div className={styles.user} onContextMenu={onContextMenu}>
      {(message.activeNote || message.pinned || message.prompt?.reviewed || message.readOnly) && (
        <div className={styles.context}>
          {message.prompt?.reviewed && <span className={styles.chip} title={message.prompt.path}>Prompt: {message.prompt.name}</span>}
          {message.readOnly && <span className={styles.chip}>Read-only</span>}
          {message.activeNote && <NoteChip path={message.activeNote.path} label={contextLabel(message.activeNote)} area={area} />}
          {message.pinned?.map(path => <NoteChip key={path} path={path} label={noteName(path)} area={area} isPinned />)}
        </div>
      )}
      {message.pictures && <StoredPictures userId={userId} chatId={chatId} pictures={message.pictures} />}
      {message.text && <UserText text={message.text} area={area} />}
      {message.text && <CopyButton text={message.text} />}
      {menu}
    </div>
  );
};

/** Drawn again only when its text changes: `NoteMarkdown` makes its links anew then, and they lose their hover and focus. */
const Block = memo(function Block({ text, notePaths, assetPaths }: { text: string } & Pick<AiChatArea, "notePaths" | "assetPaths">) {
  return <NoteMarkdown path="" content={text} notePaths={notePaths} assetPaths={assetPaths} passage={READ_ONLY} />;
});

const Prose = ({ text, area }: { text: string; area: AiChatArea }) => {
  const blocks = useMemo(() => answerBlocks(text), [text]);
  return <div className={styles.prose}>{blocks.map((block, index) => <Block key={index} text={block} notePaths={area.notePaths} assetPaths={area.assetPaths} />)}</div>;
};

const Answer = ({ message, area }: { message: AiAnswer; area: AiChatArea }) => {
  const text = message.parts.flatMap(part => (part.type === "text" ? [part.text.trim()] : [])).join("\n\n").trim();
  const { menu, onContextMenu } = useCopyMenu(message.state === "running" ? "" : text);
  return (
    <div className={styles.answer} onContextMenu={onContextMenu}>
      {message.parts.map((part, index) => {
        switch (part.type) {
          case "text":
            return <Prose key={index} text={part.text} area={area} />;
          case "thinking":
            return (
              <Fold key={index} className={styles.thinking} icon={<LuSparkles aria-hidden="true" />} label="Thinking">
                <p className={styles.thought}>{part.text}</p>
              </Fold>
            );
          case "tool":
            return <ToolCall key={index} call={part.call} area={area} />;
        }
      })}
      {text && message.state !== "running" && <CopyButton text={text} />}
      {menu}
    </div>
  );
};

/** One message. Unchanged ones are not drawn again while the last one grows. */
export const Message = memo(function Message({ message, area, userId, chatId }: { message: AiMessage; area: AiChatArea } & Owner) {
  switch (message.role) {
    case "user":
      return <UserMessage message={message} area={area} userId={userId} chatId={chatId} />;
    case "answer":
      return <Answer message={message} area={area} />;
    case "switch":
      return (
        <div className={styles.switch} role="separator" aria-label={message.label}>
          <span className={styles.switchLabel} title={message.label}>{message.label}</span>
          {message.carried && <span className={styles.switchCarried}>Context carried</span>}
        </div>
      );
  }
});

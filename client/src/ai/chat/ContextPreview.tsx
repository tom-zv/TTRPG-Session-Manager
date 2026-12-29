import { useEffect, useState } from "react";
import type { AiContextDTO, AiContextRequestDTO } from "shared/DTO/ai/library.js";
import { MAX_AI_MARKED_TEXT } from "shared/domain/ai/chat.js";
import { previewAiContext } from "../aiApi.js";
import type { ShownChat } from "./useChat.js";
import styles from "./Composer.module.css";

const LibrarySources = ({ request }: { request: AiContextRequestDTO }) => {
  const [result, setResult] = useState<AiContextDTO | null | undefined>();
  const { providerId, fixed, profile, prompt, command, beside, modelByHand } = request;
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void previewAiContext({ providerId, fixed, profile, prompt, command, beside, modelByHand }, controller.signal)
        .then(setResult, () => { if (!controller.signal.aborted) setResult(null); });
    }, 150);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [providerId, fixed, profile, prompt, command, beside, modelByHand]);

  if (result === undefined) return <div role="status">Checking profile…</div>;
  if (!result) return <div role="status">Could not check the profile. Reopen to retry.</div>;
  return (
    <>
      <div>Profile · {result.profile ?? "None"}</div>
      {result.prompt && <div>Prompt · {result.prompt}</div>}
      {result.paths.map((path, index) => <div key={index}>Profile · Whole note · {path}</div>)}
      {result.missing.map((path, index) => <div key={index}>Omitted · Profile note unavailable · {path}</div>)}
    </>
  );
};

export const ContextPreview = ({ context, pictures }: Pick<ShownChat, "context" | "pictures">) => {
  const [open, setOpen] = useState(false);
  const { along: { activeNote, pinned }, omitted, request } = context;
  const lines = activeNote?.lines;
  return (
    <details className={styles.preview} onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>Preview context</summary>
      {open && (
        <div className={styles.sources} role="region" aria-label="Message context">
          <LibrarySources key={JSON.stringify(request)} request={request} />
          {pinned?.map(path => <div key={path}>Pinned · Whole note · {path}</div>)}
          {activeNote && (
            <div>
              Open · {lines ? `Lines ${lines.from}–${lines.to}` : "Whole note"} · {activeNote.path}
              {lines && !activeNote.text && " (range only)"}
              {activeNote.text && activeNote.text.length > MAX_AI_MARKED_TEXT && " (text shortened)"}
            </div>
          )}
          {pictures.map(picture => <div key={picture.id}>Picture · {picture.name}</div>)}
          {omitted.map(path => <div key={path}>Omitted · Missing pin · {path}</div>)}
          <div>Whole notes are linked by path. Marked text goes with the message.</div>
        </div>
      )}
    </details>
  );
};

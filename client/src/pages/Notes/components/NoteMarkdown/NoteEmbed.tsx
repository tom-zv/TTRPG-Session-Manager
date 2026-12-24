import { createContext, useContext, useEffect, useMemo, type FC } from "react";
import { FiFileText } from "react-icons/fi";
import { Link } from "react-router-dom";
import { NOTE_LINK_STATE } from "../../services/workspaceState.js";
import { NoteLinkContext } from "./NotePreview.js";
import { noteUrl } from "./noteUrls.js";
import styles from "./NoteMarkdown.module.css";
import { NoteMarkdown } from "./NoteMarkdown.js";
import { PassageState, usePassage } from "./usePassage.js";

/** How many embeds inside one another are shown. */
const MAX_DEPTH = 3;
/** The most embeds one open note shows, however they nest. */
export const MAX_EMBEDS = 50;

/** What an embed needs to know about the note around it. */
export interface EmbedScope {
  notePaths: string[];
  assetPaths: string[];
  /** The passages already open around an embed; `start` is null for a whole note. */
  ancestors: { path: string; start: number | null }[];
  depth: number;
  /** Tells the embed apart from every other one of the open note. */
  key: string;
  /** The keys of the embeds shown so far, shared by the whole open note. */
  claimed: Set<string>;
}

export const EmbedScopeContext = createContext<EmbedScope | null>(null);

/** "Tavern › Rumours": a note's title and the passage named in it. */
export const passageTitle = (path: string, fragment?: string) =>
  [path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/, ""), ...(fragment?.split("#") ?? [])].join(" › ");

// A repeated key is the same embed rendered again, so this stays right when React renders twice.
function claim(claimed: Set<string>, key: string): boolean {
  if (!claimed.has(key) && claimed.size >= MAX_EMBEDS) return false;
  claimed.add(key);
  return true;
}

/** `![[Note]]` shown in place: the note or its passage, read-only, under a link to it. */
export const NoteEmbed: FC<{ path: string; fragment: string | undefined; at: number }> = ({ path, fragment, at }) => {
  const scope = useContext(EmbedScopeContext)!;
  const { inPreview } = useContext(NoteLinkContext);
  const key = `${scope.key}/${at}`;
  const shownAlready = !fragment && scope.ancestors.some(ancestor => ancestor.path === path);
  let stub = shownAlready ? "Already shown here." : null;
  if (scope.depth >= MAX_DEPTH) stub = "Not shown: embeds are nested too deeply.";
  else if (!stub && !claim(scope.claimed, key)) stub = "Not shown: this note has too many embeds.";

  // An embed that leaves gives its place back.
  const claimed = stub === null;
  useEffect(() => {
    if (!claimed) return;
    scope.claimed.add(key);
    return () => { scope.claimed.delete(key); };
  }, [claimed, scope.claimed, key]);

  const passage = usePassage(path, fragment, { enabled: stub === null });
  const start = passage.status === "ready" ? passage.range?.start ?? null : null;
  if (start !== null && scope.ancestors.some(ancestor => ancestor.path === path && ancestor.start === start)) {
    stub = "Already shown here.";
  }
  const inner = useMemo<EmbedScope>(
    () => ({ ...scope, key, depth: scope.depth + 1, ancestors: [...scope.ancestors, { path, start }] }),
    [scope, key, path, start],
  );
  const title = passageTitle(path, fragment);

  return (
    <div className={styles.embed} role="group" aria-label={`Embedded: ${title}`} data-embed="">
      <div className={styles.embedHeader}>
        <FiFileText aria-hidden="true" />
        <Link
          tabIndex={inPreview ? -1 : undefined}
          className={styles.embedTitle}
          to={noteUrl(path, fragment)}
          state={NOTE_LINK_STATE}
          replace={fragment ? false : undefined}
        >
          {title}
        </Link>
      </div>
      {stub !== null ? (
        <p className={styles.embedNotice}>{stub}</p>
      ) : passage.status !== "ready" ? (
        <PassageState passage={passage} />
      ) : (
        <EmbedScopeContext.Provider value={inner}>
          <div className={styles.embedBody}>
            <NoteMarkdown
              path={path}
              content={passage.content}
              notePaths={scope.notePaths}
              assetPaths={scope.assetPaths}
              passage={{ range: passage.range }}
            />
          </div>
        </EmbedScopeContext.Provider>
      )}
    </div>
  );
};

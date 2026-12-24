import {
  Children,
  cloneElement,
  createContext,
  isValidElement,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type FC,
  type JSX,
  type ReactElement,
  type ReactNode,
} from "react";
import type { Element, Root } from "hast";
import ReactMarkdown, { type Components, type ExtraProps, type Options, type UrlTransform } from "react-markdown";
import { FiFilePlus } from "react-icons/fi";
import { Link } from "react-router-dom";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import {
  listHeadings,
  type FoundAction,
  type MarkerProblem,
} from "shared/domain/notes/actionScanner.js";
import { readPassageHash, type PassageRange } from "shared/domain/notes/linkTarget.js";
import { resolveVaultImage } from "shared/domain/notes/noteReferences.js";
import { prepareObsidianMarkdown, type PreparedAction } from "shared/domain/notes/obsidian.js";
import { Button } from "src/components/Button/Button.js";
import type { RenderedNote } from "../../services/cueTargets.js";
import { NOTE_LINK_STATE } from "../../services/workspaceState.js";
import { ActionControl } from "./ActionControl.js";
import { AuthImage } from "./AuthImage.js";
import { Callout } from "./Callout.js";
import { LinkChooser } from "./LinkChooser.js";
import { NoteLink, NoteLinkContext } from "./NotePreview.js";
import { EmbedScopeContext, NoteEmbed, type EmbedScope } from "./NoteEmbed.js";
import styles from "./NoteMarkdown.module.css";
import { noteHtmlSchema, rehypeEmbeds, rehypeNormalizeNoteHtml } from "./noteHtml.js";
import {
  ASSET_PREFIX, assetUrl, CHOOSE_PREFIX, chooseUrl, CREATE_PREFIX, createUrl, EMBED_PREFIX, embedUrl, NOTE_PREFIX, noteUrl,
} from "./noteUrls.js";
import { parseCallout } from "./parseCallout.js";
import { rehypePassage, WHOLE_NOTE } from "./passageRange.js";

interface NoteMarkdownProps {
  path: string;
  content: string;
  notePaths: string[];
  assetPaths: string[];
  /** Shows the controls that add, edit and delete actions. */
  editable?: boolean;
  /** A change is being saved. */
  editsDisabled?: boolean;
  onRendered?: (rendered: RenderedNote) => void;
  /** `offset` is a line start in `content`, as is every target's range. */
  onAddAction?: (offset: number, headingLabel: string, button: HTMLElement) => void;
  onEditAction?: (target: FoundAction | MarkerProblem, button: HTMLElement) => void;
  onDeleteAction?: (target: FoundAction | MarkerProblem) => void;
  /** An action starts to move; see `ActionControl`. */
  onPickUpAction?: (target: FoundAction, event?: DragEvent<HTMLElement>) => void;
  onPutDownAction?: () => void;
  /**
   * A link to a missing note was followed. Given only while a note that is not found really is
   * missing and may be created; without it such a link is plain text.
   */
  onCreateNote?: (target: string, embed: boolean, link: HTMLElement) => void;
  /**
   * Shows only these source lines, read-only, for an embed or a preview: nothing in them adds,
   * edits or runs a cue, and the note around them cannot find a place in them.
   */
  passage?: { range: PassageRange | null; limit?: number };
}

type Editing = Pick<
  NoteMarkdownProps,
  "editable" | "editsDisabled" | "onAddAction" | "onEditAction" | "onDeleteAction" | "onPickUpAction" | "onPutDownAction"
>;

// A context, so a change of handlers does not remount the actions and lose their run state.
const EditingContext = createContext<Editing>({});

const AddActionButton: FC<{ offset: number; headingLabel: string }> = ({ offset, headingLabel }) => {
  const { editable, editsDisabled, onAddAction } = useContext(EditingContext);
  if (!editable) return null;
  return (
    <Button
      variant="ghost"
      size="sm"
      className={styles.sectionAddButton}
      aria-label={`Add action under ${headingLabel}`}
      disabled={editsDisabled}
      aria-haspopup="dialog"
      onClick={event => onAddAction?.(offset, headingLabel, event.currentTarget)}
    >
      + Add action
    </Button>
  );
};

interface MarkedActionProps {
  action: PreparedAction;
  children?: ReactNode;
}

const MarkedAction: FC<MarkedActionProps> = ({ action, children }) => {
  const { editable, editsDisabled, onEditAction, onDeleteAction, onPickUpAction, onPutDownAction } = useContext(EditingContext);
  return (
    <ActionControl
      action={action}
      editable={editable}
      editsDisabled={editsDisabled}
      onEdit={button => onEditAction?.(action, button)}
      onDelete={() => onDeleteAction?.(action)}
      onPickUp={onPickUpAction && action.kind === "action" ? event => onPickUpAction(action, event) : undefined}
      onPutDown={onPutDownAction}
    >
      {children}
    </ActionControl>
  );
};

const ACTION_SCHEME = "ttrpg-action:";

/** A link waiting for the GM to say which note it means. */
interface Choice {
  candidates: string[];
  fragment: string | undefined;
  newTab: boolean;
  /** The text the link was in: another note or a new version of it drops the question. */
  content: string;
}

type HastChild = NonNullable<ExtraProps["node"]>["children"][number];

function textOf(node: HastChild): string {
  if (node.type === "text") return node.value;
  if (node.type === "element") return node.children.map(textOf).join("");
  return "";
}

type ElementWithChildren = ReactElement<{ children?: ReactNode }>;

const hasChildren = (node: ReactNode): node is ElementWithChildren =>
  isValidElement<{ children?: ReactNode }>(node) && node.props.children !== undefined;

/** Splits rendered inline content at its first line break, also one inside emphasis or a link. */
function splitFirstLine(nodes: ReactNode): { first: ReactNode[]; rest: ReactNode[] } {
  const all = Children.toArray(nodes);
  for (const [index, node] of all.entries()) {
    let head: ReactNode;
    let tail: ReactNode;
    if (typeof node === "string") {
      const lineBreak = /\r?\n/.exec(node);
      if (!lineBreak) continue;
      head = node.slice(0, lineBreak.index);
      tail = node.slice(lineBreak.index + lineBreak[0].length);
    } else if (hasChildren(node)) {
      const inner = splitFirstLine(node.props.children);
      if (inner.rest.length === 0) continue;
      head = inner.first.length > 0 ? cloneElement(node, undefined, ...inner.first) : "";
      tail = cloneElement(node, { key: `${node.key}-rest` }, ...inner.rest);
    } else {
      continue;
    }
    return {
      first: [...all.slice(0, index), head].filter(part => part !== ""),
      // Never empty once a break was found, so a caller can tell that there was one.
      rest: [tail, ...all.slice(index + 1)],
    };
  }
  return { first: all, rest: [] };
}

/** Rendered blocks that a source line can be revealed at. */
const SOURCE_BLOCKS = new Set([
  "h1", "h2", "h3", "h4", "h5", "h6", "p", "li", "blockquote", "pre", "table", "tr", "hr",
]);

/**
 * The prepared-Markdown span of each text directly in `element`, as "start-end start-end". Text
 * the HTML parser merged has no position of its own; what is around it bounds it.
 */
function textSpans(element: Element): string | undefined {
  const { children, position } = element;
  const spans = children.flatMap((child, index) => {
    if (child.type !== "text" || !child.value.trim()) return [];
    const start = child.position?.start.offset ?? children[index - 1]?.position?.end.offset ?? position?.start.offset ?? 0;
    const end = child.position?.end.offset ?? children[index + 1]?.position?.start.offset ?? position?.end.offset ?? 0;
    return [`${start}-${end}`];
  });
  return spans.length > 0 ? spans.join(" ") : undefined;
}

/**
 * Marks each rendered block with the source lines it came from (`data-source-line` and
 * `data-source-end-line`, one-based), so a search hit's line can be found in the rendered note.
 * The prepared Markdown keeps every original line break, so its lines are the note's lines.
 * Top-level blocks also get `data-block-line` and `data-block-end`, and elements with text
 * `data-text-at`, for `cueTargets.ts` to find a dropped cue's place.
 */
function rehypeSourceLines() {
  function mark(parent: Root | Element): void {
    for (const child of parent.children) {
      if (child.type !== "element") continue;
      const { position } = child;
      if (position && SOURCE_BLOCKS.has(child.tagName)) {
        child.properties.dataSourceLine = position.start.line;
        child.properties.dataSourceEndLine = position.end.line;
      }
      if (position && parent.type === "root") {
        child.properties.dataBlockLine = position.start.line;
        child.properties.dataBlockEnd = position.end.line;
      }
      child.properties.dataTextAt = textSpans(child);
      mark(child);
    }
  }
  return mark;
}

type SourceLineProps = {
  "data-source-line"?: number;
  "data-source-end-line"?: number;
  "data-block-line"?: number;
  "data-block-end"?: number;
};

const CALLOUT_MARKER = /^\[![\w-]+\][+-]?[ \t]*/;

const NoteBlockquote: FC<{ node?: ExtraProps["node"]; children?: ReactNode } & SourceLineProps> = ({
  node,
  children,
  ...sourceLines
}) => {
  const firstElement = node?.children.find(child => child.type === "element");
  const callout =
    firstElement?.type === "element" && firstElement.tagName === "p" && firstElement.children[0]?.type === "text"
      ? parseCallout(textOf(firstElement))
      : null;
  if (!callout) return <blockquote {...sourceLines}>{children}</blockquote>;

  const blocks = Children.toArray(children);
  const index = blocks.findIndex(block => isValidElement(block));
  const paragraph = blocks[index] as ElementWithChildren;
  const { first, rest } = splitFirstLine(paragraph.props.children);
  // The title keeps its markup, so a link or an action marker on the title line is not lost.
  const [lead, ...others] = first;
  const title =
    typeof lead === "string" ? [lead.replace(CALLOUT_MARKER, ""), ...others].filter(part => part !== "") : first;
  const body = rest.some(part => part !== "") ? cloneElement(paragraph, undefined, ...rest) : null;

  // An empty anchor marks the title line, so a search hit there reveals the callout.
  // The callout's other lines are its own blocks.
  const titleLine = sourceLines["data-source-line"];
  const titleContent = title.length > 0 ? title : [callout.title];
  const anchor = titleLine === undefined ? null : (
    <span key="source-line" data-source-line={titleLine} data-source-end-line={titleLine} data-source-anchor="" />
  );
  return (
    <Callout
      type={callout.type}
      title={anchor ? [anchor, ...titleContent] : titleContent}
      blockLine={sourceLines["data-block-line"]}
      blockEnd={sourceLines["data-block-end"]}
    >
      {[...blocks.slice(0, index), body, ...blocks.slice(index + 1)]}
    </Callout>
  );
};

/** Visible text of a heading, without the labels of the actions in it. */
function headingText(node: HastChild): string {
  if (node.type !== "element") return textOf(node);
  if (node.tagName === "br") return " ";
  const href = node.properties.href;
  if (typeof href === "string" && href.startsWith(ACTION_SCHEME)) return "";
  return node.children.map(headingText).join("");
}

export const NoteMarkdown: FC<NoteMarkdownProps> = ({ path, content, notePaths, assetPaths, onRendered, onCreateNote, passage, ...editing }) => {
  const readOnly = passage !== undefined;
  const { inPreview = false } = useContext(NoteLinkContext);
  const range = passage ? passage.range ?? WHOLE_NOTE : null;
  const rangeStart = range?.start;
  const rangeEnd = range?.end;
  const limit = passage?.limit;
  const canCreate = !readOnly && onCreateNote !== undefined;
  // The note the reader shows starts its own count of embeds, again for each new text.
  const outerScope = useContext(EmbedScopeContext);
  const claimed = useMemo(() => ({ content, keys: new Set<string>() }), [content]);
  const ownScope = useMemo<EmbedScope>(
    () => ({
      notePaths,
      assetPaths,
      ancestors: [{ path, start: passage?.range?.start ?? null }],
      depth: 0,
      key: "",
      claimed: claimed.keys,
    }),
    [notePaths, assetPaths, path, passage?.range?.start, claimed],
  );
  // Kept current without rebuilding the rendered links, which would drop their run state.
  const createRef = useRef(onCreateNote);
  createRef.current = onCreateNote;
  const markdownRef = useRef<HTMLDivElement>(null);
  const [choice, setChoice] = useState<Choice | null>(null);
  const choiceLink = useRef<HTMLElement | null>(null);
  const { markdown, actions, actionLinkOffsets, sourceOffsets } = useMemo(
    () =>
      prepareObsidianMarkdown(content, {
        notePath: path,
        notePaths,
        assetPaths,
        assetUrl,
        noteUrl,
        chooseUrl,
        embedUrl,
        ...(canCreate && { createUrl }),
      }),
    [path, content, notePaths, assetPaths, canCreate],
  );

  // By line, since quoted, raw HTML and setext headings do not take a block marker.
  const headings = useMemo(() => new Map(listHeadings(content).map(heading => [heading.line, heading.insertOffset])), [content]);

  const urlTransform: UrlTransform = (url, key, node) => {
    const offset = node.position?.start.offset;
    if (key === "href" && url.startsWith(ACTION_SCHEME)) {
      const index = Number(url.slice(ACTION_SCHEME.length));
      // Only links generated at a scanner-recognized marker's location may run actions.
      return offset !== undefined && actionLinkOffsets[index] === offset && url === ACTION_SCHEME + index ? url : "";
    }
    if (key === "href" && (url.startsWith(CHOOSE_PREFIX) || url.startsWith(CREATE_PREFIX) || url.startsWith(EMBED_PREFIX))) return url;
    if (/^(?:https?:|mailto:)/i.test(url) || url.startsWith(NOTE_PREFIX) || url.startsWith(ASSET_PREFIX)) return url;
    if (key === "src" && node.tagName === "img" && offset !== undefined && markdown[offset] === "<") {
      const resolved = resolveVaultImage(url, assetPaths, path, true);
      if (resolved) {
        node.properties.alt ??= resolved.slice(resolved.lastIndexOf("/") + 1);
        return assetUrl(resolved);
      }
    }
    return "";
  };

  const components = useMemo<Components>(() => {
    const Heading = ({ node, children, ...props }: JSX.IntrinsicElements["h1"] & ExtraProps) => {
      const Tag = node?.tagName as "h1" | "h2" | "h3" | "h4" | "h5" | "h6";
      const line = node?.position?.start.line;
      const offset = headings.get(line ?? 0);
      if (!node || offset === undefined) return <Tag {...props}>{children}</Tag>;
      if (readOnly) return <div className={styles.sectionHeading}><Tag {...props}>{children}</Tag></div>;
      const label = headingText(node).replace(/\s+/g, " ").trim();
      return (
        <div className={styles.sectionHeading}>
          <Tag {...props} data-heading-line={line} data-heading-label={label}>{children}</Tag>
          <AddActionButton offset={offset} headingLabel={label} />
        </div>
      );
    };

    return {
      h1: Heading,
      h2: Heading,
      h3: Heading,
      h4: Heading,
      h5: Heading,
      h6: Heading,
      a: ({ href, children, node }) => {
        // The URL filter turns a blocked link into "": keep its text, drop the link.
        if (!href) return <span>{children}</span>;
        if (href.startsWith(ACTION_SCHEME)) {
          const action = actions[Number(href.slice(ACTION_SCHEME.length))];
          return action ? (
            readOnly
              ? <ActionControl action={action} inert>{children}</ActionControl>
              : <MarkedAction action={action}>{children}</MarkedAction>
          ) : (
            <span role="note" className={styles.actionInvalid}>Invalid action: marker not found</span>
          );
        }
        const { start, end } = node?.position ?? {};
        const span = !readOnly && start && end ? `${start.offset}-${end.offset}` : undefined;
        if (href.startsWith(CHOOSE_PREFIX)) {
          // Its question would close the preview it was asked from.
          if (inPreview) return <span>{children}</span>;
          const ask = (link: HTMLElement, newTab: boolean) => {
            const [query = "", hash = ""] = href.slice(CHOOSE_PREFIX.length).split("#");
            choiceLink.current = link;
            setChoice({
              candidates: new URLSearchParams(query).getAll("note"),
              fragment: readPassageHash(hash),
              newTab,
              content,
            });
          };
          return (
            <a
              className={styles.noteLink}
              href="#"
              aria-haspopup="dialog"
              data-span={span}
              onClick={event => {
                event.preventDefault();
                ask(event.currentTarget, event.ctrlKey || event.metaKey || event.shiftKey);
              }}
              onMouseDown={event => { if (event.button === 1) event.preventDefault(); }}
              onAuxClick={event => {
                if (event.button !== 1) return;
                event.preventDefault();
                ask(event.currentTarget, true);
              }}
            >
              {children}
            </a>
          );
        }
        if (href.startsWith(CREATE_PREFIX)) {
          const asked = new URLSearchParams(href.slice(CREATE_PREFIX.length));
          return (
            <a
              className={styles.missingLink}
              href="#"
              aria-haspopup="dialog"
              title="This note does not exist. Create it"
              data-span={span}
              onClick={event => {
                event.preventDefault();
                createRef.current?.(asked.get("name") ?? "", asked.has("embed"), event.currentTarget);
              }}
              onMouseDown={event => { if (event.button === 1) event.preventDefault(); }}
            >
              {children}
              <FiFilePlus aria-hidden="true" className={styles.missingMark} />
              <span className="visually-hidden"> (missing note)</span>
            </a>
          );
        }
        const noteLink = (to: string) => {
          const [query = "", hash = ""] = to.slice(to.indexOf("?")).split("#");
          const target = new URLSearchParams(query).get("note") ?? "";
          // Only a note that is there has something to preview.
          return notePaths.includes(target) ? (
            <NoteLink
              to={to}
              path={target}
              fragment={readPassageHash(hash)}
              notePaths={notePaths}
              assetPaths={assetPaths}
              className={styles.noteLink}
              span={span}
            >
              {children}
            </NoteLink>
          ) : (
            <Link className={styles.noteLink} to={to} state={NOTE_LINK_STATE} replace={to.includes("#") ? false : undefined} data-span={span}>
              {children}
            </Link>
          );
        };
        if (href.startsWith(EMBED_PREFIX)) {
          const [query = "", hash = ""] = href.slice(EMBED_PREFIX.length).split("#");
          const target = new URLSearchParams(query).get("note") ?? "";
          const fragment = readPassageHash(hash);
          return node?.properties.dataEmbedBlock === undefined
            ? noteLink(noteUrl(target, fragment))
            : <NoteEmbed path={target} fragment={fragment} at={start?.offset ?? 0} />;
        }
        if (href.startsWith(NOTE_PREFIX)) return noteLink(href);
        return (
          <a className={styles.externalLink} href={href} data-span={span} target="_blank" rel="noopener noreferrer">
            {children}
          </a>
        );
      },
      img: ({ src, alt, width }) => <AuthImage src={typeof src === "string" ? src : undefined} alt={alt} width={width} />,
      blockquote: NoteBlockquote,
    };
  }, [actions, assetPaths, content, headings, inPreview, notePaths, readOnly]);

  const rehypePlugins = useMemo<Options["rehypePlugins"]>(() => [
    rehypeRaw,
    [rehypeSanitize, noteHtmlSchema],
    rehypeNormalizeNoteHtml,
    // Only the note itself says where its blocks came from; a passage is one opaque block in it.
    rangeStart === undefined || rangeEnd === undefined
      ? rehypeSourceLines
      : [rehypePassage, { range: { start: rangeStart, end: rangeEnd }, limit }],
    rehypeEmbeds,
  ], [rangeStart, rangeEnd, limit]);

  useLayoutEffect(() => {
    if (!readOnly && markdownRef.current) onRendered?.({ container: markdownRef.current, content, markdown, sourceOffsets });
  }, [components, content, markdown, onRendered, readOnly, sourceOffsets]);

  return (
    <EditingContext.Provider value={editing}>
      <EmbedScopeContext.Provider value={outerScope ?? ownScope}>
        <div ref={markdownRef} className={styles.markdown}>
          <ReactMarkdown
            remarkPlugins={[remarkGfm]}
            rehypePlugins={rehypePlugins}
            urlTransform={urlTransform}
            components={components}
          >
            {markdown}
          </ReactMarkdown>
        </div>
      </EmbedScopeContext.Provider>
      {choice && choice.content === content && (
        <LinkChooser
          candidates={choice.candidates.filter(candidate => notePaths.includes(candidate))}
          addressOf={target => noteUrl(target, choice.fragment)}
          newTab={choice.newTab}
          returnFocusRef={choiceLink}
          onClose={() => setChoice(null)}
        />
      )}
    </EditingContext.Provider>
  );
};

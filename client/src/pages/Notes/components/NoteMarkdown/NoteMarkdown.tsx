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
import { FiFilePlus, FiZap } from "react-icons/fi";
import { Link } from "react-router-dom";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import {
  listHeadings,
  type FoundAction,
  type FoundCompendiumReference,
  type FoundMarker,
  type MarkerProblem,
} from "shared/domain/notes/actionScanner.js";
import { readPictureText } from "shared/domain/notes/fileLink.js";
import { parsePageNumber, readPassageHash, readPdfPage, type PassageRange } from "shared/domain/notes/linkTarget.js";
import { resolvePdfDestination, resolveVaultImage } from "shared/domain/notes/noteReferences.js";
import { prepareObsidianMarkdown, resolvedPaths } from "shared/domain/notes/obsidian.js";
import { Button } from "src/components/Button/Button.js";
import type { CompendiumReference as Reference } from "shared/domain/notes/types.js";
import type { RenderedNote } from "../../services/cueTargets.js";
import type { ReferenceEdit } from "../../services/noteSurface.js";
import { NOTE_LINK_STATE } from "../../services/workspaceState.js";
import { ActionControl, type PreparedCue } from "./ActionControl.js";
import { AuthImage } from "./AuthImage.js";
import { Callout } from "./Callout.js";
import { CompendiumReference } from "./CompendiumReference.js";
import { LinkChooser } from "./LinkChooser.js";
import { PdfLinksContext } from "../NotePdf.js";
import { NoteLink, NoteLinkContext } from "./NotePreview.js";
import { EmbedScopeContext, NoteEmbed, type EmbedScope } from "./NoteEmbed.js";
import styles from "./NoteMarkdown.module.css";
import { noteHtmlSchema, rehypeEmbeds, rehypeNormalizeNoteHtml } from "./noteHtml.js";
import {
  ASSET_PREFIX, assetUrl, CHOOSE_PREFIX, chooseUrl, CREATE_PREFIX, createUrl, EMBED_PREFIX, embedUrl, NOTE_PREFIX, noteUrl,
  PDF_PREFIX, pdfUrl,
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
  /** `offset` is where the picture's link starts in `content`. */
  onDescribePicture?: (offset: number) => void;
  /** Another record, other words or no reference was asked for. */
  onEditReference?: (target: FoundCompendiumReference, edit: ReferenceEdit) => void;
  /** An action or reference starts to move; see `ActionControl`. */
  onPickUpAction?: (target: FoundMarker, event?: DragEvent<HTMLElement>) => void;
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
  "editable" | "editsDisabled" | "onAddAction" | "onEditAction" | "onDeleteAction" | "onDescribePicture" | "onEditReference" | "onPickUpAction" | "onPutDownAction"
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
      icon={<FiZap aria-hidden="true" />}
      aria-label={`Add action under ${headingLabel}`}
      disabled={editsDisabled}
      aria-haspopup="dialog"
      onClick={event => onAddAction?.(offset, headingLabel, event.currentTarget)}
    >
      Add action
    </Button>
  );
};

interface MarkedActionProps {
  action: PreparedCue;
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

const NO_REFERENCES: readonly Reference[] = [];
/** Every reference of the note shown, looked up together. */
const ReferencesContext = createContext(NO_REFERENCES);

const MarkedReference: FC<{ found: FoundCompendiumReference; words: string; children: ReactNode }> = ({ found, words, children }) => {
  const { editable, editsDisabled, onEditReference, onPickUpAction, onPutDownAction } = useContext(EditingContext);
  const { previewsOff = false } = useContext(NoteLinkContext);
  return (
    <CompendiumReference
      found={found}
      all={useContext(ReferencesContext)}
      words={words}
      previewsOff={previewsOff}
      editable={editable && onEditReference !== undefined}
      editsDisabled={editsDisabled}
      onEdit={edit => onEditReference?.(found, edit)}
      onPickUp={onPickUpAction && (event => onPickUpAction(found, event))}
      onPutDown={onPutDownAction}
    >
      {children}
    </CompendiumReference>
  );
};

/** A picture of the note, with the way to its description while the note can be edited. */
const NotePicture: FC<{ src?: string; alt?: string; width?: number | string; offset?: number; shareable: boolean }> = ({ src, alt = "", width, offset, shareable }) => {
  const { editable, editsDisabled, onDescribePicture } = useContext(EditingContext);
  const text = readPictureText(alt);
  const picture = <AuthImage shareable={shareable} src={src} alt={text.description} width={width ?? text.width} />;
  if (!editable || !onDescribePicture || offset === undefined) return picture;
  return (
    <span className={styles.picture}>
      {picture}
      <Button
        variant="secondary"
        size="sm"
        className={styles.describeButton}
        aria-label={text.description ? `Edit description of ${text.description}` : "Edit description"}
        disabled={editsDisabled}
        aria-haspopup="dialog"
        onClick={() => onDescribePicture(offset)}
      >
        Edit description
      </Button>
    </span>
  );
};

const ACTION_SCHEME = "ttrpg-action:";
const REFERENCE_SCHEME = "ttrpg-reference:";

/** A link waiting for the GM to say which file it means. */
interface Choice {
  candidates: string[];
  /** Given for a PDF: the page to open it at, or null. */
  pdfPage?: number | null;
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
 * `data-text-at`, for `cueTargets.ts` to find a dropped cue's place. A picture that is no link
 * gets `data-picture-at`, its offset in the prepared Markdown.
 */
function rehypeSourceLines() {
  function mark(parent: Root | Element, inLink: boolean): void {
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
      if (child.tagName === "img" && !inLink) child.properties.dataPictureAt = position?.start.offset;
      mark(child, inLink || child.tagName === "a");
    }
  }
  return (root: Root) => mark(root, false);
}

type SourceLineProps = {
  "data-source-line"?: number;
  "data-source-end-line"?: number;
  "data-block-line"?: number;
  "data-block-end"?: number;
};

const CALLOUT_MARKER = /^\[![\w-]+\][+-]?[ \t]*/;

function readCallout(node: ExtraProps["node"]) {
  const firstElement = node?.children.find(child => child.type === "element");
  return firstElement?.type === "element" && firstElement.tagName === "p" && firstElement.children[0]?.type === "text"
    ? parseCallout(textOf(firstElement))
    : null;
}

function isCalloutElement(child: ReactNode): boolean {
  return (
    isValidElement<{ node?: ExtraProps["node"] }>(child)
    && child.type === NoteBlockquote
    && readCallout(child.props.node) !== null
  );
}

const isWhitespaceNode = (child: ReactNode) =>
  child === null || child === undefined || (typeof child === "string" && child.trim() === "");

/**
 * Groups consecutive direct child callouts of a `pair` callout into side-by-side rows while
 * keeping any text or other blocks between them at full width in source order.
 * Returns `isPair: false` when there are no direct child callouts, so it renders as an ordinary callout.
 */
function groupPairBlocks(items: ReactNode[]): { isPair: boolean; content: ReactNode[] } {
  if (!items.some(isCalloutElement)) return { isPair: false, content: items };

  const content: ReactNode[] = [];
  let run: ReactNode[] = [];
  let pendingWhitespace: ReactNode[] = [];
  let groupIndex = 0;

  const flushRun = () => {
    if (run.length === 0) return;
    content.push(
      <div key={`pair-group-${groupIndex++}`} className={styles.pairGroup} data-pair-cols={Math.min(run.length, 4)}>
        {run}
      </div>,
    );
    run = [];
  };

  for (const item of items) {
    if (isCalloutElement(item)) {
      pendingWhitespace = [];
      run.push(item);
    } else if (isWhitespaceNode(item)) {
      if (run.length > 0) pendingWhitespace.push(item);
      else content.push(item);
    } else {
      flushRun();
      content.push(...pendingWhitespace, item);
      pendingWhitespace = [];
    }
  }
  flushRun();
  content.push(...pendingWhitespace);
  return { isPair: true, content };
}

const NoteBlockquote: FC<{ node?: ExtraProps["node"]; children?: ReactNode } & SourceLineProps> = ({
  node,
  children,
  ...sourceLines
}) => {
  const callout = readCallout(node);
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
  const bodyBlocks = [...blocks.slice(0, index), body, ...blocks.slice(index + 1)];
  const grouped = callout.type === "pair" ? groupPairBlocks(bodyBlocks) : { isPair: false, content: bodyBlocks };
  return (
    <Callout
      type={callout.type}
      title={anchor ? [anchor, ...titleContent] : titleContent}
      pair={grouped.isPair}
      blockLine={sourceLines["data-block-line"]}
      blockEnd={sourceLines["data-block-end"]}
    >
      {grouped.content}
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
  const { pdfPaths, open: openPdf } = useContext(PdfLinksContext);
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
  const { markdown, actions, actionLinkOffsets, sourceOffsets, pictures } = useMemo(
    () =>
      prepareObsidianMarkdown(content, {
        notePath: path,
        notePaths,
        assetPaths,
        ...(pdfPaths && { pdfPaths, pdfUrl }),
        assetUrl,
        noteUrl,
        chooseUrl,
        embedUrl,
        ...(canCreate && { createUrl }),
      }),
    [path, content, notePaths, assetPaths, pdfPaths, canCreate],
  );

  // By line, since quoted, raw HTML and setext headings do not take a block marker.
  const headings = useMemo(() => new Map(listHeadings(content).map(heading => [heading.line, heading.insertOffset])), [content]);

  const references = useMemo(() => {
    const found = actions.flatMap(action => (action.kind === "reference" ? [action.reference] : []));
    return found.length > 0 ? found : NO_REFERENCES;
  }, [actions]);

  const urlTransform: UrlTransform = (url, key, node) => {
    const offset = node.position?.start.offset;
    const scheme = [ACTION_SCHEME, REFERENCE_SCHEME].find(known => url.startsWith(known));
    if (key === "href" && scheme) {
      const index = Number(url.slice(scheme.length));
      // Only links generated at a scanner-recognized marker's location may run actions.
      return offset !== undefined && actionLinkOffsets[index] === offset && url === scheme + index ? url : "";
    }
    if (key === "href" && (url.startsWith(CHOOSE_PREFIX) || url.startsWith(CREATE_PREFIX) || url.startsWith(EMBED_PREFIX) || url.startsWith(PDF_PREFIX))) return url;
    if (/^(?:https?:|mailto:)/i.test(url) || url.startsWith(NOTE_PREFIX) || url.startsWith(ASSET_PREFIX)) return url;
    if (key === "href" && pdfPaths) {
      const pdf = resolvePdfDestination(url, { notePaths, assetPaths, pdfPaths }, path);
      if (pdf) return pdfUrl(resolvedPaths(pdf.resolution), readPdfPage(pdf.fragment));
    }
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
      a: function MarkdownLink({ href, children, node }) {
        // Give a linked picture its own preview and actions, with the destination beside it.
        if (!inPreview && !readOnly && node?.children.some(child => child.type === "element" && child.tagName === "img")) {
          return <>{children}<MarkdownLink href={href}>Open link</MarkdownLink></>;
        }
        // The URL filter turns a blocked link into "": keep its text, drop the link.
        if (!href) return <span>{children}</span>;
        if (href.startsWith(REFERENCE_SCHEME)) {
          const found = actions[Number(href.slice(REFERENCE_SCHEME.length))];
          if (readOnly || found?.kind !== "reference") return <span>{children}</span>;
          return <MarkedReference found={found} words={node ? textOf(node).replace(/\s+/g, " ").trim() : ""}>{children}</MarkedReference>;
        }
        if (href.startsWith(ACTION_SCHEME)) {
          const action = actions[Number(href.slice(ACTION_SCHEME.length))];
          return action && action.kind !== "reference" ? (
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
        if (href.startsWith(PDF_PREFIX)) {
          const asked = new URLSearchParams(href.slice(PDF_PREFIX.length));
          const candidates = asked.getAll("path").filter(candidate => pdfPaths?.includes(candidate));
          if (candidates.length === 0) {
            return <span className={styles.missingLink} title="This PDF is not in the vault">{children}<span className="visually-hidden"> (missing PDF)</span></span>;
          }
          // The document would open over the preview or dialog it was asked from.
          if (inPreview) return <span>{children}</span>;
          const page = parsePageNumber(asked.get("page") ?? "");
          return (
            <a
              className={styles.noteLink}
              href="#"
              aria-haspopup="dialog"
              data-span={span}
              onClick={event => {
                event.preventDefault();
                if (candidates.length === 1) return openPdf(candidates[0]!, page, event.currentTarget);
                choiceLink.current = event.currentTarget;
                setChoice({ candidates, pdfPage: page, fragment: undefined, newTab: false, content });
              }}
              onMouseDown={event => { if (event.button === 1) event.preventDefault(); }}
              onAuxClick={event => { if (event.button === 1) event.preventDefault(); }}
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
      img: ({ src, alt, width, node }) => (
        <NotePicture
          shareable={!inPreview && !readOnly}
          src={typeof src === "string" ? src : undefined}
          alt={alt}
          width={width}
          offset={pictures.get(Number(node?.properties.dataPictureAt ?? NaN))}
        />
      ),
      blockquote: NoteBlockquote,
    };
  }, [actions, assetPaths, content, headings, inPreview, notePaths, openPdf, pdfPaths, pictures, readOnly]);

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
    <EditingContext.Provider value={editing}><ReferencesContext.Provider value={references}>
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
          {...(choice.pdfPage === undefined ? {
            candidates: choice.candidates.filter(candidate => notePaths.includes(candidate)),
            addressOf: (target: string) => noteUrl(target, choice.fragment),
          } : {
            title: "Which PDF?",
            candidates: choice.candidates,
            onChoose: (target: string) => openPdf(target, choice.pdfPage ?? null, choiceLink.current),
          })}
          newTab={choice.newTab}
          returnFocusRef={choiceLink}
          onClose={() => setChoice(null)}
        />
      )}
    </ReferencesContext.Provider></EditingContext.Provider>
  );
};

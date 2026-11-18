import {
  Children,
  cloneElement,
  createContext,
  isValidElement,
  useContext,
  useMemo,
  type FC,
  type JSX,
  type ReactElement,
  type ReactNode,
} from "react";
import ReactMarkdown, { type Components, type ExtraProps } from "react-markdown";
import { Link } from "react-router-dom";
import remarkGfm from "remark-gfm";
import {
  listHeadings,
  scanActions,
  scanObsidianSpans,
  type FoundAction,
  type MarkerProblem,
} from "shared/domain/notes/actionScanner.js";
import { prepareObsidianMarkdown, type PreparedAction } from "shared/domain/notes/obsidian.js";
import { Button } from "src/components/Button/Button.js";
import { ActionControl } from "./ActionControl.js";
import { AuthImage } from "./AuthImage.js";
import { Callout } from "./Callout.js";
import styles from "./NoteMarkdown.module.css";
import { parseCallout } from "./parseCallout.js";

interface NoteMarkdownProps {
  path: string;
  content: string;
  notePaths: string[];
  assetPaths: string[];
  /** Shows the controls that add, edit and delete actions. */
  editable?: boolean;
  /** A change is being saved. */
  editsDisabled?: boolean;
  /** `offset` is a line start in `content`, as is every target's range. */
  onAddAction?: (offset: number) => void;
  onEditAction?: (target: FoundAction | MarkerProblem) => void;
  onDeleteAction?: (target: FoundAction | MarkerProblem) => void;
}

type Editing = Pick<NoteMarkdownProps, "editable" | "editsDisabled" | "onAddAction" | "onEditAction" | "onDeleteAction">;

// A context, so a change of handlers does not remount the actions and lose their run state.
const EditingContext = createContext<Editing>({});

const AddActionButton: FC<{ offset: number; name: string }> = ({ offset, name }) => {
  const { editable, editsDisabled, onAddAction } = useContext(EditingContext);
  if (!editable) return null;
  return (
    <Button
      variant="ghost"
      size="sm"
      aria-label={name}
      disabled={editsDisabled}
      onClick={() => onAddAction?.(offset)}
    >
      + Add action
    </Button>
  );
};

interface MarkedActionProps {
  action: PreparedAction;
  /** The same marker as the note's own text reads; what an edit works on. */
  target: FoundAction | MarkerProblem | undefined;
  children?: ReactNode;
}

const MarkedAction: FC<MarkedActionProps> = ({ action, target, children }) => {
  const { editable, editsDisabled, onEditAction, onDeleteAction } = useContext(EditingContext);
  return (
    <ActionControl
      // Edits are named and made from the original text, not the disarmed text that is rendered.
      action={target && "form" in target ? { kind: "action", ...target } : action}
      editable={editable && target !== undefined}
      editsDisabled={editsDisabled}
      onEdit={() => target && onEditAction?.(target)}
      onDelete={() => target && onDeleteAction?.(target)}
    >
      {children}
    </ActionControl>
  );
};

/** Where an action added at the top goes: after the frontmatter, which must stay first. */
function topOffset(content: string): number {
  const first = scanObsidianSpans(content)[0];
  return first?.kind === "frontmatter" ? first.end : Number(content.startsWith("\uFEFF"));
}

const ACTION_SCHEME = "ttrpg-action:";
const NOTE_PREFIX = "/notes?note=";
const ASSET_PREFIX = "/api/notes/asset?";

// `encodeURIComponent` leaves parentheses alone, and they would end a Markdown link destination.
function encodePath(path: string): string {
  return encodeURIComponent(path).replace(/\(/g, "%28").replace(/\)/g, "%29");
}

const assetUrl = (path: string) => ASSET_PREFIX + "path=" + encodePath(path);
// The heading is dropped: scrolling to a heading is out of scope for now.
const noteUrl = (path: string) => NOTE_PREFIX + encodePath(path);

/**
 * Only a marker makes an action. The preparer writes `ttrpg-action:` links for markers, so the same
 * scheme typed in a note is broken first. The look-alike hyphen keeps the text and every offset.
 */
const disarmTypedActionLinks = (content: string) => content.replace(/(ttrpg)-(?=action:)/gi, "$1\u2010");

/** The allow-list: web links, mail, action markers and the app's own note and asset URLs. Everything else is dropped. */
function urlTransform(url: string): string {
  if (/^(?:https?:|mailto:|ttrpg-action:)/i.test(url)) return url;
  if (url.startsWith(NOTE_PREFIX) || url.startsWith(ASSET_PREFIX)) return url;
  return "";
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

const CALLOUT_MARKER = /^\[![\w-]+\][+-]?[ \t]*/;

const NoteBlockquote: FC<{ node?: ExtraProps["node"]; children?: ReactNode }> = ({ node, children }) => {
  const firstElement = node?.children.find(child => child.type === "element");
  const callout =
    firstElement?.type === "element" && firstElement.tagName === "p" && firstElement.children[0]?.type === "text"
      ? parseCallout(textOf(firstElement))
      : null;
  if (!callout) return <blockquote>{children}</blockquote>;

  const blocks = Children.toArray(children);
  const index = blocks.findIndex(block => isValidElement(block));
  const paragraph = blocks[index] as ElementWithChildren;
  const { first, rest } = splitFirstLine(paragraph.props.children);
  // The title keeps its markup, so a link or an action marker on the title line is not lost.
  const [lead, ...others] = first;
  const title =
    typeof lead === "string" ? [lead.replace(CALLOUT_MARKER, ""), ...others].filter(part => part !== "") : first;
  const body = rest.some(part => part !== "") ? cloneElement(paragraph, undefined, ...rest) : null;

  return (
    <Callout type={callout.type} title={title.length > 0 ? title : callout.title}>
      {[...blocks.slice(0, index), body, ...blocks.slice(index + 1)]}
    </Callout>
  );
};

/** Visible text of a heading, without the labels of the actions in it. */
function headingText(node: HastChild): string {
  if (node.type !== "element") return textOf(node);
  const href = node.properties.href;
  if (typeof href === "string" && href.startsWith(ACTION_SCHEME)) return "";
  return node.children.map(headingText).join("");
}

export const NoteMarkdown: FC<NoteMarkdownProps> = ({ path, content, notePaths, assetPaths, ...editing }) => {
  const { markdown, actions } = useMemo(
    () =>
      prepareObsidianMarkdown(disarmTypedActionLinks(content), {
        notePath: path,
        notePaths,
        assetPaths,
        assetUrl,
        noteUrl,
      }),
    [path, content, notePaths, assetPaths],
  );

  // The original text: disarming keeps every offset, but not every character.
  const source = useMemo(() => {
    const { actions: found, problems } = scanActions(content);
    return {
      markers: new Map([...found, ...problems].map(marker => [marker.range.start, marker])),
      // By line, not by order: a quoted or underlined heading is rendered but takes no block marker.
      headings: new Map(listHeadings(content).map(heading => [heading.line, heading.insertOffset])),
    };
  }, [content]);

  const components = useMemo<Components>(() => {
    const Heading = ({ node, children, ...props }: JSX.IntrinsicElements["h1"] & ExtraProps) => {
      const Tag = node?.tagName as "h1" | "h2" | "h3" | "h4" | "h5" | "h6";
      const offset = source.headings.get(node?.position?.start.line ?? 0);
      return (
        <>
          <Tag {...props}>{children}</Tag>
          {node && offset !== undefined && (
            <AddActionButton offset={offset} name={`Add action under ${headingText(node).trim()}`} />
          )}
        </>
      );
    };

    return {
      h1: Heading,
      h2: Heading,
      h3: Heading,
      h4: Heading,
      h5: Heading,
      h6: Heading,
      a: ({ href, children }) => {
        // The URL filter turns a blocked link into "": keep its text, drop the link.
        if (!href) return <span>{children}</span>;
        if (href.startsWith(ACTION_SCHEME)) {
          const action = actions[Number(href.slice(ACTION_SCHEME.length))];
          return action ? (
            <MarkedAction action={action} target={source.markers.get(action.range.start)}>{children}</MarkedAction>
          ) : (
            <span role="note" className={styles.actionInvalid}>Invalid action: marker not found</span>
          );
        }
        if (href.startsWith(NOTE_PREFIX)) return <Link to={href}>{children}</Link>;
        return (
          <a href={href} target="_blank" rel="noopener noreferrer">
            {children}
          </a>
        );
      },
      img: ({ src, alt }) => <AuthImage src={typeof src === "string" ? src : undefined} alt={alt} />,
      blockquote: NoteBlockquote,
    };
  }, [actions, source]);

  return (
    <EditingContext.Provider value={editing}>
      <div className={styles.markdown}>
        <AddActionButton offset={topOffset(content)} name="Add action at the top of the note" />
        <ReactMarkdown remarkPlugins={[remarkGfm]} urlTransform={urlTransform} components={components}>
          {markdown}
        </ReactMarkdown>
      </div>
    </EditingContext.Provider>
  );
};

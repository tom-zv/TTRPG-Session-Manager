import {
  createContext, useContext, useEffect, useId, useRef, useState, type FC, type KeyboardEvent, type ReactNode,
} from "react";
import { Link } from "react-router-dom";
import { Button } from "src/components/Button/Button.js";
import { Popover, type PopoverAnchor } from "src/components/Popover/Popover.js";
import { useMediaQuery } from "src/hooks/useMediaQuery.js";
import { NARROW_PANES_QUERY, NOTE_LINK_STATE } from "../../services/workspaceState.js";
import { EmbedScopeContext, passageTitle } from "./NoteEmbed.js";
import { NoteMarkdown } from "./NoteMarkdown.js";
import styles from "./NoteMarkdown.module.css";
import { PassageState, usePassage } from "./usePassage.js";

/** How long the pointer or the keyboard focus rests on a link before its preview opens. */
export const PREVIEW_DELAY = 400;
/** How long the pointer may take from the link to the preview. */
const CLOSE_DELAY = 150;
/** The most blocks a preview shows. */
const PREVIEW_BLOCKS = 40;

interface NoteLinkOptions {
  /** A cue is being placed or dragged. */
  previewsOff?: boolean;
  /** Shows the passage in the pane beside. */
  onOpenBeside?: (path: string, fragment: string | undefined) => void;
  /** Inside a preview: links there have none of their own, and Tab passes them by. */
  inPreview?: boolean;
}

export const NoteLinkContext = createContext<NoteLinkOptions>({});

// One preview at a time in the page.
let closeOpenPreview: (() => void) | null = null;

/** `:focus-visible`: the keyboard put the focus there. */
function isFocusVisible(element: HTMLElement): boolean {
  try {
    return element.matches(":focus-visible");
  } catch {
    return true;
  }
}

const inLink = (target: EventTarget) => target instanceof Element && target.closest("a[href]") !== null;

interface PreviewProps {
  path: string;
  fragment: string | undefined;
  notePaths: string[];
  assetPaths: string[];
}

const PreviewBody: FC<PreviewProps> = ({ path, fragment, notePaths, assetPaths }) => {
  const passage = usePassage(path, fragment, { enabled: true });
  return (
    // Not a stop of its own on the way through the preview's controls.
    <div className={styles.previewBody} tabIndex={-1}>
      {passage.status !== "ready" ? (
        <PassageState passage={passage} />
      ) : (
        <NoteMarkdown
          path={path}
          content={passage.content}
          notePaths={notePaths}
          assetPaths={assetPaths}
          passage={{ range: passage.range, limit: PREVIEW_BLOCKS }}
        />
      )}
    </div>
  );
};

/** Open beside, where the screen has room for panes side by side. */
const BesideButton: FC<{ onPress: () => void }> = ({ onPress }) =>
  useMediaQuery(NARROW_PANES_QUERY) ? null : <Button size="sm" variant="ghost" onClick={onPress}>Open beside</Button>;

interface NoteLinkProps extends PreviewProps {
  to: string;
  className: string;
  span: string | undefined;
  children: ReactNode;
}

/**
 * A link to one existing note. Resting the pointer or the keyboard focus on it shows its passage
 * over the page, with Open and Open beside; the link itself does what it always did.
 */
export const NoteLink: FC<NoteLinkProps> = ({ to, path, fragment, notePaths, assetPaths, className, span, children }) => {
  const { previewsOff = false, onOpenBeside, inPreview = false } = useContext(NoteLinkContext);
  const [open, setOpen] = useState(false);
  const linkRef = useRef<HTMLAnchorElement>(null);
  const openRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const openTimer = useRef<number | undefined>(undefined);
  const closeTimer = useRef<number | undefined>(undefined);
  const hovered = useRef(false);
  /** Closed by the GM: it stays closed until the pointer or the focus leaves and returns. */
  const dismissed = useRef(false);

  const [close] = useState(() => () => {
    window.clearTimeout(openTimer.current);
    window.clearTimeout(closeTimer.current);
    // A panel that goes from under the pointer reports no leave.
    hovered.current = false;
    setOpen(false);
  });
  const dismiss = () => {
    dismissed.current = true;
    if (hovered.current) {
      // With the pointer on the panel the link gets no leave either: it is off the link once it moves elsewhere.
      document.addEventListener("pointermove", ({ target }) => {
        if (!(target instanceof Node && linkRef.current?.contains(target))) dismissed.current = false;
      }, { once: true });
    }
    close();
  };

  const holdsFocus = () => {
    const active = document.activeElement;
    return active !== null && (active === linkRef.current || panelRef.current?.contains(active) === true);
  };
  const scheduleOpen = () => {
    window.clearTimeout(closeTimer.current);
    if (dismissed.current || previewsOff || open) return;
    window.clearTimeout(openTimer.current);
    openTimer.current = window.setTimeout(() => {
      if (closeOpenPreview !== close) closeOpenPreview?.();
      closeOpenPreview = close;
      setOpen(true);
    }, PREVIEW_DELAY);
  };
  const scheduleClose = () => {
    window.clearTimeout(openTimer.current);
    window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => {
      if (!hovered.current && !holdsFocus()) close();
    }, CLOSE_DELAY);
  };

  useEffect(() => () => {
    close();
    if (closeOpenPreview === close) closeOpenPreview = null;
  }, [close]);
  if (previewsOff && open) setOpen(false);
  useEffect(() => {
    if (previewsOff) window.clearTimeout(openTimer.current);
  }, [previewsOff]);

  // The popover focuses its anchor on Escape. That must not pull the focus out of an editor elsewhere.
  const anchorRef = useRef<PopoverAnchor>({
    getBoundingClientRect: () => linkRef.current!.getBoundingClientRect(),
    contains: node => linkRef.current?.contains(node) === true,
    focus: () => {
      if (holdsFocus()) linkRef.current?.focus({ preventScroll: true });
    },
  });

  const link = (
    <Link
      ref={linkRef}
      className={className}
      to={to}
      state={NOTE_LINK_STATE}
      // Following a passage link again is a new jump, so it does not replace the entry it matches.
      replace={to.includes("#") ? false : undefined}
      data-span={span}
      tabIndex={inPreview ? -1 : undefined}
      onPointerEnter={inPreview ? undefined : event => {
        if (event.pointerType === "touch") return;
        hovered.current = true;
        scheduleOpen();
      }}
      onPointerLeave={inPreview ? undefined : () => {
        hovered.current = false;
        dismissed.current = false;
        scheduleClose();
      }}
      onFocus={inPreview ? undefined : event => {
        if (isFocusVisible(event.currentTarget)) scheduleOpen();
      }}
      onBlur={inPreview ? undefined : () => {
        dismissed.current = false;
        scheduleClose();
      }}
      onClick={inPreview ? undefined : dismiss}
      onAuxClick={inPreview ? undefined : dismiss}
      onDragStart={inPreview ? undefined : dismiss}
      onMouseDown={inPreview ? undefined : dismiss}
      onKeyDown={event => {
        if (event.key !== "Tab" || event.shiftKey || !open) return;
        event.preventDefault();
        openRef.current?.focus({ preventScroll: true });
      }}
    >
      {children}
    </Link>
  );
  if (inPreview) return link;

  /** Tab leaves the preview for what follows the link; Shift+Tab goes back to the link. */
  const leaveByTab = (event: KeyboardEvent) => {
    if (event.key !== "Tab" || !panelRef.current) return;
    const controls = [...panelRef.current.querySelectorAll<HTMLElement>("button:not([disabled])")];
    if (event.target !== (event.shiftKey ? controls[0] : controls.at(-1))) return;
    // Without preventDefault the browser moves on from the link to what follows it.
    linkRef.current?.focus({ preventScroll: true });
    if (event.shiftKey) event.preventDefault();
    else dismiss();
  };

  const title = passageTitle(path, fragment);
  return (
    <>
      {link}
      {open && !previewsOff && (
        <Popover
          id={panelId}
          label={`Preview of ${title}`}
          anchorRef={anchorRef}
          maxHeight={440}
          className={styles.preview}
          onClose={fromKeyboard => (fromKeyboard ? dismiss() : close())}
          onPointerEnter={() => {
            hovered.current = true;
            window.clearTimeout(closeTimer.current);
          }}
          onPointerLeave={() => {
            hovered.current = false;
            scheduleClose();
          }}
          onKeyDown={leaveByTab}
        >
          <div
            ref={panelRef}
            className={styles.previewPanel}
            onBlur={scheduleClose}
            // A link followed here is followed from the pane of the link that was rested on.
            onClickCapture={event => {
              if (inLink(event.target)) linkRef.current?.focus({ preventScroll: true });
            }}
            // Only once the link has acted: closing removes it, and the browser would load its address.
            onClick={event => {
              if (inLink(event.target)) dismiss();
            }}
          >
            <header className={styles.previewHeader}>
              <div className={styles.previewName}>
                <p className={styles.previewTitle}>{title}</p>
                <p className={styles.previewFolder}>
                  {path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "Vault root"}
                </p>
              </div>
              <Button ref={openRef} size="sm" onClick={() => linkRef.current?.click()}>Open</Button>
              {onOpenBeside && (
                <BesideButton
                  onPress={() => {
                    dismiss();
                    onOpenBeside(path, fragment);
                  }}
                />
              )}
            </header>
            <EmbedScopeContext.Provider value={null}>
              <NoteLinkContext.Provider value={{ inPreview: true }}>
                <PreviewBody path={path} fragment={fragment} notePaths={notePaths} assetPaths={assetPaths} />
              </NoteLinkContext.Provider>
            </EmbedScopeContext.Provider>
          </div>
        </Popover>
      )}
    </>
  );
};

import {
  createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState,
  type FC, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject,
} from "react";
import { FiColumns, FiExternalLink, FiFileText } from "react-icons/fi";
import { Link } from "react-router-dom";
import { Button } from "src/components/Button/Button.js";
import { Popover, type PopoverAnchor } from "src/components/Popover/Popover.js";
import { useMediaQuery } from "src/hooks/useMediaQuery.js";
import { useContextMenu } from "src/pages/Compendium/components/ActionMenu/useContextMenu.js";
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
export const BesideButton: FC<{ onPress: () => void }> = ({ onPress }) =>
  useMediaQuery(NARROW_PANES_QUERY) ? null : <Button size="sm" variant="ghost" onClick={onPress}>Open beside</Button>;

interface PreviewOptions {
  /** No preview shows, and none that was on its way opens. */
  off: boolean;
  /** The keyboard focus is on the link or in its preview, which then stays. */
  holdsFocus: () => boolean;
  /** Whether a node is part of the link that was rested on. */
  isOnTrigger: (node: Node) => boolean;
}

/**
 * When the preview of a link is open: after a rest on the link, while the pointer or the focus is
 * on either, one at a time in the page, and not again after the GM closed it until they have left.
 */
export function usePreview({ off, holdsFocus, isOnTrigger }: PreviewOptions) {
  const [open, setOpen] = useState(false);
  const isOpen = useRef(false);
  const openTimer = useRef<number | undefined>(undefined);
  const closeTimer = useRef<number | undefined>(undefined);
  const hovered = useRef(false);
  /** Closed by the GM: it stays closed until the pointer or the focus leaves and returns. */
  const dismissed = useRef(false);
  // The timers ask what is so when they fire.
  const latest = useRef({ off, holdsFocus, isOnTrigger });
  useLayoutEffect(() => { latest.current = { off, holdsFocus, isOnTrigger }; });

  const [preview] = useState(() => {
    const close = () => {
      window.clearTimeout(openTimer.current);
      window.clearTimeout(closeTimer.current);
      // A panel that goes from under the pointer reports no leave.
      hovered.current = false;
      isOpen.current = false;
      setOpen(false);
    };
    const scheduleOpen = () => {
      window.clearTimeout(closeTimer.current);
      if (dismissed.current || latest.current.off || isOpen.current) return;
      window.clearTimeout(openTimer.current);
      openTimer.current = window.setTimeout(() => {
        if (closeOpenPreview !== close) closeOpenPreview?.();
        closeOpenPreview = close;
        isOpen.current = true;
        setOpen(true);
      }, PREVIEW_DELAY);
    };
    const scheduleClose = () => {
      window.clearTimeout(openTimer.current);
      window.clearTimeout(closeTimer.current);
      closeTimer.current = window.setTimeout(() => {
        if (!hovered.current && !latest.current.holdsFocus()) close();
      }, CLOSE_DELAY);
    };
    const dismiss = () => {
      dismissed.current = true;
      if (hovered.current) {
        // With the pointer on the panel the link gets no leave either: it is off the link once it moves elsewhere.
        document.addEventListener("pointermove", ({ target }) => {
          if (!(target instanceof Node && latest.current.isOnTrigger(target))) dismissed.current = false;
        }, { once: true });
      }
      close();
    };
    return {
      close,
      scheduleOpen,
      scheduleClose,
      dismiss,
      /** Something else took over: a preview the pointer was waiting for or had open stays closed. */
      interrupt: () => (hovered.current ? dismiss() : close()),
      enterLink() {
        hovered.current = true;
        scheduleOpen();
      },
      leaveLink() {
        hovered.current = false;
        dismissed.current = false;
        scheduleClose();
      },
      blurLink() {
        dismissed.current = false;
        scheduleClose();
      },
      enterPanel() {
        hovered.current = true;
        window.clearTimeout(closeTimer.current);
      },
      leavePanel() {
        hovered.current = false;
        scheduleClose();
      },
    };
  });

  useEffect(() => () => {
    preview.close();
    if (closeOpenPreview === preview.close) closeOpenPreview = null;
  }, [preview]);
  if (off && open) setOpen(false);
  useEffect(() => {
    if (!off) return;
    window.clearTimeout(openTimer.current);
    isOpen.current = false;
  }, [off]);

  return { ...preview, open: open && !off };
}

interface PreviewCardProps extends PreviewProps {
  id: string;
  anchorRef: RefObject<PopoverAnchor | null>;
  preview: ReturnType<typeof usePreview>;
  panelRef: RefObject<HTMLDivElement | null>;
  /** The buttons beside the title. */
  actions: ReactNode;
  onKeyDown?: (event: KeyboardEvent) => void;
  onMouseDown?: (event: MouseEvent) => void;
  onClickCapture?: (event: MouseEvent) => void;
  onClick?: (event: MouseEvent) => void;
}

/** The passage a link leads to, over the page. */
export const PreviewCard: FC<PreviewCardProps> = ({
  id, anchorRef, preview, panelRef, actions, path, fragment, notePaths, assetPaths, onKeyDown, onMouseDown, onClickCapture, onClick,
}) => {
  const title = passageTitle(path, fragment);
  return (
    <Popover
      id={id}
      label={`Preview of ${title}`}
      anchorRef={anchorRef}
      maxHeight={440}
      className={styles.preview}
      onClose={fromKeyboard => (fromKeyboard ? preview.dismiss() : preview.close())}
      isPassing
      onPointerEnter={preview.enterPanel}
      onPointerLeave={preview.leavePanel}
      onKeyDown={onKeyDown}
    >
      {/* The listeners watch the controls inside; the div itself is not one. */}
      {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */}
      <div
        ref={panelRef}
        className={styles.previewPanel}
        onBlur={preview.scheduleClose}
        onMouseDown={onMouseDown}
        onClickCapture={onClickCapture}
        onClick={onClick}
      >
        <header className={styles.previewHeader}>
          <div className={styles.previewName}>
            <p className={styles.previewTitle}>{title}</p>
            <p className={styles.previewFolder}>
              {path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "Vault root"}
            </p>
          </div>
          {actions}
        </header>
        <EmbedScopeContext.Provider value={null}>
          <NoteLinkContext.Provider value={{ inPreview: true }}>
            <PreviewBody path={path} fragment={fragment} notePaths={notePaths} assetPaths={assetPaths} />
          </NoteLinkContext.Provider>
        </EmbedScopeContext.Provider>
      </div>
    </Popover>
  );
};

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
  const linkRef = useRef<HTMLAnchorElement>(null);
  const openRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();

  const holdsFocus = () => {
    const active = document.activeElement;
    return active !== null && (active === linkRef.current || panelRef.current?.contains(active) === true);
  };
  const preview = usePreview({ off: previewsOff, holdsFocus, isOnTrigger: node => linkRef.current?.contains(node) === true });
  const { open, dismiss } = preview;

  // The popover focuses its anchor on Escape. That must not pull the focus out of an editor elsewhere.
  const anchorRef = useRef<PopoverAnchor>({
    getBoundingClientRect: () => linkRef.current!.getBoundingClientRect(),
    contains: node => linkRef.current?.contains(node) === true,
    focus: () => {
      if (holdsFocus()) linkRef.current?.focus({ preventScroll: true });
    },
  });

  const menu = useContextMenu<HTMLAnchorElement>(target => inPreview ? null : {
    label: `Actions for ${target.textContent}`,
    items: [
      { label: "Open", icon: <FiFileText />, onSelect: () => target.click() },
      ...(onOpenBeside ? [{ label: "Open beside", icon: <FiColumns />, onSelect: () => onOpenBeside(path, fragment) }] : []),
      { label: "Open in a new browser tab", icon: <FiExternalLink />, onSelect: () => window.open(target.href, "_blank", "noopener") },
    ],
  }, { overLinks: true });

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
        if (event.pointerType !== "touch") preview.enterLink();
      }}
      onPointerLeave={inPreview ? undefined : preview.leaveLink}
      onFocus={inPreview ? undefined : event => {
        if (isFocusVisible(event.currentTarget)) preview.scheduleOpen();
      }}
      onBlur={inPreview ? undefined : preview.blurLink}
      onClick={inPreview ? undefined : dismiss}
      onAuxClick={inPreview ? undefined : dismiss}
      onContextMenu={event => {
        dismiss();
        menu.open(event, event.currentTarget);
      }}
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

  return (
    <>
      {link}
      {menu.menu}
      {open && (
        <PreviewCard
          id={panelId}
          anchorRef={anchorRef}
          preview={preview}
          panelRef={panelRef}
          path={path}
          fragment={fragment}
          notePaths={notePaths}
          assetPaths={assetPaths}
          onKeyDown={leaveByTab}
          // A link followed here is followed from the pane of the link that was rested on.
          onClickCapture={event => {
            if (inLink(event.target)) linkRef.current?.focus({ preventScroll: true });
          }}
          // Only once the link has acted: closing removes it, and the browser would load its address.
          onClick={event => {
            if (inLink(event.target)) dismiss();
          }}
          actions={(
            <>
              <Button ref={openRef} size="sm" onClick={() => linkRef.current?.click()}>Open</Button>
              {onOpenBeside && (
                <BesideButton
                  onPress={() => {
                    dismiss();
                    onOpenBeside(path, fragment);
                  }}
                />
              )}
            </>
          )}
        />
      )}
    </>
  );
};

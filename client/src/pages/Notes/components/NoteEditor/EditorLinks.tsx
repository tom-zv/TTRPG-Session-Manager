/** Following and previewing the links of a note while it is being edited. */
import { useContext, useId, useMemo, useRef, useState, type MouseEvent } from "react";
import { findPassageLine, readPassageHash, readPdfPage } from "shared/domain/notes/linkTarget.js";
import { decodeDestination, isImageTarget, resolveReference, type FoundReference, type VaultPaths } from "shared/domain/notes/noteReferences.js";
import { resolvedPaths } from "shared/domain/notes/obsidian.js";
import { Button } from "src/components/Button/Button.js";
import type { PopoverAnchor } from "src/components/Popover/Popover.js";
import { textareaValue } from "../../hooks/useNoteDraft.js";
import type { EditorLink, EditorPlace, LinkKind } from "../../services/noteSurface.js";
import { LinkChooser } from "../NoteMarkdown/LinkChooser.js";
import { BesideButton, PreviewCard, usePreview } from "../NoteMarkdown/NotePreview.js";
import { NOTE_PREFIX } from "../NoteMarkdown/noteUrls.js";
import { PdfLinksContext } from "../NotePdf.js";

type Reference = NonNullable<EditorLink["reference"]>;

/** As the reader resolves it: the shared function needs only what the link names. */
const resolve = ({ syntax, target, fragment }: Reference, vault: VaultPaths, path: string) =>
  resolveReference({ syntax, target, fragment } as FoundReference, vault, path);

/**
 * How the editor shows each link into the vault. A link is called missing only when every note is
 * listed; a picture or a file the app does not open is no link.
 */
export function linkKindIn(vault: VaultPaths | null, isCut: boolean, path: string): LinkKind {
  return reference => {
    if (!vault) return reference.syntax !== "wikilink" && isImageTarget(reference.target) ? null : "link";
    const { kind, resolution } = resolve(reference, vault, path);
    if (!resolution || (kind !== "note" && kind !== "pdf")) return null;
    return resolution.status === "missing" && !isCut ? "missing" : "link";
  };
}

interface EditorLinksOptions {
  path: string;
  place: EditorPlace;
  /** The draft as it is, to tell whether what is shown still belongs to it. */
  draft: string;
  vault: VaultPaths | null;
  isCut: boolean;
  /** The editor is hidden, saving, composing, or has a list or dialog open: no preview. */
  previewsOff: boolean;
  isActive: boolean;
  onOpenNewTab?: (path: string, edit: boolean, fragment?: string) => void;
  onOpenBeside?: (path: string, fragment: string | undefined) => void;
  /** Offers to create the note a link names. */
  onCreate: (name: string, embed: boolean) => void;
  /** Says why a link led nowhere, or takes that back. */
  onProblem: (problem: string | null) => void;
}

interface Shown {
  link: EditorLink;
  path: string;
  fragment: string | undefined;
  /** The text it was read from. */
  source: string;
}

interface Choice {
  candidates: string[];
  fragment: string | undefined;
  /** Given for a PDF: the page to open it at, or null. */
  pdfPage?: number | null;
}

export function useEditorLinks({
  path, place, draft, vault, isCut, previewsOff, isActive, onOpenNewTab, onOpenBeside, onCreate, onProblem,
}: EditorLinksOptions) {
  const { open: openPdf } = useContext(PdfLinksContext);
  const [hovered, setHovered] = useState<Shown | null>(null);
  const [choice, setChoice] = useState<Choice | null>(null);
  const textRef = useRef<HTMLElement | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const shown = hovered && hovered.source === draft ? hovered : null;

  const preview = usePreview({
    off: previewsOff,
    // Nothing of the preview takes the focus by itself; with it, the GM is using the card.
    holdsFocus: () => panelRef.current?.contains(document.activeElement) === true,
    isOnTrigger: node => (node instanceof Element ? node : node.parentElement)?.closest("[data-link]") != null,
  });
  if (choice && !isActive) setChoice(null);

  const shownRef = useRef(shown);
  shownRef.current = shown;
  const lastBox = useRef({ left: 0, right: 0, top: 0, bottom: 0 });
  const anchorRef = useRef<PopoverAnchor | null>(null);
  anchorRef.current ??= {
    getBoundingClientRect: () => {
      const link = shownRef.current?.link;
      const box = link && place.surface?.textBox(link.textFrom, link.textTo);
      if (box) lastBox.current = box;
      return lastBox.current;
    },
    // A press in the text is outside the popup.
    contains: () => false,
    // Escape from inside the card gives the text the focus back, and takes it from nowhere else.
    focus: () => {
      if (panelRef.current?.contains(document.activeElement)) place.surface?.focus();
    },
  };

  /** Shows a note's passage: here with the caret, elsewhere in a new tab, so that the draft stays. */
  const goTo = (target: string, fragment: string | undefined) => {
    onProblem(null);
    if (target !== path) return onOpenNewTab?.(target, false, fragment);
    const { surface } = place;
    if (fragment === undefined || !surface) return;
    const line = findPassageLine(textareaValue(surface.source()), fragment);
    if (line === null) onProblem(`${fragment.startsWith("^") ? "No block" : "No heading"} “${fragment}” in this note.`);
    else surface.placeCaretAtLine(line, null, true);
  };

  const follow = ({ url, reference }: EditorLink) => {
    preview.interrupt();
    if (url !== undefined) {
      if (/^(?:https?:|mailto:)/i.test(url)) window.open(url, "_blank", "noopener,noreferrer");
      return;
    }
    if (!reference) return;
    if (!vault) return onProblem("The list of notes is not loaded, so the link cannot be followed yet.");
    const { kind, resolution } = resolve(reference, vault, path);
    if (!resolution) return;
    const candidates = resolvedPaths(resolution);
    const fragment = reference.fragment || undefined;
    onProblem(null);
    if (kind === "pdf") {
      const pdfPage = readPdfPage(fragment);
      if (candidates.length === 0) return onProblem("This PDF is not in the vault.");
      if (candidates.length === 1) return openPdf(candidates[0]!, pdfPage, place.surface?.element ?? null);
      return setChoice({ candidates, fragment: undefined, pdfPage });
    }
    if (kind !== "note") return;
    if (candidates.length > 1) return setChoice({ candidates, fragment });
    if (candidates.length === 1) return goTo(candidates[0]!, fragment);
    if (isCut) return onProblem(`“${reference.target}” is not among the notes the list holds.`);
    const name = reference.syntax === "markdown" ? decodeDestination(reference.target) ?? reference.target : reference.target;
    if (onOpenNewTab) onCreate(name, reference.syntax === "embed");
  };

  const hover = (link: EditorLink | null) => {
    if (!link) return preview.leaveLink();
    const { surface } = place;
    if (!surface || !link.reference || !vault) return preview.leaveLink();
    const { kind, resolution } = resolve(link.reference, vault, path);
    // Only one note that is there has something to preview.
    if (kind !== "note" || resolution?.status !== "resolved") return preview.leaveLink();
    // Told of a link means the pointer came to it anew: what closed its card before is over.
    preview.leaveLink();
    // Another link than the one shown starts over.
    if (shownRef.current?.link.from !== link.from) preview.close();
    setHovered({ link, path: resolution.path, fragment: link.reference.fragment || undefined, source: surface.source() });
    preview.enterLink();
  };

  /** A new caret in the link by keyboard shows its text, which the card would cover. */
  const selected = ({ start, end }: { start: number; end: number }) => {
    const link = shownRef.current?.link;
    if (link && [start, end].some(at => at >= link.from && at <= link.to)) preview.interrupt();
  };

  const scrolled = () => {
    const link = shownRef.current?.link;
    if (link && place.surface && !place.surface.textBox(link.textFrom, link.textTo)) preview.close();
  };

  const notePaths = useMemo(() => [...(vault?.notePaths ?? [])], [vault]);
  const assetPaths = useMemo(() => [...(vault?.assetPaths ?? [])], [vault]);

  /** A link in the card never replaces the tab that is being edited. */
  const followInCard = (event: MouseEvent) => {
    const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
    const address = anchor?.getAttribute("href");
    // With a modifier the browser opens its own tab, as in the reader.
    if (!address?.startsWith(NOTE_PREFIX) || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    const [query = "", hash = ""] = address.slice(address.indexOf("?")).split("#");
    const target = new URLSearchParams(query).get("note");
    preview.dismiss();
    if (target) goTo(target, readPassageHash(hash));
  };

  const dismissAnd = (act: () => void) => () => {
    preview.dismiss();
    act();
  };

  const layers = (
    <>
      {preview.open && shown && (
        <PreviewCard
          id={panelId}
          anchorRef={anchorRef}
          preview={preview}
          panelRef={panelRef}
          path={shown.path}
          fragment={shown.fragment}
          notePaths={notePaths}
          assetPaths={assetPaths}
          // The focus stays in the text.
          onMouseDown={event => {
            if (event.target instanceof Element && event.target.closest("button, a")) event.preventDefault();
          }}
          onClickCapture={followInCard}
          actions={(
            <>
              <Button size="sm" onClick={dismissAnd(() => goTo(shown.path, shown.fragment))}>Open</Button>
              {onOpenBeside && <BesideButton onPress={dismissAnd(() => onOpenBeside(shown.path, shown.fragment))} />}
              <Button size="sm" variant="ghost" onClick={dismissAnd(() => place.surface?.placeCaret(shown.link.textFrom))}>
                Edit link
              </Button>
            </>
          )}
        />
      )}
      {choice && (
        <LinkChooser
          {...(choice.pdfPage !== undefined && { title: "Which PDF?" })}
          candidates={choice.candidates}
          onChoose={target => {
            if (choice.pdfPage === undefined) goTo(target, choice.fragment);
            else openPdf(target, choice.pdfPage, place.surface?.element ?? null);
          }}
          newTab={false}
          returnFocusRef={textRef}
          onClose={() => setChoice(null)}
        />
      )}
    </>
  );
  textRef.current = place.surface?.element ?? null;

  return {
    layers,
    follow,
    hover,
    selected,
    scrolled,
    /** Typing and pressing in the text close the card, and keep it closed until the pointer returns. */
    interrupt: preview.interrupt,
  };
}

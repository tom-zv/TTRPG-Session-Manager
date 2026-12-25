/** Two texts of a note with their differences marked. Loaded when a comparison opens, through `loadCompare.ts`. */
import { history, historyKeymap, isolateHistory, standardKeymap } from "@codemirror/commands";
import { MergeView, getChunks, goToNextChunk, goToPreviousChunk, unifiedMergeView, type Chunk } from "@codemirror/merge";
import { EditorState, type ChangeSpec, type Extension, type Text } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { textareaValue, type LineEnding } from "../../../hooks/useNoteDraft.js";
import { noteLanguage } from "../../NoteEditor/surface/noteLanguage.js";
import { noteSource, sourceOf } from "../../NoteEditor/surface/noteSource.js";
import { takeParagraph } from "./paragraphs.js";

export interface CompareOptions {
  left: string;
  right: string;
  leftLabel: string;
  rightLabel: string;
  /** One column, with what only the left text has shown between the lines of the right one. */
  unified: boolean;
  /** Lets the right text be changed. */
  edit?: {
    /** What an added line break is written as. */
    eol: LineEnding;
    /** Names the button at each change that puts the left text in its place. */
    takeLabel: string;
    /** The right text after each change, with its own BOM and line breaks. */
    onEdit: (source: string) => void;
  };
  onCount: (changes: number) => void;
}

export interface Compare {
  next: () => void;
  previous: () => void;
  /** Puts the left text in place of the paragraph at the caret, in the change it is in. False when it is in none. */
  take: () => boolean;
  destroy: () => void;
}

/** Long, very different texts are compared more coarsely instead of holding up the page. */
const diffConfig = { scanLimit: 500, timeout: 1000 };

/**
 * The edit of `right` that gives it the left side of `chunk`. A chunk is counted as if both texts
 * ended with a line break, so one at the end can reach a character past it. One about a blank line beside another has no lines of its own, only its change.
 */
export function takeLeft(left: Text, right: Text, { fromA, toA, fromB, toB, changes }: Chunk): ChangeSpec {
  if (fromA === toA && fromB === toB) {
    return changes.map(change => ({
      from: fromB + change.fromB,
      to: fromB + change.toB,
      insert: left.sliceString(fromA + change.fromA, fromA + change.toA),
    }));
  }
  let insert = left.sliceString(fromA, Math.min(toA, left.length)) + (toA > left.length ? "\n" : "");
  let from = fromB;
  let to = toB;
  if (from > right.length) {
    from = to = right.length;
    insert = `\n${insert.slice(0, -1)}`;
  } else if (to > right.length) {
    to = right.length;
    if (insert !== "") insert = insert.slice(0, -1);
    else if (from > 0) from--;
  }
  return { from, to, insert };
}

export function createCompare(parent: HTMLElement, { left, right, leftLabel, rightLabel, unified, edit, onCount }: CompareOptions): Compare {
  const leftDoc = textareaValue(left);
  const rightDoc = textareaValue(right);
  /** The editor with the right text, which is the only one in one column. */
  let main: EditorView | null = null;
  let counted = -1;

  const chunks = (): readonly Chunk[] => (main && getChunks(main.state)?.chunks) ?? [];
  /** Takes one paragraph of the change; the rest of it is compared again and stays marked. */
  const takeChunk = (chunk: Chunk | undefined, caret = chunk?.fromB ?? 0): boolean => {
    if (!main || !chunk || !edit) return false;
    const leftText = EditorState.create({ doc: leftDoc }).doc;
    const right = main.state.doc;
    main.dispatch({
      changes: takeParagraph(leftText, right, chunk, caret) ?? takeLeft(leftText, right, chunk),
      annotations: isolateHistory.of("full"),
      userEvent: "revert",
    });
    return true;
  };
  const takeButton = (find: (button: HTMLElement) => Chunk | undefined) => {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.take = "";
    button.textContent = unified ? edit!.takeLabel : "→";
    button.title = edit!.takeLabel;
    button.setAttribute("aria-label", edit!.takeLabel);
    // CodeMirror acts on the press alone, which no key makes.
    button.addEventListener("mousedown", event => {
      event.preventDefault();
      event.stopPropagation();
    });
    button.addEventListener("click", () => {
      if (takeChunk(find(button))) main?.focus();
    });
    return button;
  };

  const shared = (label: string): Extension => [
    noteLanguage,
    EditorView.lineWrapping,
    EditorView.darkTheme.of(true),
    EditorView.contentAttributes.of({ "aria-label": label }),
  ];
  const fixed: Extension = [
    EditorState.readOnly.of(true),
    EditorView.contentAttributes.of({ "aria-readonly": "true" }),
    keymap.of(standardKeymap),
  ];
  const count = EditorView.updateListener.of(({ state }) => {
    const found = getChunks(state)?.chunks.length ?? 0;
    if (found === counted) return;
    counted = found;
    onCount(found);
  });
  const rightExtensions: Extension = [
    shared(rightLabel),
    count,
    edit
      ? [
        noteSource(right, edit.eol),
        history(),
        keymap.of([...historyKeymap, ...standardKeymap]),
        EditorView.updateListener.of(({ docChanged, state }) => { if (docChanged) edit.onEdit(sourceOf(state)); }),
      ]
      : fixed,
  ];

  let destroy: () => void;
  if (unified) {
    const view: EditorView = main = new EditorView({
      parent,
      doc: rightDoc,
      extensions: [
        rightExtensions,
        unifiedMergeView({
          original: leftDoc,
          diffConfig,
          mergeControls: edit
            ? type => type === "reject"
              ? takeButton(button => {
                const at = view.posAtDOM(button);
                return chunks().find(({ fromB, toB }) => fromB <= at && at <= toB);
              })
              : document.createElement("span")
            : false,
        }),
      ],
    });
    destroy = () => view.destroy();
  } else {
    const merge = new MergeView({
      parent,
      a: { doc: leftDoc, extensions: [shared(leftLabel), fixed] },
      b: { doc: rightDoc, extensions: rightExtensions },
      diffConfig,
      ...edit && {
        revertControls: "a-to-b" as const,
        // The view numbers its buttons by the change they stand at.
        renderRevertControl: () => takeButton(button => chunks()[Number(button.dataset.chunk)]),
      },
    });
    main = merge.b;
    destroy = () => merge.destroy();
  }
  const view = main;
  counted = chunks().length;
  // Opens at the first change, so that the next one is the second.
  const first = chunks()[0];
  if (first) view.dispatch({ selection: { anchor: Math.min(first.fromB, view.state.doc.length) }, scrollIntoView: true });
  onCount(counted);

  return {
    next: () => { goToNextChunk(view); },
    previous: () => { goToPreviousChunk(view); },
    take: () => {
      const { head } = view.state.selection.main;
      const all = chunks();
      // Right behind one counts too: "next" does not move from there.
      return takeChunk(all.find(({ fromB, toB }) => fromB <= head && (head < toB || head === fromB)) ?? all.find(({ toB }) => toB === head), head);
    },
    destroy,
  };
}

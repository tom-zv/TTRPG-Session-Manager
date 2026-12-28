/** Find and replace inside the note, drawn with the app's own controls. */
import {
  closeSearchPanel, findNext, findPrevious, getSearchQuery, openSearchPanel, replaceAll, replaceNext, search, SearchQuery, setSearchQuery,
} from "@codemirror/search";
import { EditorView, runScopeHandlers, type Command, type KeyBinding, type Panel } from "@codemirror/view";
import { prepareGridEdit } from "./noteTableGrid.js";
import { replacementBlocked } from "./noteTableGuard.js";
import styles from "./NoteSurface.module.css";

/** Counting stops here, so a common letter in a long note does not hold up the keys. */
const MOST_COUNTED = 1000;

function searchPanel(view: EditorView): Panel {
  const dom = document.createElement("div");
  dom.className = styles.search!;
  dom.setAttribute("role", "search");
  dom.setAttribute("aria-label", "Find in note");

  const field = (label: string) => {
    const input = dom.appendChild(document.createElement("input"));
    input.type = "text";
    input.placeholder = label;
    input.setAttribute("aria-label", label);
    input.spellcheck = false;
    input.autocomplete = "off";
    input.addEventListener("input", commit);
    return input;
  };
  const button = (text: string, label: string, run: Command) => {
    const control = dom.appendChild(document.createElement("button"));
    control.type = "button";
    control.className = "btn btn-ghost btn-sm";
    control.textContent = text;
    control.title = label;
    control.setAttribute("aria-label", label);
    control.addEventListener("click", () => run(view));
    return control;
  };

  let query = getSearchQuery(view.state);
  function commit() {
    const next = new SearchQuery({
      search: find.value,
      replace: replacement.value,
      caseSensitive: matchCase.getAttribute("aria-pressed") === "true",
      literal: true,
    });
    if (next.eq(query)) return;
    query = next;
    view.dispatch({ effects: setSearchQuery.of(next) });
  }

  const find = field("Find");
  find.setAttribute("main-field", "true");
  const count = dom.appendChild(document.createElement("span"));
  count.className = styles.matchCount!;
  count.setAttribute("role", "status");
  button("↑", "Previous match (Shift+Enter)", findPrevious);
  button("↓", "Next match (Enter)", findNext);
  const matchCase = button("Aa", "Match case", () => {
    matchCase.setAttribute("aria-pressed", String(matchCase.getAttribute("aria-pressed") !== "true"));
    commit();
    return true;
  });
  const gap = dom.appendChild(document.createElement("span"));
  gap.className = styles.searchBreak!;
  const replacement = field("Replace with");
  replacement.dataset.replace = "";
  const replace = (all: boolean): Command => editor => {
    const reason = prepareGridEdit(editor, all);
    if (reason) {
      editor.dispatch({ effects: replacementBlocked.of(reason) });
      return true;
    }
    return (all ? replaceAll : replaceNext)(editor);
  };
  const replaceOne = replace(false);
  const replaceButtons = [button("Replace", "Replace this match", replaceOne), button("Replace all", "Replace all matches", replace(true))];
  const close = button("×", "Close find (Escape)", closeSearchPanel);
  close.className += ` ${styles.searchClose}`;

  const showCount = () => {
    if (!query.valid) {
      count.textContent = "";
      return;
    }
    const { from, to } = view.state.selection.main;
    let total = 0;
    let current = 0;
    const cursor = query.getCursor(view.state);
    for (let match = cursor.next(); !match.done && total < MOST_COUNTED; match = cursor.next()) {
      total++;
      if (match.value.from === from && match.value.to === to) current = total;
    }
    const all = total === MOST_COUNTED ? `${MOST_COUNTED}+` : String(total);
    count.textContent = total === 0 ? "No matches" : current ? `${current} of ${all}` : all;
  };
  const error = dom.appendChild(document.createElement("span"));
  error.setAttribute("role", "alert");
  const show = () => {
    error.hidden = true;
    if (find.value !== query.search) find.value = query.search;
    if (replacement.value !== query.replace) replacement.value = query.replace;
    matchCase.setAttribute("aria-pressed", String(query.caseSensitive));
    for (const control of replaceButtons) control.disabled = view.state.readOnly;
    showCount();
  };
  show();

  dom.addEventListener("keydown", event => {
    if (event.isComposing) return;
    if (runScopeHandlers(view, event, "search-panel")) event.preventDefault();
    else if (event.key === "Enter" && event.target === find) {
      event.preventDefault();
      (event.shiftKey ? findPrevious : findNext)(view);
    } else if (event.key === "Enter" && event.target === replacement) {
      event.preventDefault();
      replaceOne(view);
    }
  });

  return {
    dom,
    top: true,
    // A panel that was open when the note moved to another pane does not take the focus there.
    mount: () => {
      if (!view.hasFocus) return;
      find.focus();
      find.select();
    },
    update({ transactions, docChanged, selectionSet, startState, state }) {
      let changed = docChanged || selectionSet || startState.readOnly !== state.readOnly;
      for (const { effects } of transactions) {
        for (const effect of effects) {
          if (effect.is(replacementBlocked)) {
            error.textContent = effect.value;
            error.hidden = false;
          }
          if (!effect.is(setSearchQuery)) continue;
          query = effect.value;
          changed = true;
        }
      }
      if (changed) show();
    },
  };
}

const openReplace: Command = view => {
  openSearchPanel(view);
  const replacement = view.dom.querySelector<HTMLInputElement>("[data-replace]");
  replacement?.focus();
  replacement?.select();
  return true;
};

export const noteSearch = search({ top: true, literal: true, createPanel: searchPanel });

const scope = "editor search-panel";
export const searchKeys: readonly KeyBinding[] = [
  { key: "Mod-f", run: openSearchPanel, scope, preventDefault: true },
  { key: "Ctrl-h", mac: "Cmd-Alt-f", run: openReplace, scope, preventDefault: true },
  { key: "F3", run: findNext, shift: findPrevious, scope, preventDefault: true },
  { key: "Escape", run: closeSearchPanel, scope },
];

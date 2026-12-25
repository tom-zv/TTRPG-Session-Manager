import { useEffect, useRef, type FC, type KeyboardEvent, type RefObject } from "react";
import { useLocation, useNavigate, useNavigationType } from "react-router-dom";
import { folderOf, nameOf } from "shared/domain/notes/noteReferences.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { NOTE_LINK_STATE } from "../../services/workspaceState.js";
import styles from "./NoteMarkdown.module.css";

interface LinkChooserProps {
  candidates: string[];
  title?: string;
  /** The address of a candidate, with the link's `#…`. */
  addressOf?: (path: string) => string;
  /** Takes the choice instead of its address being followed. */
  onChoose?: (path: string) => void;
  /** Ctrl/Cmd or middle click: the choice opens in a new browser tab, as other note links do. */
  newTab: boolean;
  /** The link that was followed, which takes focus back on Cancel. */
  returnFocusRef: RefObject<HTMLElement | null>;
  onClose: () => void;
}

/** Asks which file a link means. Cancel leaves the address, history and scroll as they were. */
export const LinkChooser: FC<LinkChooserProps> = ({ candidates, title = "Which note?", addressOf, onChoose, newTab, returnFocusRef, onClose }) => {
  const navigate = useNavigate();
  const location = useLocation();
  const navigationType = useNavigationType();
  const askedAt = useRef(location.key);
  const firstRef = useRef<HTMLButtonElement>(null);

  // Leaving by the keyboard or a side button takes the question with it. The click that asked may
  // also activate its pane, which only replaces the address.
  useEffect(() => {
    if (location.key === askedAt.current) return;
    askedAt.current = location.key;
    if (navigationType !== "REPLACE") onClose();
  }, [location.key, navigationType, onClose]);

  const choose = (path: string) => {
    const address = addressOf?.(path);
    onClose();
    if (address === undefined) {
      onChoose?.(path);
      return;
    }
    if (newTab) {
      window.open(address, "_blank", "noopener");
      return;
    }
    const current = location.pathname + location.search + location.hash;
    // As a note link does: the note already shown is not listed twice in history, a passage is a new jump.
    void navigate(address, { state: NOTE_LINK_STATE, replace: !address.includes("#") && address === current });
  };

  const move = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const options = [...event.currentTarget.querySelectorAll("button")];
    const next = options.indexOf(document.activeElement as HTMLButtonElement) + (event.key === "ArrowDown" ? 1 : -1);
    options[Math.min(options.length - 1, Math.max(0, next))]?.focus();
  };

  return (
    <Dialog
      isOpen
      onClose={onClose}
      title={title}
      initialFocusRef={firstRef}
      returnFocusRef={returnFocusRef}
      keepScrollOnReturn
    >
      {/* The arrow keys move between the buttons inside, which take focus themselves. */}
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
      <ul className={styles.chooserList} onKeyDown={move}>
        {candidates.map((path, index) => {
          const name = nameOf(path).replace(/\.md$/, "");
          const folder = folderOf(path) || "Vault root";
          return (
            <li key={path}>
              <button
                ref={index === 0 ? firstRef : undefined}
                type="button"
                className={styles.chooserOption}
                aria-label={`${name}, ${folder}`}
                onClick={() => choose(path)}
              >
                <span>{name}</span>
                <span className={styles.chooserFolder}>{folder}</span>
              </button>
            </li>
          );
        })}
      </ul>
      <div className="dialog-buttons">
        <Button onClick={onClose}>Cancel</Button>
      </div>
    </Dialog>
  );
};

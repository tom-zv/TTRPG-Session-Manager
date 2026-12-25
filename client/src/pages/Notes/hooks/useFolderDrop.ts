import { useEffect, useRef, type DragEvent } from "react";
import { folderOf } from "shared/domain/notes/noteReferences.js";
import { VAULT_ENTRY_MIME } from "../services/noteDrag.js";

/** How long a drag rests on a closed folder before it opens. */
const OPEN_DELAY_MS = 700;

/** Whether an entry can go into `folder`; "" is the vault root. */
const canTake = (folder: string, entry: string) =>
  folder !== folderOf(entry) && folder !== entry && !folder.startsWith(`${entry}/`);

/**
 * Lets notes, images and folders be dropped on the folders of the tree, or beside them for the vault
 * root. The folder that would take the drop carries `data-drop-target`. One set of handlers serves
 * the whole tree; spread it on the element that holds the `data-folder-path` elements.
 */
export function useFolderDrop(onDrop: (entry: string, folder: string) => void) {
  // The path cannot be read from the drag before the drop, so it is kept from the start.
  const dragged = useRef<string | null>(null);
  const marked = useRef<HTMLElement | null>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const mark = (element: HTMLElement | null) => {
    if (marked.current === element) return;
    window.clearTimeout(timer.current);
    marked.current?.removeAttribute("data-drop-target");
    marked.current = element;
    element?.setAttribute("data-drop-target", "true");
    if (element instanceof HTMLDetailsElement && !element.open) {
      timer.current = window.setTimeout(() => { element.open = true; }, OPEN_DELAY_MS);
    }
  };
  const end = () => {
    mark(null);
    dragged.current = null;
  };
  const targetOf = (event: DragEvent<HTMLElement>): HTMLElement =>
    (event.target instanceof Element && event.target.closest<HTMLElement>("[data-folder-path]")) || event.currentTarget;

  return {
    onDragStart(event: DragEvent<HTMLElement>) {
      dragged.current = event.dataTransfer.getData(VAULT_ENTRY_MIME) || null;
    },
    onDragEnd: end,
    onDragOver(event: DragEvent<HTMLElement>) {
      if (dragged.current === null) return;
      const target = targetOf(event);
      if (!canTake(target.dataset.folderPath ?? "", dragged.current)) return mark(null);
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      mark(target);
    },
    onDragLeave(event: DragEvent<HTMLElement>) {
      if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) mark(null);
    },
    onDrop(event: DragEvent<HTMLElement>) {
      const entry = dragged.current;
      const folder = targetOf(event).dataset.folderPath ?? "";
      end();
      if (entry === null || !canTake(folder, entry)) return;
      event.preventDefault();
      onDrop(entry, folder);
    },
  };
}

/** Keyboard moves between tree items. Collapsed folders do not render children, so every
 *  `[role="treeitem"]` in the DOM is visible. */

const ITEM_SELECTOR = '[role="treeitem"]';

/** Focus the previous or next visible tree item. */
export const focusAdjacentTreeItem = (current: HTMLElement, direction: 1 | -1) => {
  const tree = current.closest('[role="tree"]');
  if (!tree) return;
  const items = Array.from(tree.querySelectorAll<HTMLElement>(ITEM_SELECTOR));
  items[items.indexOf(current) + direction]?.focus();
};

/** Focus the folder this item sits in. */
export const focusParentTreeItem = (current: HTMLElement) => {
  current.parentElement?.closest<HTMLElement>(ITEM_SELECTOR)?.focus();
};

/** Focus the first child item of an open folder. */
export const focusFirstChildTreeItem = (current: HTMLElement) => {
  current.querySelector<HTMLElement>(`[role="group"] > ${ITEM_SELECTOR}`)?.focus();
};

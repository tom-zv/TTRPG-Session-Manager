/** The open modal around an element, for a popup's portal: a modal covers anything rendered outside it. */
export const modalContainer = (element: HTMLElement | null): HTMLElement | undefined =>
  element?.closest<HTMLElement>('[role="dialog"][aria-modal="true"]') ?? undefined;

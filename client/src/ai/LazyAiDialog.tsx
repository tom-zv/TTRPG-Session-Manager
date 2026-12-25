import { lazy, Suspense } from "react";
import Dialog from "src/components/Dialog/Dialog.js";
import type { AiDialogProps } from "./AiDialog.js";

const Unavailable = ({ returnFocusRef, onClose }: AiDialogProps) => (
  <Dialog isOpen onClose={onClose} title="AI" returnFocusRef={returnFocusRef}>
    <p role="alert">This could not load. Reload the page and try again.</p>
  </Dialog>
);

const Loaded = lazy(async () => ({
  default: await import("./AiDialog.js").then(module => module.AiDialog, () => Unavailable),
}));

export const AiDialog = (props: AiDialogProps) => <Suspense fallback={null}><Loaded {...props} /></Suspense>;

export type ImagePasteState =
  | { kind: "uploading" }
  /** Uploaded, but not put in: the GM chooses where, or drops it. */
  | { kind: "pending"; link: string }
  | { kind: "error"; message: string }
  | null;

interface ImagePasteSnapshot {
  state: ImagePasteState;
  /** Why another picture was not taken. */
  notice: string | null;
}

/**
 * The picture pasted into one edit session, from its upload until its link is in the text. It belongs
 * to the session and not to a view, so an upload goes on while the editor moves to another pane.
 */
export interface ImagePaste {
  getSnapshot: () => ImagePasteSnapshot;
  /** For the view that shows this session. What is left without a view is forgotten. */
  subscribe: (listener: () => void) => () => void;
  /** Whether another picture can be taken; says why not otherwise. */
  isFree: () => boolean;
  /**
   * Sends a picture and offers the link `send` returns. `insert` may put it in at once and returns
   * whether it did; it is not asked once another view shows the session or the edit was closed.
   */
  upload: (send: () => Promise<string>, insert: (link: string) => boolean) => void;
  fail: (message: string) => void;
  /** Hands the waiting link out, once. */
  take: () => string | null;
  dismiss: () => void;
  /** The edit is over: an upload on its way changes nothing here any more. */
  close: () => void;
}

const IDLE: ImagePasteSnapshot = { state: null, notice: null };

export function createImagePaste(): ImagePaste {
  let snapshot = IDLE;
  let current: symbol | null = null;
  let views = 0;
  /** Grows with every view, so that an upload knows whether the one it was pasted in still stands. */
  let mounts = 0;
  const listeners = new Set<() => void>();

  const publish = (state: ImagePasteState, notice: string | null = null) => {
    snapshot = state || notice ? { state, notice } : IDLE;
    listeners.forEach(listener => listener());
  };

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      views += 1;
      mounts += 1;
      return () => {
        listeners.delete(listener);
        views -= 1;
        // A move to another pane mounts the next view right after this one is gone.
        queueMicrotask(() => { if (views === 0 && !current) publish(null); });
      };
    },
    isFree() {
      if (current) {
        publish(snapshot.state, "An image paste is already uploading. Wait for it to finish before pasting another image.");
        return false;
      }
      if (snapshot.state?.kind === "pending") {
        publish(snapshot.state, "An uploaded image is waiting to be inserted. Choose Insert at cursor or Dismiss before pasting another image.");
        return false;
      }
      return true;
    },
    upload(send, insert) {
      const upload = Symbol();
      const mount = mounts;
      /** The one place where a late answer reaches the session, if the upload is still the session's own. */
      const settle = (result: () => ImagePasteState) => {
        if (current !== upload) return;
        const state = views > 0 ? result() : null;
        current = null;
        publish(state);
      };
      current = upload;
      publish({ kind: "uploading" });
      void (async () => {
        try {
          const link = await send();
          settle(() => (mounts === mount && insert(link) ? null : { kind: "pending", link }));
        } catch (failure) {
          const reason = failure instanceof Error ? failure.message : "Failed to upload the image";
          settle(() => ({ kind: "error", message: "The image could not be pasted: " + reason }));
        }
      })();
    },
    fail: message => publish({ kind: "error", message }),
    take() {
      if (snapshot.state?.kind !== "pending") return null;
      const { link } = snapshot.state;
      publish(null);
      return link;
    },
    dismiss() {
      if (!current) publish(null);
    },
    close() {
      current = null;
      publish(null);
    },
  };
}

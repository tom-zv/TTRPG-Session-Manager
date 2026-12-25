/**
 * Follows what agents change in the notes while they answer. The memory of the vault tells every difference
 * the app did not write once; here it is given to an answer and stored at once, so that a server that is
 * killed has it. Nothing depends on what an agent tells: that only decides between two answers.
 */
import type { AiToolCall } from "shared/domain/ai/chat.js";
import { errorCode } from "src/api/notes/vaultStore.js";
import { isSameText, lookAtNotes, rememberedText, setMemoryListener, type NoteText } from "src/api/notes/vaultMemory.js";
import { HttpError } from "src/api/HttpErrors.js";
import { corePool } from "src/db.js";
import agentChangeModel from "./agentChangeModel.js";
import { describeChange } from "./changeStore.js";

const LOOK_EVERY_MS = 5000;

interface Change {
  vaultId: string;
  path: string;
  before: NoteText | null;
  after: NoteText | null;
  /** The agent named the note. Nothing changed in it yet. */
  isDraft: boolean;
  /** The GM decided about it: what comes after is another change. */
  isClosed: boolean;
  id: number | null;
  /** The write of its row under way. Never rejects. */
  saving: Promise<void>;
  isUnsaved: boolean;
}

interface Follower {
  answerId: string;
  /** The notes it named, or was found to change, with when. */
  named: Map<string, number>;
  changes: Change[];
}

/** The answers whose agents can write now, the oldest first. */
const active = new Set<Follower>();
/** Found while several answered and none had named the note. They go to the answer that ends first. */
let undecided: Change[] = [];
let time = 0;

const ownerNow = (change: Change): string | undefined =>
  ([...active].find(({ changes }) => changes.includes(change)) ?? [...active][0])?.answerId;

const isNothing = ({ isDraft, before, after }: Change) => !isDraft && isSameText(before, after);

/** Brings the row of a change up to date, after the write before it. */
function save(change: Change, answerId = ownerNow(change)): void {
  if (answerId === undefined || change.isClosed) return;
  change.saving = change.saving.then(async () => {
    try {
      if (isNothing(change)) {
        if (change.id !== null) await agentChangeModel.deleteChange(corePool, change.id);
        change.id = null;
      } else {
        const row = { answer_id: answerId, ...describeChange(change.before, change.after), ...(change.isDraft && { state: "draft" as const }) };
        if (change.id === null) change.id = await agentChangeModel.insertChange(corePool, { ...row, vault_id: change.vaultId, path: change.path });
        else await agentChangeModel.updateChange(corePool, { ...row, id: change.id });
      }
      change.isUnsaved = false;
    } catch (error) {
      change.isUnsaved = true;
      console.error("A change of an AI agent could not be stored:", errorCode(error) ?? "unknown error");
    }
  });
}

function addTo(changes: Change[], change: Pick<Change, "vaultId" | "path" | "before">): Change {
  const added: Change = { ...change, after: change.before, isDraft: true, isClosed: false, id: null, saving: Promise.resolve(), isUnsaved: false };
  changes.push(added);
  return added;
}

/** Gives the follower what was found of the note, or of all notes, while nobody had named it. */
function adopt(follower: Follower, path?: string): void {
  const mine = undecided.filter(change => path === undefined || change.path === path);
  if (mine.length === 0) return;
  undecided = undecided.filter(change => !mine.includes(change));
  follower.changes.push(...mine);
  for (const change of mine) {
    follower.named.set(change.path, time += 1);
    save(change);
  }
}

setMemoryListener({
  isListening: () => active.size > 0,
  differs: ({ vaultId, path, before, after }) => {
    if (active.size === 0) return false;
    const owner = active.size === 1
      ? [...active][0]
      : [...active].filter(({ named }) => named.has(path)).sort((a, b) => b.named.get(path)! - a.named.get(path)!)[0];
    if (owner) {
      adopt(owner, path);
      owner.named.set(path, time += 1);
    }
    const changes = owner?.changes ?? undecided;
    // What goes on from where the last change ended is one with it.
    const last = changes.filter(change => change.path === path && !change.isClosed).at(-1);
    const change = last && isSameText(last.after, before) ? last : addTo(changes, { vaultId, path, before });
    const isFirst = change.isDraft;
    change.isDraft = false;
    change.after = after;
    save(change);
    return isFirst;
  },
  wrote: (path, text) => {
    // The text to go back to is the GM's newest.
    for (const change of [...active].flatMap(({ changes }) => changes)) {
      if (change.path !== path || !change.isDraft) continue;
      change.before = change.after = text;
      save(change);
    }
  },
});

let timer: NodeJS.Timeout | undefined;
const failedLook = (error: unknown): void => {
  // Without a vault the end of the answer says it.
  if (!(error instanceof HttpError)) console.error("The notes could not be compared:", errorCode(error) ?? "unknown error");
};

function setTimer(): void {
  if (active.size === 0) {
    clearInterval(timer);
    timer = undefined;
  } else timer ??= setInterval(() => { lookAtNotes(true).catch(failedLook); }, LOOK_EVERY_MS).unref();
}

let isLookWanted = false;
/** Looks once more, however many ask meanwhile. */
function lookSoon(): void {
  if (isLookWanted) return;
  isLookWanted = true;
  setImmediate(() => {
    isLookWanted = false;
    lookAtNotes().catch(failedLook);
  });
}

export interface ChangeWatch {
  /** Settles once the text of every note is known. Before that the agent may not begin. Rejects when it cannot be. */
  ready: Promise<void>;
  /** The agent told this of a tool call. */
  heard: (call: AiToolCall) => void;
  /**
   * Once the agent is done: compares and stores everything. Answers false when some of it may be missing.
   * Unless it `isLast`, because the agent can still write, it is called again later. Never rejects.
   */
  settle: (isLast: boolean) => Promise<boolean>;
}

const WRITES = new Set<AiToolCall["kind"]>(["edit", "delete", "move"]);
const ONLY_READS = new Set<AiToolCall["kind"]>(["read", "search", "think", "fetch"]);

/** Follows one answer. What was changed before by others is given to them first. */
export function watchChanges(answerId: string): ChangeWatch {
  const follower: Follower = { answerId, named: new Map(), changes: [] };
  const leave = () => {
    active.delete(follower);
    setTimer();
  };

  const begin = async () => {
    const unread = await lookAtNotes();
    if (unread.length > 0) throw new HttpError(503, `${unread[0]} in the vault cannot be read, so what an agent changes there could not be undone`);
    active.add(follower);
    setTimer();
  };
  const ready = begin();
  ready.catch(() => {});

  return {
    ready,
    heard: call => {
      if (!active.has(follower)) return;
      if (WRITES.has(call.kind) || call.diffs?.length) {
        for (const { path } of [...call.places ?? [], ...call.diffs ?? []]) {
          if (follower.named.has(path)) continue;
          follower.named.set(path, time += 1);
          adopt(follower, path);
          const text = rememberedText(path);
          // Of a new note there is no old text to lose.
          if (text) save(addTo(follower.changes, { vaultId: text.vaultId, path, before: text }));
        }
      }
      if ((call.state === "done" || call.state === "failed") && !ONLY_READS.has(call.kind)) lookSoon();
    },
    settle: async isLast => {
      if (!await ready.then(() => true, () => false) || !active.has(follower)) return true;
      let isWhole = true;
      try {
        isWhole = (await lookAtNotes()).length === 0;
      } catch (error) {
        failedLook(error);
        isWhole = false;
      }
      adopt(follower);
      for (const change of follower.changes) {
        if (!change.isDraft) continue;
        // It was named and never changed.
        change.isDraft = false;
        save(change);
      }
      if (isLast) leave();
      await Promise.all(follower.changes.map(({ saving }) => saving));
      const unsaved = follower.changes.filter(({ isUnsaved }) => isUnsaved);
      for (const change of unsaved) save(change, answerId);
      await Promise.all(unsaved.map(({ saving }) => saving));
      follower.changes = follower.changes.filter(change => !isNothing(change));
      return isWhole && unsaved.every(({ isUnsaved }) => !isUnsaved);
    },
  };
}

/** Before the GM's decision about a change: an agent that is still quietening down adds nothing to it any more. */
export async function closeChange(id: number): Promise<void> {
  for (const change of [...active].flatMap(({ changes }) => changes)) {
    if (change.id !== id) continue;
    change.isClosed = true;
    await change.saving;
  }
}

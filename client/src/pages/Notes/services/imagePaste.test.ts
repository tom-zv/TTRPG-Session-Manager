import { expect, test, vi } from "vitest";
import { createImagePaste } from "./imagePaste.js";

function heldSend() {
  let finish: (link: string) => void = () => undefined;
  let fail: (error: Error) => void = () => undefined;
  const promise = new Promise<string>((resolve, reject) => { finish = resolve; fail = reject; });
  return { send: () => promise, finish: (link: string) => finish(link), fail: () => fail(new Error("Disk full")) };
}
/** Lets every answer that is due arrive. */
const settled = () => new Promise(resolve => { setTimeout(resolve); });
const IDLE = { state: null, notice: null };
const answers = ["finish", "fail"] as const;
const answer = (upload: ReturnType<typeof heldSend>, how: (typeof answers)[number]) =>
  how === "finish" ? upload.finish("![](map.png)") : upload.fail();

test.each(answers)("An upload whose view is gone (%s) leaves nothing for the session's next view.", async how => {
  const paste = createImagePaste();
  const insert = vi.fn(() => true);
  const upload = heldSend();
  const leave = paste.subscribe(() => undefined);
  paste.upload(upload.send, insert);
  leave();
  await settled();
  expect(paste.getSnapshot().state).toEqual({ kind: "uploading" });

  answer(upload, how);
  await settled();
  expect(insert).not.toHaveBeenCalled();
  expect(paste.getSnapshot()).toEqual(IDLE);
  paste.subscribe(() => undefined);
  expect(paste.isFree()).toBe(true);
});

test("A link that waits stays through a quick remount, is handed out once, and is forgotten with the last view.", async () => {
  const paste = createImagePaste();
  const waiting = async () => {
    paste.upload(() => Promise.resolve("![](map.png)"), () => false);
    await settled();
    expect(paste.getSnapshot().state).toEqual({ kind: "pending", link: "![](map.png)" });
  };
  const leaveFirst = paste.subscribe(() => undefined);
  await waiting();
  leaveFirst();
  const leaveSecond = paste.subscribe(() => undefined);
  await settled();
  expect(paste.take()).toBe("![](map.png)");
  expect(paste.take()).toBeNull();

  await waiting();
  leaveSecond();
  await settled();
  expect(paste.getSnapshot()).toEqual(IDLE);
});

test.each(answers)("After close, an earlier upload (%s) neither ends nor answers for the one that follows it.", async how => {
  const paste = createImagePaste();
  paste.subscribe(() => undefined);
  const [first, second] = [heldSend(), heldSend()];
  const insertFirst = vi.fn(() => true);
  const inserted: string[] = [];
  paste.upload(first.send, insertFirst);
  paste.close();
  expect(paste.getSnapshot()).toEqual(IDLE);
  paste.upload(second.send, link => { inserted.push(link); return true; });

  answer(first, how);
  await settled();
  expect(insertFirst).not.toHaveBeenCalled();
  expect(paste.getSnapshot().state).toEqual({ kind: "uploading" });
  expect(paste.isFree()).toBe(false);

  second.finish("![](second.png)");
  await settled();
  expect(inserted).toEqual(["![](second.png)"]);
  expect(paste.getSnapshot()).toEqual(IDLE);
});

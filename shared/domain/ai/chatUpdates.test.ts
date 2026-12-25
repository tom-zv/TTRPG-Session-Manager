/*
 * The plan cases are ported from test/message-state.test.ts of the owner's fork of obsidian-agent-client
 * (Copyright 2025-2026 RAIT-09, Apache-2.0, see licenses/obsidian-agent-client/), changed for this app's chat model.
 */
import { describe, expect, test } from "vitest";
import type { AiAnswer, AiApproval, AiChat, AiChatUpdate, AiPlanEntry } from "./chat.js";
import { applyAiUpdate, findLatestPlan, summarizePlan } from "./chatUpdates.js";

const EMPTY: AiChat = {
  id: "c", title: null, providerId: "p", updatedAt: "2026-01-01T00:00:00.000Z", state: "idle", messages: [], approvals: [], model: null, choice: null, usage: null,
};
const prompt = (id: string): AiChatUpdate =>
  ({ type: "prompt", message: { id, role: "user", text: id }, answerId: `answer ${id}`, title: "T", at: "2026-01-02T00:00:00.000Z" });
const play = (updates: AiChatUpdate[], chat = EMPTY) => updates.reduce(applyAiUpdate, chat);
const lastAnswer = (chat: AiChat) => chat.messages.at(-1) as AiAnswer;
const approval = (id: string): AiApproval => ({ id, title: id, kind: "run", choices: [] });

test("words, thoughts and tool calls stay in the order they came, and a later word on a call changes only what it names", () => {
  const chat = play([
    prompt("a"), { type: "working" },
    { type: "thinking", text: "Hm" }, { type: "text", text: "Fo" }, { type: "text", text: "g." },
    { type: "tool", call: { id: "1", kind: "edit", title: "Edit Fog.md", state: "running", places: [{ path: "Fog.md" }] } },
    { type: "text", text: "Done." },
    { type: "tool", call: { id: "1", state: "done", title: undefined } },
  ]);
  expect(chat.state).toBe("working");
  expect(lastAnswer(chat).parts).toEqual([
    { type: "thinking", text: "Hm" }, { type: "text", text: "Fog." },
    { type: "tool", call: { id: "1", kind: "edit", title: "Edit Fog.md", state: "done", places: [{ path: "Fog.md" }] } },
    { type: "text", text: "Done." },
  ]);
});

test("a snapshot in the middle and the updates after it give the same chat as all updates", () => {
  const updates: AiChatUpdate[] = [
    prompt("a"), { type: "working" }, { type: "text", text: "One " }, { type: "asks", approval: approval("q") },
    { type: "answered", approvalId: "q" }, { type: "text", text: "two" }, { type: "usage", usage: { used: 1, size: 2 } },
    { type: "end", outcome: "done" }, prompt("b"), { type: "switch", mark: { id: "s", role: "switch", label: "New", carried: true } },
    { type: "end", outcome: "failed", notice: { title: "No", message: "", tone: "error" } },
  ];
  const whole = play(updates);
  updates.forEach((_, at) => {
    const snapshot = JSON.parse(JSON.stringify(play(updates.slice(0, at)))) as AiChat;
    expect(play(updates.slice(at), snapshot)).toEqual(whole);
  });
  expect(whole.messages.map(({ role }) => role)).toEqual(["user", "answer", "switch", "user", "answer"]);
  expect(whole.state).toBe("failed");
});

test("the chat asks until every question is answered", () => {
  const asking = play([prompt("a"), { type: "asks", approval: approval("1") }, { type: "asks", approval: approval("2") }, { type: "answered", approvalId: "1" }]);
  expect(asking).toMatchObject({ state: "asking", approvals: [{ id: "2" }] });
  expect(play([{ type: "answered", approvalId: "2" }], asking)).toMatchObject({ state: "working", approvals: [] });
});

test("stopping ends open calls and questions, and nothing that arrives later opens the answer again", () => {
  const stopped = play([
    prompt("a"), { type: "tool", call: { id: "1", state: "running" } }, { type: "asks", approval: approval("q") }, { type: "end", outcome: "stopped" },
  ]);
  expect(stopped).toMatchObject({ state: "idle", approvals: [] });
  expect(lastAnswer(stopped)).toMatchObject({ state: "stopped", parts: [{ call: { state: "failed" } }] });
  expect(play([{ type: "text", text: "late" }, { type: "asks", approval: approval("r") }, { type: "end", outcome: "done" }], stopped)).toBe(stopped);
});

test("a prompt that is there already is not added again", () => {
  const chat = play([prompt("a"), { type: "end", outcome: "done" }]);
  expect(applyAiUpdate(chat, prompt("a"))).toBe(chat);
});

describe("the plan", () => {
  const entry = (state: AiPlanEntry["state"], text: string = state): AiPlanEntry => ({ text, state });
  const told = (entries: AiPlanEntry[]): AiAnswer => ({ id: "x", role: "answer", parts: [], state: "done", plan: entries });
  const silent: AiAnswer = { id: "y", role: "answer", parts: [{ type: "text", text: "..." }], state: "done" };

  test("is the one of the newest message that has one", () => {
    expect(findLatestPlan([silent])).toBeNull();
    const newer = [entry("waiting", "new")];
    expect(findLatestPlan([told([entry("done", "old")]), silent, told(newer), silent])).toBe(newer);
  });

  test("names the first entry under way, else the next one, else none", () => {
    expect(summarizePlan([entry("done"), entry("running", "now"), entry("running"), entry("waiting")]))
      .toEqual({ done: 1, total: 4, current: entry("running", "now") });
    expect(summarizePlan([entry("done"), entry("waiting", "next"), entry("waiting")]).current?.text).toBe("next");
    expect(summarizePlan([entry("done"), entry("done")])).toEqual({ done: 2, total: 2, current: null });
  });
});

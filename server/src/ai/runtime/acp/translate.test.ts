import os from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { findModeOption, toAgentUpdate, toApproval, toModelInfo } from "./translate.js";

const VAULT = "/vault";
const say = (text: string) => ({ type: "content" as const, content: { type: "text" as const, text } });

afterEach(() => { vi.restoreAllMocks(); });

describe("toAgentUpdate", () => {
  it.each([
    ["/mnt/d/vault", "File ../../mnt/d/vault/Towns/Saltmere.md"],
    ["/home/gm/Notes/vault", "File Notes/vault/Towns/Saltmere.md"],
    ["/home/gm/Notes/vault", "File /home/gm/Notes/vault/Towns/Saltmere.md"],
  ])("leaves the folder %s out of the title %s", (folder, title) => {
    vi.spyOn(os, "homedir").mockReturnValue("/home/gm");
    expect(toAgentUpdate({ sessionUpdate: "tool_call", toolCallId: "1", title }, folder)).toMatchObject({ call: { title: "File Towns/Saltmere.md" } });
  });

  it.each([
    ["/home/gm/Notes/vault", "Notes/vault/a.md", "a.md"],
    ["/home/gm/Notes/vault", "Read 'Notes/vault/a.md' and \"/home/gm/Notes/vault/b.md\"", "Read 'a.md' and \"b.md\""],
    ["/home/gm/Notes/vault", "Read /home/other/Notes/vault/a.md", "Read /home/other/Notes/vault/a.md"],
    ["/vault", "Read /other/vault/a.md", "Read /other/vault/a.md"],
    ["/mnt/d/vault", "Read ../../../mnt/d/vault/a.md", "Read ../../../mnt/d/vault/a.md"],
    ["/mnt/d/my.vault", "Read /mnt/d/my.vault/a.md, not /mnt/d/my-vault/a.md", "Read a.md, not /mnt/d/my-vault/a.md"],
  ])("takes the folder %s only from where a path begins: %s", (folder, title, shown) => {
    vi.spyOn(os, "homedir").mockReturnValue("/home/gm");
    expect(toAgentUpdate({ sessionUpdate: "tool_call", toolCallId: "1", title }, folder)).toMatchObject({ call: { title: shown } });
  });

  it("tells paths relative to the agent's folder, and leaves those outside it whole", () => {
    expect(toAgentUpdate({
      sessionUpdate: "tool_call", toolCallId: "1", title: "Read /vault/Towns/Saltmere.md", kind: "read", status: "in_progress",
      locations: [{ path: "/vault/Towns/Saltmere.md", line: 4 }, { path: "/etc/hosts" }],
    }, VAULT)).toEqual({ type: "tool", call: {
      id: "1", kind: "read", title: "Read Towns/Saltmere.md", state: "running", places: [{ path: "Towns/Saltmere.md", line: 4 }, { path: "/etc/hosts" }],
    } });
  });

  it("says nothing about what a later update leaves out", () => {
    const update = toAgentUpdate({ sessionUpdate: "tool_call_update", toolCallId: "1", status: "completed", content: [say("```console\nok\n```")] }, VAULT);
    expect(JSON.parse(JSON.stringify(update))).toEqual({ type: "tool", call: { id: "1", state: "done", output: "ok" } });
  });

  it("keeps a diff, and only the path of one that is too long to draw", () => {
    const update = toAgentUpdate({
      sessionUpdate: "tool_call_update", toolCallId: "1",
      content: [{ type: "diff", path: "/vault/a.md", newText: "new" }, { type: "diff", path: "/vault/b.md", oldText: "x".repeat(200_000), newText: "y" }],
    }, VAULT);
    expect(update).toMatchObject({ call: { diffs: [{ path: "a.md", before: null, after: "new" }], places: [{ path: "b.md" }] } });
  });

  it("cuts endless output", () => {
    const update = toAgentUpdate({ sessionUpdate: "tool_call_update", toolCallId: "1", rawOutput: "x".repeat(50_000) }, VAULT);
    expect(update?.type === "tool" && update.call.output?.length).toBeLessThan(21_000);
  });

  it("passes over what the chat has no place for", () => {
    expect(toAgentUpdate({ sessionUpdate: "available_commands_update", availableCommands: [] }, VAULT)).toBeNull();
    expect(toAgentUpdate({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "mine" } }, VAULT)).toBeNull();
  });
});

it("turns a question into its choices and a call that waits", () => {
  const { approval, call } = toApproval("q", {
    sessionId: "s", toolCall: { toolCallId: "1", title: "ls", kind: "execute", rawInput: { command: "ls /vault" } },
    options: [{ optionId: "a", name: "Always", kind: "allow_always" }, { optionId: "n", name: "No", kind: "reject_once" }],
  }, VAULT);
  expect(approval).toMatchObject({ id: "q", title: "ls", kind: "run", command: "ls /vault",
    choices: [{ id: "a", label: "Always", kind: "always" }, { id: "n", label: "No", kind: "no" }] });
  expect(call).toMatchObject({ type: "tool", call: { id: "1", state: "waiting" } });
});

describe("options", () => {
  const options = [
    { id: "m", name: "Mode", category: "mode", type: "select" as const, currentValue: "default", options: [{ value: "auto", name: "Auto" }] },
    { id: "model", name: "Model", type: "select" as const, currentValue: "o", options: [{ group: "g", name: "G", options: [{ value: "o", name: "Opus" }] }] },
  ];

  it("names the model, also from a group", () => { expect(toModelInfo(options)).toEqual({ name: "Opus", effort: undefined }); });

  it("finds the mode only when it is on offer", () => {
    expect(findModeOption(options, "auto")).toBe("m");
    expect(findModeOption(options, "wild")).toBeNull();
  });
});

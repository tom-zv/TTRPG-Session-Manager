import { afterEach, expect, test, vi } from "vitest";
import { describeProviders, getRuntime, newChatProvider } from "./providers.js";
import { noVaultToolsEnv, testDatabaseEnv } from "../../tests/support/env.js";

afterEach(() => { vi.unstubAllEnvs(); });

test("in the test environment no agent has a program, so none of the developer's can be started", async () => {
  for (const environment of [noVaultToolsEnv, testDatabaseEnv]) {
    for (const [name, value] of Object.entries(environment)) vi.stubEnv(name, value);
    const states = describeProviders();
    expect(states.map(({ id }) => id)).toEqual(["claude", "antigravity", "codex"]);
    for (const { id, problem } of states) {
      expect(problem?.message).toBe("The server's settings name no program for it.");
      await expect(getRuntime(id).open({ folder: "/", instructions: [] })).rejects.toMatchObject({ failure: "missing" });
    }
  }
  // This process has it too.
  expect([process.env.AI_ANTIGRAVITY_COMMAND, process.env.AI_CODEX_COMMAND]).toEqual(["", ""]);
});

test("a new chat starts with the agent used last, while that one can be used", () => {
  vi.stubEnv("AI_CLAUDE_COMMAND", process.execPath);
  vi.stubEnv("AI_ANTIGRAVITY_COMMAND", process.execPath);
  expect(newChatProvider("antigravity").id).toBe("antigravity");
  expect(newChatProvider("gone").id).toBe("claude");
  expect(newChatProvider(null).id).toBe("claude");
  vi.stubEnv("AI_ANTIGRAVITY_COMMAND", "");
  expect(newChatProvider("antigravity").id).toBe("claude");
  vi.stubEnv("AI_CLAUDE_COMMAND", "/nowhere/agent");
  vi.stubEnv("AI_ANTIGRAVITY_COMMAND", process.execPath);
  expect(newChatProvider(null).id).toBe("antigravity");
});

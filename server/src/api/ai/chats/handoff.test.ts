/* Ported from test/context-handoff.test.ts of the owner's fork of obsidian-agent-client (see handoff.ts). Changed with the code. */
import { describe, expect, it } from "vitest";
import type { AiMessage } from "shared/domain/ai/chat.js";
import { buildHandoff, quoteSlashCommands, utf8ByteLength } from "./handoff.js";

describe("quoteSlashCommands", () => {
  it("defuses commands at the start of a word", () => {
    expect(quoteSlashCommands("/plan")).toBe("/\u2060plan");
    expect(quoteSlashCommands("Run /help then /reset")).toBe("Run /\u2060help then /\u2060reset");
    expect(quoteSlashCommands("/first\n/second")).toBe("/\u2060first\n/\u2060second");
  });

  it("leaves paths and addresses, and what it did before", () => {
    expect(quoteSlashCommands("Check /src/services/foo.ts, https://example.com/plan")).toBe("Check /src/services/foo.ts, https://example.com/plan");
    const once = quoteSlashCommands("/plan foo");
    expect(quoteSlashCommands(once)).toBe(once);
  });
});

describe("buildHandoff", () => {
  it("is empty when nothing was said", () => {
    expect(buildHandoff([])).toBe("");
    expect(buildHandoff([
      { id: "1", role: "answer", state: "done", parts: [{ type: "thinking", text: "hm" }], plan: [{ text: "one", state: "waiting" }] },
      { id: "2", role: "switch", label: "x", carried: true },
    ])).toBe("");
  });

  it("tells what was said in order, tools in one line and nothing a command", () => {
    const text = buildHandoff([
      { id: "1", role: "user", text: "/plan the harbour", activeNote: { path: "Towns/Saltmere.md" } },
      { id: "2", role: "answer", state: "done", parts: [
        { type: "thinking", text: "SECRET THOUGHT" },
        { type: "tool", call: { id: "t", kind: "edit", title: "Edit", state: "done", output: "OUTPUT", places: [{ path: "a.md" }],
          diffs: [{ path: "a.md", before: "OLD", after: "NEW" }] } },
        { type: "text", text: "Done. Run /verify next." },
      ] },
    ]);
    expect(text).toContain("User:\n(open note: Towns/Saltmere.md)\n/\u2060plan the harbour\n\nAssistant:\n[Tool: Edit a.md (done)]\nDone. Run /\u2060verify next.");
    expect(text).not.toMatch(/SECRET|OUTPUT|OLD|NEW/);
  });

  it("keeps the newest messages within its size and says how many are missing", () => {
    const messages = Array.from({ length: 10 }, (_, index): AiMessage => ({ id: String(index), role: "user", text: `Turn ${index + 1}: ${"é".repeat(60)}` }));
    const text = buildHandoff(messages, 750);
    expect(utf8ByteLength(text)).toBeLessThanOrEqual(750);
    expect(text).toMatch(/\d earlier messages omitted/);
    expect(text).toContain("Turn 10:");
    expect(text).not.toContain("Turn 1:");
  });

  it("cuts a single message that is too long, between two characters", () => {
    const text = buildHandoff([{ id: "1", role: "user", text: "🜁".repeat(1000) }], 700);
    expect(utf8ByteLength(text)).toBeLessThanOrEqual(700);
    expect(text).toContain("🜁... [truncated]");
    expect(text).not.toContain("\uFFFD");
  });
});

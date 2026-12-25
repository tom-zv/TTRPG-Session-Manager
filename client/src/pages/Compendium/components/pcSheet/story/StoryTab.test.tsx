import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, test } from "vitest";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import type { PcCommandOutcome } from "../adapter.js";
import { PlayTab } from "../play/PlayTab.js";
import { nerisVoss, readOnlyContext, reprojectSheet } from "../testSupport/fixtures.js";
import { deferred, renderSheet, saveLocally } from "../testSupport/renderSheet.js";
import { PcSheetStatusContext } from "../useCommand.js";
import { StoryTab } from "./StoryTab.js";

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
});

const section = (name: string) => screen.getByRole("region", { name });

describe("StoryTab", () => {
  test("groups the fields into Identity, Roleplay traits and Narrative, without Edit buttons", () => {
    renderSheet(<StoryTab />, { sheet: nerisVoss });
    const groups = (name: string) => within(section(name)).getAllByRole("heading", { level: 4 }).map(heading => heading.textContent);
    expect(groups("Identity")).toEqual(["Size", "Alignment", "Appearance"]);
    expect(groups("Roleplay traits")).toEqual(["Personality", "Ideals", "Bonds", "Flaws"]);
    expect(groups("Narrative")).toEqual(["Backstory", "Allies & organizations", "Notes"]);
    expect(screen.queryByText(/^Edit$/)).not.toBeInTheDocument();
  });

  test("clicking the prose opens it in place; saving sends a build save that changes only that field", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSheet(<StoryTab />, { sheet: nerisVoss });
    await user.click(within(section("Backstory")).getByText("Apprenticed to the archive at Lirendel."));
    const text = within(section("Backstory")).getByLabelText("Backstory");
    expect(text).toHaveFocus();
    await user.clear(text);
    await user.type(text, "Read the forbidden book.");
    await user.click(within(section("Backstory")).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(within(section("Backstory")).getByText("Read the forbidden book.")).toBeInTheDocument());
    expect(recorder.saves).toEqual([{
      expectedRevision: 3,
      build: { ...nerisVoss.build, story: { ...nerisVoss.build.story, backstory: "Read the forbidden book." } },
    }]);
    expect(within(section("Backstory")).getByRole("button", { name: "Edit Backstory" })).toHaveFocus();
  });

  test("an empty field offers a quiet + Add line that opens the same editor", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSheet(<StoryTab />, { sheet: nerisVoss });
    const add = within(section("Ideals")).getByRole("button", { name: "Edit Ideals" });
    expect(add).toHaveTextContent("+ Add ideals");
    add.focus();
    await user.keyboard("{Enter}");
    const text = within(section("Ideals")).getByLabelText("Ideals");
    expect(text).toHaveFocus();
    await user.type(text, "Knowledge.");
    await user.click(within(section("Ideals")).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.story).toEqual({ ...nerisVoss.build.story, ideals: "Knowledge." });
  });

  test("alignment reads title-cased and edits as one line", async () => {
    const user = userEvent.setup();
    const sheet = reprojectSheet(nerisVoss, { build: { ...nerisVoss.build, story: { ...nerisVoss.build.story, alignment: "chaotic good" } } });
    renderSheet(<StoryTab />, { sheet });
    await user.click(within(section("Alignment")).getByText("Chaotic Good"));
    expect(within(section("Alignment")).getByRole("textbox", { name: "Alignment" })).toHaveValue("chaotic good");
  });

  test("a rejected save shows the issue at the field and keeps the typed text", async () => {
    const user = userEvent.setup();
    renderSheet(<StoryTab />, {
      sheet: nerisVoss,
      saveBuild: () => ({ kind: "invalid", issues: [{ path: "build.story.backstory", message: "Backstory is too long." }] }),
    });
    await user.click(within(section("Backstory")).getByRole("button", { name: "Edit Backstory" }));
    const text = within(section("Backstory")).getByLabelText("Backstory");
    await user.clear(text);
    await user.type(text, "A very long tale");
    await user.click(within(section("Backstory")).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(text).toHaveAccessibleDescription("Backstory is too long."));
    expect(text).toHaveAttribute("aria-invalid", "true");
    expect(text).toHaveValue("A very long tale");
  });

  test.each([["Cancel", 0, undefined], ["Escape", 0, "Personality"], ["Escape on Save", 1, "Save"], ["Escape on Cancel", 2, "Cancel"]])("%s discards the draft, restores the stored text and returns focus", async (how, tabs, escapeFrom) => {
    const user = userEvent.setup();
    const { recorder } = renderSheet(<StoryTab />, { sheet: nerisVoss });
    await user.click(within(section("Personality")).getByText("Asks one more question than is polite."));
    await user.type(within(section("Personality")).getByLabelText("Personality"), " Never sleeps.");
    let focusedOnEscape: string | undefined;
    if (how === "Cancel") await user.click(within(section("Personality")).getByRole("button", { name: "Cancel" }));
    else {
      // Tab from the text to Save (1) or Cancel (2) first; Escape works from either.
      for (let step = 0; step < tabs; step += 1) await user.tab();
      const active = document.activeElement;
      focusedOnEscape = active instanceof HTMLTextAreaElement ? active.labels?.[0]?.textContent ?? "" : active?.textContent ?? "";
      await user.keyboard("{Escape}");
    }
    expect(within(section("Personality")).queryByLabelText("Personality")).not.toBeInTheDocument();
    expect(within(section("Personality")).getByText("Asks one more question than is polite.")).toBeInTheDocument();
    expect(within(section("Personality")).getByRole("button", { name: "Edit Personality" })).toHaveFocus();
    expect(focusedOnEscape).toBe(escapeFrom);
    expect(recorder.saves).toEqual([]);
  });

  test("read-only viewers get no edit targets and empty fields are hidden", () => {
    renderSheet(<StoryTab />, { sheet: reprojectSheet(nerisVoss, { context: readOnlyContext() }) });
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByText(/\+ Add/)).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Ideals" })).not.toBeInTheDocument();
    expect(within(section("Backstory")).getByText("Apprenticed to the archive at Lirendel.")).toBeInTheDocument();
  });
});

function changedStory(story: Partial<typeof nerisVoss.build.story>, revision = 4) {
  return reprojectSheet(nerisVoss, {
    build: { ...nerisVoss.build, story: { ...nerisVoss.build.story, ...story } },
    revisions: { ...nerisVoss.revisions, build: revision },
  });
}

function storyEditor(sheet = nerisVoss, tab = <StoryTab />) {
  const user = userEvent.setup();
  const pending = deferred<PcCommandOutcome>();
  const announcements: string[] = [];
  const status = { announce: (message: string) => announcements.push(message), unavailable: () => {} };
  let next = sheet;
  let refresh!: () => Promise<void>;
  let first = true;
  const { recorder } = renderSheet(adapter => {
    refresh = adapter.refresh;
    return <PcSheetStatusContext.Provider value={status}>{tab}</PcSheetStatusContext.Provider>;
  }, {
    sheet,
    saveBuild: (change, current) => {
      if (!first) return saveLocally(current, change);
      first = false;
      return pending.promise;
    },
    refresh: () => next,
  });
  return {
    user,
    announcements,
    saves: recorder.saves,
    resolve: pending.resolve,
    answer: (outcome: PcCommandOutcome, reread = next) => act(async () => {
      next = reread;
      pending.resolve(outcome);
    }),
    refresh: (updated: typeof sheet, beforeRender?: () => void) => act(async () => {
      next = updated;
      await refresh();
      beforeRender?.();
    }),
  };
}

const submit = "{Control>}{Enter}{/Control}";
const lostReply = { kind: "failed", message: "Connection lost.", retryable: true } as const;

async function reopenIdeals() {
  const editor = storyEditor();
  const { user } = editor;
  await user.click(screen.getByRole("button", { name: "Edit Ideals" }));
  await user.keyboard(`First${submit}{Escape}`);
  expect(screen.getByRole("button", { name: "Edit Ideals" })).toHaveFocus();
  await user.keyboard("{Enter}Second{ArrowLeft}");
  const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Ideals" });
  return { ...editor, input };
}

describe("Story edit sessions", () => {
  test.each(["A", ""])("typing back to %j during a save keeps that edit for the next Save", async base => {
    const sheet = changedStory({ ideals: base }, 3);
    const { user, saves, resolve } = storyEditor(sheet);
    await user.click(screen.getByRole("button", { name: "Edit Ideals" }));
    const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Ideals" });
    await user.keyboard(`B${submit}{Backspace}{Home}`);
    expect(saves[0].build.story.ideals).toBe(`${base}B`);
    // An outer act batch hides the render between the gate unlocking and the save resuming.
    resolve(saveLocally(sheet, saves[0]));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Save", busy: true })).toBeNull());
    expect(input).toHaveFocus();
    expect(input).toHaveValue(base);
    expect(input.selectionStart).toBe(0);
    await user.keyboard(submit);
    expect(saves[1]).toMatchObject({ expectedRevision: 4, build: { story: { ideals: base } } });
  });

  test("a 409 preserves a return to the original text and asks once about the new value", async () => {
    const { user, saves, resolve } = storyEditor();
    await user.click(screen.getByRole("button", { name: "Edit Ideals" }));
    await user.keyboard(`B${submit}{Backspace}`);
    resolve({ kind: "conflict", sheet: changedStory({ ideals: "Other" }), reason: "Revision changed." });
    await screen.findByText(/Ideals changed to “Other”/);
    expect(screen.getByRole("textbox", { name: "Ideals" })).toHaveValue("");
    await user.keyboard(submit);
    expect(saves[1]).toMatchObject({ expectedRevision: 4, build: { story: { ideals: "" } } });
  });

  test("a refresh ahead of a lost reply leaves a return to the original text intact through Retry", async () => {
    const { user, saves, resolve, refresh } = storyEditor();
    await user.click(screen.getByRole("button", { name: "Edit Ideals" }));
    await user.keyboard(`B${submit}{Backspace}`);
    await refresh(changedStory({ ideals: "B" }));
    resolve(lostReply);
    await user.click(await screen.findByRole("button", { name: "Retry" }));
    expect(screen.getByRole("textbox", { name: "Ideals" })).toHaveValue("");
    expect(saves).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(saves[1]).toMatchObject({ expectedRevision: 4, build: { story: { ideals: "" } } });
  });

  test("an untouched reopening follows a refresh while the cancelled opening waits", async () => {
    const { user, refresh, answer } = storyEditor();
    await user.click(screen.getByRole("button", { name: "Edit Ideals" }));
    await user.keyboard(`B${submit}{Escape}{Enter}`);
    const updated = changedStory({ ideals: "Other" });
    await refresh(updated);
    expect(screen.getByRole("textbox", { name: "Ideals" })).toHaveValue("Other");
    await answer({ kind: "conflict", sheet: updated, reason: "Revision changed." });
  });

  test("identical text with different line endings saves without changing another field's line endings", async () => {
    const { user, saves, refresh, answer } = storyEditor();
    await user.click(screen.getByRole("button", { name: "Edit Ideals" }));
    await user.keyboard("A{Enter}B");
    const updated = changedStory({ ideals: "A\r\nB", notes: "One\r\nTwo" });
    await refresh(updated);
    await user.keyboard(submit);
    expect(saves[0]).toMatchObject({ build: { story: { ideals: "A\nB", notes: "One\r\nTwo" } } });
    await answer(saveLocally(updated, saves[0]));
  });

  test("a save leaves later words, focus and caret in place for a second save", async () => {
    const { user, saves, answer } = storyEditor();
    await user.click(screen.getByRole("button", { name: "Edit Ideals" }));
    const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Ideals" });
    await user.keyboard(`Truth${submit} and justice{ArrowLeft}`);
    expect(saves[0].build.story.ideals).toBe("Truth");
    await answer(saveLocally(nerisVoss, saves[0]));
    expect(input).toHaveFocus();
    expect(input).toHaveValue("Truth and justice");
    expect(input.selectionStart).toBe("Truth and justic".length);
    await user.keyboard(submit);
    expect(saves[1]).toMatchObject({ expectedRevision: 4, build: { story: { ideals: "Truth and justice" } } });
    expect(screen.getByRole("button", { name: "Edit Ideals" })).toHaveFocus();
  });

  test("Save shows the changed backstory before overwriting it and checks again on confirmation", async () => {
    const { user, saves, refresh, answer, announcements } = storyEditor();
    await user.click(screen.getByRole("button", { name: "Edit Backstory" }));
    const input = screen.getByRole("textbox", { name: "Backstory" });
    await user.clear(input);
    await user.keyboard("Mine");
    await refresh(changedStory({ backstory: "Another\nstory" }));
    await user.keyboard(submit);
    expect(saves).toEqual([]);
    const notice = screen.getByText(/Backstory changed to/);
    expect(notice.textContent).toBe("Backstory changed to “Another\nstory”. Save again to use your changes.");
    expect(announcements).toEqual([notice.textContent]);
    expect(notice.tabIndex).toBe(0);
    expect(input).toHaveValue("Mine");
    const latest = changedStory({ backstory: "", bonds: "Family" }, 5);
    await refresh(latest);
    expect(notice).not.toBeInTheDocument();
    await user.keyboard(submit);
    expect(saves).toEqual([]);
    expect(screen.getByText(/Backstory changed to “none”/)).toBeInTheDocument();
    await user.keyboard(submit);
    expect(saves).toEqual([{
      expectedRevision: 5,
      build: { ...latest.build, story: { ...latest.build.story, backstory: "Mine" } },
    }]);
    await answer(saveLocally(latest, saves[0]));
    expect(screen.getByRole("button", { name: "Edit Backstory" })).toHaveTextContent("Mine");
  });

  test("the reopened editor keeps focus and checks the cancelled save's late success", async () => {
    const { user, input, saves, answer } = await reopenIdeals();
    await answer(saveLocally(nerisVoss, saves[0]));
    expect(input).toHaveFocus();
    expect(input.selectionStart).toBe(5);
    expect(input).toHaveValue("Second");
    await user.keyboard(submit);
    expect(saves).toHaveLength(1);
    expect(screen.getByText(/Ideals changed to “First”/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Edit Ideals" })).toHaveTextContent("First");
    await user.keyboard("{Enter}");
    expect(screen.queryByText(/Save again/)).not.toBeInTheDocument();
  });

  test("Save checks the canonical field and keeps other changes even ahead of the next render", async () => {
    const { user, saves, refresh, answer } = storyEditor();
    await user.click(screen.getByRole("button", { name: "Edit Ideals" }));
    await user.keyboard("Mine");
    const save = screen.getByRole("button", { name: "Save" });
    await refresh(changedStory({ ideals: "Theirs" }), () => save.click());
    expect(saves).toEqual([]);
    expect(screen.getByText(/Ideals changed to “Theirs”/)).toBeInTheDocument();
    const newer = changedStory({ ideals: "Theirs", bonds: "Family" }, 5);
    await refresh(newer, () => save.click());
    expect(saves[0]).toMatchObject({ expectedRevision: 5, build: { story: { ideals: "Mine", bonds: "Family" } } });
    await answer(saveLocally(newer, saves[0]));
  });

  test.each(["conflict", "invalid"] as const)("a late %s belongs to the closed editor", async kind => {
    const { input, answer, announcements } = await reopenIdeals();
    await answer(kind === "conflict"
      ? { kind, sheet: changedStory({ ideals: "Other" }), reason: "Refused." }
      : { kind, issues: [{ path: "build.story.ideals", message: "Refused." }] });
    expect(input).toHaveFocus();
    expect(input).toHaveValue("Second");
    expect(input).not.toHaveAttribute("aria-invalid");
    expect(screen.queryByText(/Refused|Save again/)).not.toBeInTheDocument();
    expect(announcements.join(" ")).not.toMatch(/still in the editor|Save again/);
  });

  test("a late failure locks the new editor until Retry and the old save counts as someone else's", async () => {
    const { user, input, saves, answer } = await reopenIdeals();
    await answer(lostReply, changedStory({ ideals: "First" }));
    expect(input).toHaveFocus();
    expect(input).toHaveValue("Second");
    expect(screen.getByText("Connection lost.")).toBeInTheDocument();
    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();
    await user.keyboard(submit);
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(save).toBeEnabled();
    await user.click(save);
    expect(saves).toHaveLength(1);
    expect(screen.getByText(/Ideals changed to “First”/)).toBeInTheDocument();
    await user.click(save);
    expect(saves[1].build.story.ideals).toBe("Second");
  });

  test("Retry recognizes this opening's exact Play notes, including spaces, without replaying", async () => {
    const { user, saves, answer } = storyEditor(nerisVoss, <PlayTab layout="wide" />);
    await user.click(screen.getByRole("button", { name: "Edit Notes" }));
    await user.keyboard(` Debt ${submit}paid`);
    await answer(lostReply, changedStory({ playNotes: " Debt ", notes: "Separate" }));
    await user.click(within(section("Notes")).getByRole("button", { name: "Retry" }));
    expect(saves).toHaveLength(1);
    expect(screen.getByRole("textbox", { name: "Notes" })).toHaveValue(" Debt paid");
    await user.click(within(section("Notes")).getByRole("button", { name: "Save" }));
    expect(saves[1]).toMatchObject({ expectedRevision: 4, build: { story: { playNotes: " Debt paid", notes: "Separate" } } });
  });

  test("a 409 shows the other text immediately and one more Save applies the draft", async () => {
    const { user, saves, answer, announcements } = storyEditor();
    await user.click(screen.getByRole("button", { name: "Edit Ideals" }));
    await user.keyboard(`Mine${submit}`);
    await answer({ kind: "conflict", sheet: changedStory({ ideals: "Theirs" }), reason: "Revision changed." });
    const notice = screen.getByText(/Ideals changed to “Theirs”/);
    expect(announcements[0]).toContain(notice.textContent);
    expect(screen.queryByText(/changed elsewhere/i)).not.toBeInTheDocument();
    await user.keyboard(submit);
    expect(saves[1]).toMatchObject({ expectedRevision: 4, build: { story: { ideals: "Mine" } } });
    expect(screen.getByRole("button", { name: "Edit Ideals" })).toHaveTextContent("Mine");
  });

  test("an unrelated 409 keeps the refusal and draft, then saves over the updated build", async () => {
    const { user, saves, answer } = storyEditor();
    await user.click(screen.getByRole("button", { name: "Edit Backstory" }));
    await user.keyboard(` More.${submit}`);
    await answer({ kind: "conflict", sheet: changedStory({ bonds: "Family" }), reason: "The character has changed." });
    const note = screen.getByText(/changed elsewhere/i);
    expect(note).toHaveTextContent("not applied");
    expect(note).toHaveTextContent("The character has changed.");
    expect(note).not.toHaveTextContent(/saved/i);
    const draft = `${nerisVoss.build.story.backstory} More.`;
    expect(screen.getByRole("textbox", { name: "Backstory" })).toHaveValue(draft);
    await user.keyboard(submit);
    expect(saves[1]).toMatchObject({ expectedRevision: 4, build: { story: { bonds: "Family", backstory: draft } } });
  });

  test("untouched Alignment follows the entity fallback, then accepts a matching external edit", async () => {
    const sheet = changedStory({ alignment: undefined });
    const { user, refresh, saves, answer } = storyEditor(sheet);
    await user.click(screen.getByRole("button", { name: "Edit Alignment" }));
    const input = screen.getByRole("textbox", { name: "Alignment" });
    expect(input).toHaveValue("Neutral Good");
    await refresh(reprojectSheet(sheet, { entity: { ...sheet.entity, alignment: "Neutral" } }));
    expect(input).toHaveValue("Neutral");
    await user.keyboard(" Evil");
    const updated = changedStory({ alignment: "Neutral Evil", notes: "New" }, 5);
    await refresh(updated);
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    expect(saves).toEqual([{ expectedRevision: 5, build: updated.build }]);
    await answer(saveLocally(updated, saves[0]));
    expect(screen.getByRole("button", { name: "Edit Alignment" })).toHaveFocus();
  });
});

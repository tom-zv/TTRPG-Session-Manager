import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, test } from "vitest";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { nerisVoss, readOnlyContext, reprojectSheet } from "../testSupport/fixtures.js";
import { renderSheet } from "../testSupport/renderSheet.js";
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

describe("StoryTab conflicts (06-R2)", () => {
  test("a rejected save does not claim the section was saved and keeps the draft", async () => {
    const user = userEvent.setup();
    renderSheet(<StoryTab />, {
      sheet: nerisVoss,
      saveBuild: (_change, current) => ({ kind: "conflict", sheet: current, reason: "The character has changed." }),
    });
    await user.click(within(section("Backstory")).getByRole("button", { name: "Edit Backstory" }));
    await user.type(within(section("Backstory")).getByLabelText("Backstory"), " More.");
    await user.click(within(section("Backstory")).getByRole("button", { name: "Save" }));
    const note = await within(section("Backstory")).findByText(/changed elsewhere/i);
    expect(note).toHaveTextContent("not applied");
    expect(note).toHaveTextContent("The character has changed.");
    expect(note).not.toHaveTextContent(/saved/i);
    expect(within(section("Backstory")).getByLabelText("Backstory")).toHaveValue(`${nerisVoss.build.story.backstory} More.`);
  });
});

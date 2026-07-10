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
  test("saving Backstory sends a build save that changes only the backstory", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSheet(<StoryTab />, { sheet: nerisVoss });
    await user.click(within(section("Backstory")).getByRole("button", { name: "Edit Backstory" }));
    const text = within(section("Backstory")).getByLabelText("Backstory");
    await user.clear(text);
    await user.type(text, "Read the forbidden book.");
    await user.click(within(section("Backstory")).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(within(section("Backstory")).getByText("Read the forbidden book.")).toBeInTheDocument());
    expect(recorder.saves).toEqual([{
      expectedRevision: 3,
      build: { ...nerisVoss.build, story: { ...nerisVoss.build.story, backstory: "Read the forbidden book." } },
    }]);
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

  test("Cancel restores the stored text", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSheet(<StoryTab />, { sheet: nerisVoss });
    await user.click(within(section("Personality")).getByRole("button", { name: "Edit Personality" }));
    await user.type(within(section("Personality")).getByLabelText("Personality"), " Never sleeps.");
    await user.click(within(section("Personality")).getByRole("button", { name: "Cancel" }));
    expect(within(section("Personality")).getByText("Asks one more question than is polite.")).toBeInTheDocument();
    expect(recorder.saves).toEqual([]);
  });

  test("empty fields show a placeholder to editors only, and read-only viewers get no Edit buttons", () => {
    const { unmount } = renderSheet(<StoryTab />, { sheet: nerisVoss });
    expect(within(section("Ideals")).getByText("Not written yet.")).toBeInTheDocument();
    unmount();

    renderSheet(<StoryTab />, { sheet: reprojectSheet(nerisVoss, { context: readOnlyContext() }) });
    expect(screen.queryByRole("button", { name: /^Edit/ })).not.toBeInTheDocument();
    expect(screen.queryByText("Not written yet.")).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Ideals" })).not.toBeInTheDocument();
    expect(within(section("Backstory")).getByText("Apprenticed to the archive at Lirendel.")).toBeInTheDocument();
  });
});

describe("StoryTab conflicts (06-R2)", () => {
  test("a rejected save does not claim the section was saved", async () => {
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

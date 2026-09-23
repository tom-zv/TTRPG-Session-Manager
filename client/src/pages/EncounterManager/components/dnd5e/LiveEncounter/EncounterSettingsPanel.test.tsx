import { render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, test } from "vitest";
import { resolveEncounterSettings } from "shared/domain/encounters/dnd5e/settings.js";
import type { DnD5eEncounterActions } from "../../../services/dnd5e/DnD5eEncounterActions.js";
import { EncounterSettingsPanel } from "./EncounterSettingsPanel.js";

function setup() {
  const user = userEvent.setup();
  render(
    <>
      <EncounterSettingsPanel
        settings={resolveEncounterSettings()}
        actions={{} as DnD5eEncounterActions}
        canMutate
      />
      <button type="button">Elsewhere</button>
    </>,
  );
  const gear = screen.getByRole("button", { name: "Encounter settings" });
  return { user, gear };
}

const panel = () => screen.queryByRole("dialog", { name: "Encounter settings" });

describe("EncounterSettingsPanel", () => {
  test("a press outside the panel closes it", async () => {
    const { user, gear } = setup();
    await user.click(gear);
    expect(panel()).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Elsewhere" }));

    expect(panel()).not.toBeInTheDocument();
  });

  test("a press inside the panel keeps it open", async () => {
    const { user, gear } = setup();
    await user.click(gear);

    await user.click(screen.getByRole("heading", { name: "Encounter settings" }));

    expect(panel()).toBeInTheDocument();
  });

  test("a press on the gear closes the open panel and does not reopen it", async () => {
    const { user, gear } = setup();
    await user.click(gear);

    await user.click(gear);

    expect(panel()).not.toBeInTheDocument();
  });

  test("Escape closes the panel and returns focus to the gear", async () => {
    const { user, gear } = setup();
    await user.click(gear);

    await user.keyboard("{Escape}");

    expect(panel()).not.toBeInTheDocument();
    expect(gear).toHaveFocus();
  });
});

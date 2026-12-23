import { render } from "@testing-library/react";
import { expect, test } from "vitest";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import { StatSummary } from "./DnD5eEntityCardSections.js";

const entity = (role: DnD5eEntityDetails["role"]): DnD5eEntityDetails => ({
  templateId: 1, name: "Tharn", createdAt: "", role, ac: 15, hp: 45, speeds: { walk: 30 }, size: "medium", alignment: "",
  abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 }, source: "homebrew", imported: false, locallyEdited: false,
});

test("a player character's stat block leaves the stored speed out, since only its sheet has the calculated one", () => {
  expect(render(<StatSummary entity={entity("pc")} />).container.textContent).not.toContain("Speed");
  expect(render(<StatSummary entity={entity("creature")} />).container.textContent).toContain("30 ft.");
});

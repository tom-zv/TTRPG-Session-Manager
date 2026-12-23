import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import type { DnD5eEntitySummary } from "shared/domain/encounters/dnd5e/entity.js";
import { EntityList } from "./EntityList.js";

const summary = (templateId: number, name: string, patch: Partial<DnD5eEntitySummary> = {}): DnD5eEntitySummary => ({
  templateId, name, role: "creature", hp: 1, size: "small", featuredNpc: false, source: "TCE", imported: true, locallyEdited: false, ...patch,
});

test("a creature whose hit points follow a rule shows no number in the list", () => {
  render(
    <EntityList
      entities={[summary(1, "Bestial Spirit", { hpByRule: true }), summary(2, "Mechanical Bird")]}
      label="Entities"
      selectedId={null}
      onSelect={() => {}}
      onActivate={() => {}}
      partyIds={undefined}
    />,
  );
  expect(screen.getByRole("option", { name: /Bestial Spirit/ })).toHaveTextContent("— HP");
  expect(screen.getByRole("option", { name: /Mechanical Bird/ })).toHaveTextContent("1 HP");
});

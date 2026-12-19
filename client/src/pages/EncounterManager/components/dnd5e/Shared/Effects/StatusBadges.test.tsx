import { render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
import { changeEffects } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { projectBoard } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { normalizeDnD5eEncounterState } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { StatusBadges } from "./StatusBadges.js";
import { EffectBoard, type Board } from "./useEffectPicker.js";

const NAME = "Carrion Crawler \u2014 Paralyzing Tentacles";

// Source 1 is visible and unrenamed, source 2 is hidden; both apply the same preset to combatant 0.
function badge(gm: boolean, sources: [number, number]) {
  const snapshot = normalizeDnD5eEncounterState(state(8, { id: 7, version: 3 }));
  for (const source of sources) {
    const effects = changeEffects(snapshot.effects!, snapshot, {
      type: "apply", source, preset: { name: NAME }, targets: [{ instanceId: 0 }],
    })!;
    projectBoard(snapshot, effects);
  }
  snapshot.entityStates.find(m => m.instanceId === 2)!.hidden = true;
  const members = snapshot.entityStates.filter(m => gm || !m.hidden)
    .map(m => ({ ...m, name: m.instanceId === 0 ? "Seren" : "Carrion Crawler", displayName: undefined })) as unknown as DnD5eEntity[];
  const board = { viewer: { isGm: gm, userId: 2, campaignId: 1 }, effects: snapshot.effects, members, selected: undefined,
    open: vi.fn(), targets: undefined } as unknown as Board;
  render(<EffectBoard.Provider value={board}><StatusBadges member={members.find(m => m.instanceId === 0)!} /></EffectBoard.Provider>);
}

describe("two applications of one preset on one target", () => {
  test.each<[number, number]>([[1, 2], [2, 1]])("a player keeps the visible source's full name apart from the hidden one's (order %i, %i)", async (...order) => {
    badge(false, order as [number, number]);
    const trigger = screen.getByRole("button", { name: /^Inspect/ });
    await userEvent.setup().click(trigger);
    const lines = (trigger.getAttribute("title") ?? "").split("\n");
    expect(lines.filter(line => line.includes("Paralyzing Tentacles")).sort()).toEqual([NAME, "Paralyzing Tentacles"]);
    const dialog = screen.getByRole("dialog").textContent ?? "";
    expect(dialog).toContain(NAME);
    expect(dialog.match(/Carrion Crawler \u2014/g)?.length).toBeGreaterThan(0);
    expect(dialog).not.toMatch(/×2/);
    const label = trigger.getAttribute("aria-label") ?? "";
    expect(label.match(/Carrion Crawler/g)).toHaveLength(1);
    expect(label).not.toMatch(/×2/);
  });

  test.each<[number, number]>([[1, 2], [2, 1]])("the GM sees one full entry counted twice (order %i, %i)", async (...order) => {
    badge(true, order as [number, number]);
    const trigger = screen.getByRole("button", { name: /^Inspect/ });
    expect(trigger.getAttribute("aria-label")).toContain(NAME + " ×2");
    expect((trigger.getAttribute("title") ?? "").split("\n")).toHaveLength(1);
  });
});

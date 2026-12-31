import { render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import type { UseRules } from "shared/domain/dnd5e/useRules.js";
import type { FollowUp } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import { entity } from "shared/domain/encounters/dnd5e/testSupport.js";
import { EndNotices } from "./EndNotices.js";
import type { Board } from "./useEffectPicker.js";

const ME = 2, CASTER = 1, FRIEND = 2, WOLF = 3, GONE = 9;
const duration = { kind: "manual" } as const;
const CAST: Record<string, UseRules> = {
  form: { steps: [], effect: { duration, losesTempHp: true } },
  flight: { steps: [], effect: { duration, afterwards: "It falls." } },
  stage: { steps: [{ when: ["saveFails"], targets: { who: "affected" }, test: null, results: [{ on: "always", kind: "end", own: true }, { on: "always", kind: "effect", variant: "stone" }] }],
    effect: { duration, afterwards: "It is over.", variants: [{ key: "stone", name: "Stone", rules: {} }] } },
  bead: { steps: [{ when: ["ends"], targets: { who: "creatures", count: null }, test: { kind: "save", ability: "dex" },
    results: [{ on: "landed", kind: "damage", damageTypes: ["fire"], half: true, amount: { dice: { base: 12, sides: 6, perLevel: 1 } } }] }], effect: { duration } },
};

/** `owner`: whose player looks on, absent for the GM. */
function show(name: keyof typeof CAST, instanceIds: number[], { owner, buried = [], wolfTemp = 9, still, openUse }: { /** The effect that goes on. */ still?: number; openUse?: Board["openUse"]; owner?: number; buried?: number[]; wolfTemp?: number } = {}) {
  const members = [CASTER, FRIEND, WOLF].map(id => ({ ...entity({ instanceId: id, templateId: id, tempHp: id === WOLF ? wolfTemp : 0, inGrave: buried.includes(id) }),
    name: ["Neris", "Bram", "Wolf"][id - 1], role: id === WOLF ? "creature" : "pc", controllerUserIds: id === owner ? [ME] : [] }));
  const row = { id: 5, applicationId: still, source: CASTER, instanceIds, active: { owner: { kind: "spell", name: "Spell" }, rules: CAST[name], level: 7, castLevel: 8, characterLevel: 15, modifier: 4, dc: 17 } } as unknown as FollowUp;
  const apply = vi.fn(async () => {});
  const board = { openUse, acting: [], effects: { applications: [], followUps: [row] }, viewer: { userId: ME, isGm: owner === undefined }, members,
    hpDisplay: ({ instanceId }: { instanceId: number }) => instanceId === WOLF && owner !== undefined ? "hidden" : "exact",
    targets: { actions: { effects: { apply } }, version: 3, phase: "running", members } } as unknown as Board;
  render(<EndNotices board={board} />);
  return apply;
}

test("temporary HP alone bring a notice only to whoever sees that creature's HP", () => {
  show("form", [WOLF], { owner: CASTER });
  expect(screen.queryByRole("status")).toBeNull();
  show("form", [WOLF]);
  expect(screen.getByRole("status")).toHaveTextContent("Spell ended on Wolf. Wolf still has 9 temporary HP");
});

test("Done settles only those the notice names to this player", async () => {
  const apply = show("flight", [FRIEND, WOLF], { owner: FRIEND });
  expect(screen.getByRole("status")).toHaveTextContent("Spell ended on Bram. It falls.");
  await userEvent.click(screen.getByRole("button", { name: /^Done/ }));
  expect(apply).toHaveBeenCalledWith(3, { type: "followed", followUpId: 5, instanceIds: [FRIEND] });
});

test("a blast whose caster was buried tells the GM what to resolve, and players nothing", () => {
  show("bead", [CASTER], { owner: CASTER, buried: [CASTER] });
  expect(screen.queryByRole("status")).toBeNull();
  show("bead", [CASTER, GONE], { buried: [CASTER] });
  expect(screen.getByRole("status")).toHaveTextContent(/ended on Neris, someone no longer here\..*Dexterity save · 12d6 fire.*Cast at level 8, DC 17/);
  expect(screen.getByRole("button", { name: /^Done/ })).toBeEnabled();
});

test("a save failed again names who failed it and opens the second stage of the effect that goes on, on them alone", async () => {
  const openUse = vi.fn(() => true);
  show("stage", [FRIEND], { still: 4, openUse });
  expect(screen.getByRole("status")).toHaveTextContent(/Spell · failed the save again: Bram\.(?!.*over)/);
  await userEvent.click(screen.getByRole("button", { name: "Apply Stone" }));
  expect(openUse).toHaveBeenCalledWith(expect.objectContaining({ use: expect.objectContaining({ pick: { kind: "laterStep", applicationId: 4, noticeId: 5, moment: "saveFails" }, rows: [{ step: 0, target: FRIEND }] }) }));
});

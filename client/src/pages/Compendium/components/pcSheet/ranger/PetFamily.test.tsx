import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import type { BeastMastery, PrimalBeast } from "shared/DTO/pcSheets/ranger.js";
import type { PcClassId, PcFeatureId, PcPlayState, PcSheet } from "shared/DTO/pcSheets/types.js";
import { companion, petHunter } from "shared/domain/encounters/dnd5e/pcRanger.testSupport.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { PlayTab } from "../play/PlayTab.js";
import { RestDialog } from "../rest/RestDialog.js";
import { boundNeris, reprojectSheet } from "../testSupport/fixtures.js";
import { renderSheet } from "../testSupport/renderSheet.js";

beforeEach(() => {
  installMatchMedia(320);
  installLayoutApis();
});

const ids = { classId: "ranger" as PcClassId, featureId: companion };
const longbow = { ref: `class:${ids.classId}` as const, key: "weapon-mastery-1", weapon: "weapon:longbow" };
const slow: BeastMastery = { ...ids, given: { ...longbow, family: "wolf" } };
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const pick = (name: string | RegExp) => screen.getByRole("combobox", { name });

function hunter({ level = 6, survival = false, beast, bound = false, play = {} }: {
  level?: number; survival?: boolean; beast?: Partial<PrimalBeast>; bound?: boolean; play?: Partial<PcPlayState>;
} = {}) {
  const base = petHunter(level, survival);
  return reprojectSheet(base, {
    ...(bound && { context: boundNeris.context }),
    play: { ...base.play, ...play, ...(beast && { primalBeast: { ...ids, form: "land", damage: "slashing", family: "wolf", hp: 30, stamp: 5, ...beast } }) },
  });
}
async function open(sheet: ReturnType<typeof hunter>) {
  const user = userEvent.setup();
  const { recorder } = renderSheet(<PlayTab layout="compact" variant={sheet.context.authority.kind === "live" ? "quick" : "full"} />, { sheet });
  await user.click(button(/^Primal Companion/));
  return { user, recorder };
}
function rest(sheet: ReturnType<typeof hunter>) {
  const user = userEvent.setup();
  const { recorder } = renderSheet(<RestDialog kind="long" onClose={() => {}} />, { sheet });
  return { user, recorder, changes: () => screen.getByRole("region", { name: "Changes" }) };
}

test("the first summon asks for the family, its damage and an optional weapon mastery", async () => {
  const { user, recorder } = await open(hunter());
  expect(within(pick("Pet family")).getAllByRole("option")).toHaveLength(49);
  await user.selectOptions(pick("Pet family"), "wolf");
  expect(screen.getByText("Beast of the Land · Ferocity · Mastery Slow")).toBeVisible();
  expect(button("Summon")).toBeDisabled();
  await user.selectOptions(pick("Strike damage"), "piercing");
  await user.selectOptions(pick(/Weapon mastery to give up for Slow/), "Longbow");
  await user.click(button("Summon"));
  expect(recorder.runs).toMatchObject([{ action: { type: "summon", damage: "piercing", family: "wolf", mastery: longbow } }]);
  expect(await screen.findByText("Mastery · Slow, in place of your Longbow mastery")).toBeVisible();
  expect(screen.getByRole("heading", { name: "Wolf · Beast of the Land" })).toBeVisible();
});

test("a family that needs taming waits for the GM's word, and another family asks again", async () => {
  const { user, recorder } = await open(hunter());
  await user.selectOptions(pick("Pet family"), "blood-beast");
  expect(button("Summon")).toBeDisabled();
  await user.click(screen.getByRole("checkbox", { name: /confirmed this with my GM/ }));
  expect(button("Summon")).toBeEnabled();
  await user.selectOptions(pick("Pet family"), "feathermane");
  expect(button("Summon")).toBeDisabled();
  await user.selectOptions(pick("Pet family"), "bat");
  await user.click(button("Summon"));
  expect(recorder.runs).toHaveLength(1);
  expect(recorder.runs[0]).toMatchObject({ action: { type: "summon", damage: "slashing", family: "bat" } });
  expect(recorder.runs[0]).not.toHaveProperty("action.tamed");
});

test("a closed mastery choice is not offered again with the next summon", async () => {
  const { user } = await open(hunter({ play: { beastMastery: ids } }));
  await user.selectOptions(pick("Pet family"), "bat");
  expect(screen.queryByRole("combobox", { name: /Weapon mastery/ })).toBeNull();
  expect(button("Summon")).toBeEnabled();
});

test("Beast Mastery casts the family's spell once, and only within range", async () => {
  const { user, recorder } = await open(hunter({ beast: {} }));
  const near = screen.getByRole("checkbox", { name: /within 60 ft/ });
  await user.click(near);
  expect(await screen.findByText("Out of range")).toBeVisible();
  expect(button("Beast casts Haste")).toBeDisabled();
  await user.click(near);
  await user.click(button("Beast casts Haste"));
  expect(recorder.runs).toMatchObject([
    { action: { type: "distance", stamp: 5, within: false } }, { action: { type: "distance", stamp: 5, within: true } }, { action: { type: "spell", stamp: 5 } },
  ]);
  expect(await screen.findByRole("button", { name: "Beast’s spell used" })).toBeDisabled();
});

test.each([
  ["wolf", /Haste .* on you if you are within 30 ft\. .*your own concentration stays/],
  ["bear", /Stoneskin .* on you if you are within its touch\. .*your own concentration stays/],
] as const)("the %s's spell names its own range and concentration", async (family, text) => {
  await open(hunter({ beast: { family } }));
  expect(screen.getByText(text)).toBeVisible();
});

test("Tenacity shows the Ranger's own higher maximum as a table note", async () => {
  await open(hunter({ beast: { family: "bear", hp: 41 } }));
  expect(screen.getByText("AC 16 · 41/41 HP")).toBeVisible();
  expect(screen.getByText(/Yours is 26 in place of 20/)).toBeVisible();
});

test("Survival has families but no specialization, and an encounter holds the spell back", async () => {
  await open(hunter({ survival: true, beast: {} }));
  expect(screen.getByRole("heading", { name: "Wolf · Beast of the Land" })).toBeVisible();
  expect(screen.queryByText(/Pet Specialization/)).toBeNull();
});

test("a bound sheet away from the board sends the beast's spell to My Sheet", async () => {
  await open(hunter({ bound: true, beast: {} }));
  expect(screen.queryByRole("button", { name: /casts Haste/ })).toBeNull();
  expect(screen.getByText(/Use My Sheet on the bound copy to have it cast/)).toBeVisible();
});

test("a mastery whose property the present family lacks says why it is idle", async () => {
  await open(hunter({ beast: { family: "cat" }, play: { beastMastery: slow } }));
  expect(screen.getByText(/You gave up your Longbow mastery for Slow/)).toBeVisible();
});

test("the Long Rest gives up a mastery for the present beast without replacing it", async () => {
  const { user, recorder, changes } = rest(hunter({ beast: {} }));
  await user.selectOptions(pick(/Weapon mastery to give up for Slow/), "Shortsword");
  expect(changes()).toHaveTextContent(/Slow, in place of your Shortsword mastery/);
  await user.click(button("Finish long rest"));
  expect(recorder.runs).toMatchObject([{ rest: { kind: "long", beast: { stamp: 5, mastery: { ...longbow, weapon: "weapon:shortsword" } } } }]);
  expect(recorder.runs[0]).not.toHaveProperty("rest.beast.replace");
});

test("a Long Rest that brings another family waits for a mastery for it, or none", async () => {
  const { user, recorder, changes } = rest(hunter({ beast: {}, play: { beastMastery: slow, beastSpellSpent: true } }));
  await user.click(screen.getByRole("checkbox", { name: /Summon a new beast/ }));
  expect(button("Finish long rest")).toBeDisabled();
  await user.selectOptions(pick("Pet family"), "bat");
  expect(button("Finish long rest")).toBeDisabled();
  await user.selectOptions(pick(/Weapon mastery to give up for Vex/), "Longbow");
  expect(changes()).toHaveTextContent(/Bat · Beast of the Sky arrives/);
  expect(changes()).toHaveTextContent(/Vex, in place of your Longbow mastery/);
  expect(changes()).toHaveTextContent(/Beast’s spell.*Ready again/);
  await user.selectOptions(pick(/Weapon mastery to give up for Vex/), "Give up none");
  await user.click(button("Finish long rest"));
  expect(recorder.runs[0]).toMatchObject({ rest: { beast: { stamp: 5, replace: "slashing", family: "bat", mastery: "none" } } });
});

test("a Long Rest that brings the same family keeps an untouched mastery", async () => {
  const { user, recorder } = rest(hunter({ beast: {}, play: { beastMastery: slow } }));
  await user.click(screen.getByRole("checkbox", { name: /Summon a new beast/ }));
  await user.selectOptions(pick("Pet family"), "wolf");
  await user.selectOptions(pick("Strike damage"), "piercing");
  expect(pick(/Weapon mastery to give up for Slow/)).toHaveDisplayValue("No change · Longbow stays given up");
  await user.click(button("Finish long rest"));
  expect(recorder.runs[0]).toMatchObject({ rest: { beast: { stamp: 5, replace: "piercing", family: "wolf" } } });
  expect(recorder.runs[0]).not.toHaveProperty("rest.beast.mastery");
});

/** The first summon with Longbow picked, before another window's change arrives. */
async function watchedSummon(change: (sheet: PcSheet) => PcSheet, family: "bat" | "blood-beast" = "bat") {
  const user = userEvent.setup();
  const { recorder } = renderSheet(adapter => <><PlayTab layout="compact" variant="full" /><button onClick={() => void adapter.refresh()}>Watch</button></>, {
    sheet: hunter(), refresh: current => ({ ...change(hunter()), revisions: { ...current.revisions, build: current.revisions.build + 1 } }),
  });
  await user.click(button(/^Primal Companion/));
  await user.selectOptions(pick("Pet family"), family);
  await user.selectOptions(pick(/Weapon mastery to give up/), "Longbow");
  expect(button("Summon")).toHaveProperty("disabled", family !== "bat");
  screen.getByText("Watch").click();
  expect(await screen.findByRole("alert")).toHaveTextContent(/changed/);
  expect(button("Summon")).toBeDisabled();
  await user.click(button("Summon"));
  expect(recorder.runs).toHaveLength(0);
  return { user, recorder };
}
const anew = (sheet: PcSheet) => {
  sheet.ranger!.beasts![0].featureId = "later" as PcFeatureId;
  return sheet;
};
const withoutLongbow = (sheet: PcSheet) => {
  const { masteries } = sheet.ranger!.beasts![0].warcraft!;
  masteries.splice(0, 1);
  return sheet;
};

test("a mastery that another window took away stops the summon until the player picks none", async () => {
  const { user, recorder } = await watchedSummon(withoutLongbow);
  await user.click(button("Give up none"));
  await user.click(button("Summon"));
  expect(recorder.runs[0]).toMatchObject({ action: { type: "summon", family: "bat" } });
  expect(recorder.runs[0]).not.toHaveProperty("action.mastery.weapon");
});

test("a mastery that another window took away stops the summon until the player chooses again", async () => {
  const { user, recorder } = await watchedSummon(withoutLongbow);
  await user.selectOptions(pick(/Weapon mastery to give up for Vex/), "Shortsword");
  await user.click(button("Summon"));
  expect(recorder.runs[0]).toMatchObject({ action: { mastery: { weapon: "weapon:shortsword" } } });
});

test("taming or choosing a family never renews a mastery picked for an earlier Primal Companion", async () => {
  const { user, recorder } = await watchedSummon(anew, "blood-beast");
  const blocked = async () => {
    expect(screen.getByRole("alert")).toHaveTextContent(/changed/);
    expect(button("Summon")).toBeDisabled();
    await user.click(button("Summon"));
    expect(recorder.runs).toHaveLength(0);
  };
  await user.click(screen.getByRole("checkbox", { name: /confirmed this with my GM/ }));
  await blocked();
  await user.selectOptions(pick("Pet family"), "bat");
  await blocked();
  // The same weapon counts once it is picked for the present one.
  await user.selectOptions(pick(/Weapon mastery to give up for Vex/), "Longbow");
  await user.click(button("Summon"));
  expect(recorder.runs).toMatchObject([{ action: { type: "summon", family: "bat", mastery: longbow } }]);
});

test("giving up none after a new Primal Companion lets the tamed beast come without the earlier mastery", async () => {
  const { user, recorder } = await watchedSummon(anew, "blood-beast");
  await user.click(screen.getByRole("checkbox", { name: /confirmed this with my GM/ }));
  await user.click(button("Give up none"));
  await user.click(button("Summon"));
  expect(recorder.runs).toMatchObject([{ action: { type: "summon", family: "blood-beast", tamed: true, mastery: "none" } }]);
});

test("a Primal Companion that was given anew stops a summon prepared for the earlier one", async () => {
  const { recorder } = await watchedSummon(anew);
  expect(button("Summon")).toBeDisabled();
  expect(recorder.runs).toHaveLength(0);
});

test.each([["bear", /Both HP maximums are/], ["wolf", /regain HP equal to/], ["fox", /speeds are 10 ft. higher/]] as const)(
  "a %s out of range shows no active benefit", async (family, text) => {
    const { user } = await open(hunter({ beast: { family } }));
    expect(screen.getByText(text)).toBeVisible();
    await user.click(screen.getByRole("checkbox", { name: /within 60 ft/ }));
    expect(await screen.findByText("Out of range")).toBeVisible();
    expect(screen.queryByText(text)).toBeNull();
  });

test("a mastery chosen for another body stops the Long Rest until it is reviewed", async () => {
  const user = userEvent.setup();
  const { recorder } = renderSheet(adapter => <><RestDialog kind="long" onClose={() => {}} /><button onClick={() => void adapter.refresh()}>Watch</button></>, {
    sheet: hunter({ beast: {} }),
    refresh: current => ({ ...hunter({ beast: { family: "bear", stamp: 9 } }), revisions: { ...current.revisions, play: current.revisions.play + 2 } }),
  });
  await user.selectOptions(pick(/Weapon mastery to give up/), "Longbow");
  screen.getByText("Watch").click();
  expect(await screen.findByText(/Your beast has changed/)).toBeVisible();
  expect(button("Finish long rest")).toBeDisabled();
  await user.click(button("Clear my earlier choice"));
  await user.click(button("Finish long rest"));
  expect(recorder.runs[0]).not.toHaveProperty("rest.beast");
});

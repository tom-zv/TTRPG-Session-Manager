import { expect, test } from "vitest";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild } from "shared/DTO/pcSheets/types.js";
import { emptyCaster } from "../testSupport/fixtures.js";
import { previewAcquire, type AcquireAnswers } from "./acquireDraft.js";

const SKILLS = ["arcana", "history", "insight", "stealth"].map(value => ({ value, label: value[0].toUpperCase() + value.slice(1) }));
const skillExpert: PcCatalogOptionDetail = {
  id: 90, kind: "feat", name: "Skill Expert", source: "XPHB", origin: "imported", sections: [{ text: "Skill Expert rules." }], metadata: {}, references: [],
  choices: [
    { key: "skill-1", label: "Choose skill proficiencies", kind: "skill", count: 1, values: SKILLS },
    { key: "expertise-1", label: "Choose skills for Expertise", kind: "expertise", count: 1, values: SKILLS },
  ],
};
const build: PcBuild = { ...emptyCaster.build, skills: { arcana: { rank: "proficient" }, stealth: { rank: "expertise" } } };
const catalog = { options: new Map([[skillExpert.id, skillExpert]]), failed: new Set<number>() };
const answers = (picks: Record<string, string[]>): AcquireAnswers => ({
  ticks: {}, choices: { "90": Object.fromEntries(Object.entries(picks).map(([key, skills]) => [key, { picks: skills.map(skill => ({ key: skill, label: skill })), dirty: true }])) },
});
const preview = (picks: Record<string, string[]>) => previewAcquire({ build, entity: emptyCaster.entity }, [{ optionId: 90 }], answers(picks), catalog);
const offered = (picks: Record<string, string[]>) => {
  const choice = preview(picks).nodes[0].choices.find(entry => entry.key === "expertise-1");
  return choice && "values" in choice ? choice.values.map(value => value.value) : [];
};

test("an Expertise chooser offers the skills the character is proficient in, Expertise set by hand, and the feat's own skill pick", () => {
  expect(offered({})).toEqual(["arcana", "stealth"]);
  expect(offered({ "skill-1": ["insight"] })).toEqual(["arcana", "insight", "stealth"]);
});

test("an Expertise pick the character is not proficient in is an error and nothing is sent; a proficient one is sent as Expertise", () => {
  const refused = preview({ "expertise-1": ["history"] });
  expect(refused.invalid).toBe(true);
  expect(refused.nodes[0].errors["expertise-1"]).toBeDefined();

  const sent = preview({ "skill-1": ["insight"], "expertise-1": ["insight"] });
  expect(sent.invalid).toBe(false);
  expect(sent.requests[0].selections).toContainEqual({ key: "expertise-1", rank: "expertise", selections: [{ key: "insight", label: "insight" }] });
  expect(sent.build.skills.insight).toEqual({ rank: "expertise" });
});

test("unticking the feat's own proficiency line makes its Expertise pick an error that keeps the pick; ticking it again or a held skill is valid (F3-R1)", () => {
  const picks = { "skill-1": ["insight"], "expertise-1": ["insight"] };
  const lineId = preview(picks).nodes[0].lines.find(view => view.line.apply?.kind === "skill" && !view.line.apply.rank)?.id ?? "";
  const withTick = (ticked: boolean) => previewAcquire(
    { build, entity: emptyCaster.entity }, [{ optionId: 90 }], { ...answers(picks), ticks: { [lineId]: ticked } }, catalog,
  );

  const unticked = withTick(false);
  expect(unticked.invalid).toBe(true);
  expect(unticked.nodes[0].errors["expertise-1"]).toMatch(/tick it again/i);
  expect(unticked.nodes[0].drafts["expertise-1"].picks.map(pick => pick.key)).toEqual(["insight"]);
  expect(unticked.build.skills.insight).toBeUndefined();

  const ticked = withTick(true);
  expect(ticked.invalid).toBe(false);
  expect(ticked.build.skills.insight).toEqual({ rank: "expertise" });

  const held = previewAcquire(
    { build, entity: emptyCaster.entity }, [{ optionId: 90 }], { ...answers({ "skill-1": ["insight"], "expertise-1": ["arcana"] }), ticks: { [lineId]: false } }, catalog,
  );
  expect(held.invalid).toBe(false);
  expect(held.build.skills.arcana).toEqual({ rank: "expertise" });
});

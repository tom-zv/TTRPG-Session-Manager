import { expect, test } from "vitest";
import type { PcCatalogUseRestore } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcClass, PcFeature, PcManualPoolId, PcPoolDefinition, PcPoolId } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "./entity.js";
import { applyPcSheetCommand } from "./pcResources.js";
import { initialPcBuild, initialPcPlayState, projectPcSheet } from "./pcSheet.js";
import { pcTrade } from "./pcTrade.js";
import { exchangePayers, pcExchange, pcUseRestoreMark, pcUseRestoresOf } from "./pcUseRestore.js";

const entity: DnD5eEntityDetails = {
  templateId: 7, name: "Sorrel", createdAt: "", role: "pc", size: "medium", alignment: "", hp: 20, ac: 12,
  abilityScores: { str: 8, dex: 14, con: 8, int: 16, wis: 12, cha: 16 },
  speeds: { walk: 30 }, source: "homebrew", imported: false, locallyEdited: false,
};
const SONG = "song" as PcManualPoolId, POINTS = "points" as PcManualPoolId;
const bard: PcClass = { id: "b" as PcClass["id"], origin: { name: "Bard" }, level: 5, hitDie: 8, spellcasting: "full" };
const warlock: PcClass = { id: "w" as PcClass["id"], origin: { name: "Warlock" }, level: 5, hitDie: 8, spellcasting: "pact" };
const pool = (id: PcManualPoolId, resourceKey: string, amount: number, classId = bard.id): PcPoolDefinition =>
  ({ id, label: id, resourceKey, capacity: 0, source: { name: "Bard" }, scaling: { kind: "fixed", amount, classId }, recovery: [] });
const font = (rule: PcCatalogUseRestore, change: Partial<PcFeature> = {}): PcFeature => ({ id: "font" as PcFeature["id"], name: "Font", classId: bard.id, category: "class",
  choices: [], paragraphs: [], source: { name: "Font", applied: [pcUseRestoreMark(rule)] }, ...change });
const slot = (level: number, exact?: true): PcCatalogUseRestore["price"] => ({ kind: "slot", level, ...(exact && { exact }) });
const points: PcCatalogUseRestore["price"] = { kind: "points", resourceKey: "sorcery-points", amount: 3 };

const made = (price: PcCatalogUseRestore["price"], spent: Record<string, number>, { again, ...change }: Partial<PcBuild> & { again?: true } = {}) => projectPcSheet({
  entity, play: { ...initialPcPlayState(), spent },
  build: { ...initialPcBuild(entity), classes: [bard, warlock], features: [font({ resourceKey: "song", price, ...(again && { again }) })],
    pools: [pool(SONG, "song", 3), pool(POINTS, "sorcery-points", 4)], ...change },
  context: { campaignId: 3, authority: { kind: "persistent" }, capabilities: { editBuild: true, liveActions: false, commands: ["exchangePool"] } },
});
type Made = ReturnType<typeof made>;
const pay = (sheet: Made, payerId: PcPoolId) => {
  const result = applyPcSheetCommand(sheet, { kind: "exchangePool", poolId: SONG, payerId, expected: sheet.revisions });
  return result.ok ? result.change.play?.spent : result.issue.kind === "conflict" ? result.issue.reason : result.issue.kind;
};
const offered = (sheet: Made) => exchangePayers(pcExchange(sheet.build, SONG)!, sheet.calculated.pools).map(row => row.id);
const PACT = `pact:${warlock.id}` as const;

test("a mark says what the option does, and a broken one says nothing", () => {
  const rules: PcCatalogUseRestore[] = [{ resourceKey: "song", price: slot(3) }, { resourceKey: "song", price: slot(5, true), again: true },
    { resourceKey: "song", price: { kind: "pact" } }, { resourceKey: "song", price: points, again: true }, { resourceKey: "song", price: slot(2), again: true, takes: "action" },
    { resourceKey: "song", price: slot(4, true), during: true }, { resourceKey: "song", price: slot(2), again: true, takes: "action", during: true }];
  expect(rules.map(pcUseRestoreMark)).toEqual(["slot3+", "slot5:again", "pact", "sorcery-points*3:again", "slot2+:again=action", "slot4:during", "slot2+:again=action:during"].map(text => `effect.useRestore=song:${text}`));
  expect(pcUseRestoresOf({ applied: rules.map(pcUseRestoreMark) })).toEqual(rules);
  expect(pcUseRestoresOf({ applied: ["slot0+", "slot", "points*0", "pact:twice", "pact:again=minute", "pact:during:again", ""].map(text => `effect.useRestore=song:${text}`) })).toEqual([]);
});

test("any spell slot pays, Pact Magic's too, the lowest first, and one use of several comes back for each", () => {
  const sheet = made(slot(1), { [SONG]: 2 });
  expect(offered(sheet)).toEqual(["slot:1", "slot:2", PACT, "slot:3"]);
  expect(pay(sheet, "slot:1")).toEqual({ [SONG]: 1, "slot:1": 1 });
  expect(pay(sheet, PACT)).toEqual({ [SONG]: 1, [PACT]: 1 });
});

test.each<[string, PcCatalogUseRestore["price"], Record<string, number>, PcPoolId, string]>([
  ["a slot below the printed level", slot(3), { [SONG]: 1 }, "slot:2", "eligibility"],
  ["a higher slot where one level is printed", slot(2, true), { [SONG]: 1 }, "slot:3", "eligibility"],
  ["an ordinary slot where Pact Magic is printed", { kind: "pact" }, { [SONG]: 1 }, "slot:3", "eligibility"],
  ["another counter", slot(1), { [SONG]: 1 }, POINTS, "eligibility"],
  ["a slot where points are printed", points, { [SONG]: 1 }, "slot:1", "eligibility"],
  ["a level without a slot left", slot(1), { [SONG]: 1, "slot:3": 2 }, "slot:3", "resource"],
  ["too few points", points, { [SONG]: 1, [POINTS]: 2 }, POINTS, "resource"],
  ["a counter with every use left", slot(1), {}, "slot:1", "resource"],
])("%s is refused and nothing is paid", (_, price, spent, payer, reason) => {
  expect(pay(made(price, spent), payer)).toBe(reason);
});

test("Pact Magic alone pays where it is printed, and a payment to use it again leaves the counter spent", () => {
  const sheet = made({ kind: "pact" }, { [SONG]: 1 });
  expect([offered(sheet), pay(sheet, PACT)]).toEqual([[PACT], { [PACT]: 1 }]);
  expect(pay(made(points, { [SONG]: 1 }), POINTS)).toEqual({ [POINTS]: 3 });
  expect(pay(made(slot(1), { [SONG]: 3 }, { again: true }), "slot:1")).toEqual({ [SONG]: 3, "slot:1": 1 });
});

test("only the held feature's own class and counters count", () => {
  const rule = { resourceKey: "song", price: slot(1) };
  const offer = (change: Partial<PcBuild>) => pcExchange(made(slot(1), {}, change).build, SONG);
  expect(offer({})).toEqual({ name: "Font", price: slot(1) });
  expect(offer({ features: [] })).toBeUndefined();
  expect(offer({ features: [font(rule, { classId: warlock.id })] })).toBeUndefined();
  expect(offer({ pools: [pool(SONG, "song", 3), pool("copy" as PcManualPoolId, "song", 3)] })).toBeUndefined();
  // A feat has no class. Its own counter hangs on it.
  const feat = { classId: undefined, poolIds: [SONG] }, loose = { ...pool(SONG, "song", 1), scaling: { kind: "fixed" as const, amount: 1 } };
  expect(offer({ features: [font(rule, feat)], pools: [loose] })).toBeDefined();
  expect(offer({ features: [font(rule, { classId: undefined })], pools: [loose] })).toBeUndefined();
});

test("giving a use back takes nothing of the turn, and using it again takes what the use does", () => {
  const trade = (again?: true) => pcTrade(made(slot(1), {}, { again, features: [font({ resourceKey: "song", price: slot(1), ...(again && { again }) }, { poolIds: [SONG], timing: "action" })] }),
    { kind: "exchangePool", poolId: SONG, payerId: "slot:1", expected: { build: 1, play: 1 } });
  expect([trade(), trade(true)]).toEqual([{ name: "Font", takes: null }, { name: "song", takes: "action" }]);
  const printed = made(slot(1), {}, { features: [font({ resourceKey: "song", price: slot(1), again: true, takes: "action" })] });
  expect(pcTrade(printed, { kind: "exchangePool", poolId: SONG, payerId: "slot:1", expected: { build: 1, play: 1 } })).toEqual({ name: "song", takes: "action" });
});

test("using it again takes what the feature that sells it does, not another that spends the same counter", () => {
  const borrower: PcFeature = { ...font({ resourceKey: "song", price: slot(1) }), id: "other" as PcFeature["id"], name: "Other", poolIds: [SONG], timing: "bonus action", source: { name: "Other" } };
  const shared = made(slot(1), {}, { features: [borrower, font({ resourceKey: "song", price: slot(1), again: true }, { poolIds: [SONG], timing: "action" })] });
  expect(pcTrade(shared, { kind: "exchangePool", poolId: SONG, payerId: "slot:1", expected: { build: 1, play: 1 } })).toEqual({ name: "song", takes: "action" });
});

test("a price that holds only while its feature runs names that feature", () => {
  expect(pcExchange(made(slot(1), {}, { features: [font({ resourceKey: "song", price: slot(4, true), during: true })] }).build, SONG)).toMatchObject({ name: "Font", during: "Font" });
});

test("a slot kept for certain spells pays for nothing else", () => {
  const [first, second, ...rest] = made(slot(1), { [SONG]: 1 }).calculated.pools.filter(row => row.kind === "slot");
  expect(exchangePayers({ price: slot(1) as { kind: "slot"; level: number } }, [{ ...first, slotFor: ["fey"] as never }, second, ...rest]).map(row => row.id)).toEqual(["slot:2", "slot:3"]);
});

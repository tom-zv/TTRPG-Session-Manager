import { expect, test } from "vitest";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { entity } from "shared/domain/encounters/dnd5e/testSupport.js";
import { settleDraft, withoutReverted } from "./EditCombatant.js";
import { planIdentity, previewIdentity, startingIcon } from "./identityEdit.js";

const copy = (patch: Partial<DnD5eEntity> = {}): DnD5eEntity => ({
  ...entity({ instanceId: 3, copyNumber: 3, displayName: "Mimic 3", displayNameSource: "automatic" }),
  name: "Mimic", role: "creature", ...patch,
} as DnD5eEntity);
const nick = (patch: Partial<DnD5eEntity> = {}) => copy({ displayName: "Chest", displayNameSource: "explicit", ...patch });

test("an unchanged form and the text of an automatic name send nothing", () => {
  expect(planIdentity(copy(), { name: "Mimic 3", keepName: true }).edit).toBeNull();
  expect(planIdentity(copy(), { name: "  Mimic 3 ", keepName: true }).edit).toBeNull();
  expect(planIdentity(nick(), { name: "Chest", keepName: true }).edit).toBeNull();
});

test("a custom public name on an automatic copy starts it disguised and says so", () => {
  const plan = planIdentity(copy(), { name: "Chest", keepName: true });
  expect(plan).toMatchObject({ edit: { name: "Chest" }, startsDisguised: true, after: true, showDisguise: true, revealing: false });
});

test("a first public name may be sent revealed only when the GM switches the disguise off", () => {
  const plan = planIdentity(copy(), { name: "Chest", keepName: true, disguised: false });
  expect(plan.edit).toEqual({ name: "Chest", disguised: false });
  expect(plan.startsDisguised).toBe(false);
});

test("renaming a disguised copy never reveals it, and a revealed one stays revealed", () => {
  expect(planIdentity(nick(), { name: "Crate", keepName: true }).edit).toEqual({ name: "Crate" });
  const revealed = nick({ publicIdentity: { disguised: false } });
  expect(planIdentity(revealed, { name: "Crate", keepName: true }).edit).toEqual({ name: "Crate" });
  expect(planIdentity(revealed, { name: "Crate", keepName: true }).after).toBe(false);
});

test("revealing keeps the nickname by default and returns to the creature name when asked", () => {
  const keep = planIdentity(nick(), { name: "Chest", keepName: true, disguised: false });
  expect(keep).toMatchObject({ edit: { disguised: false }, revealing: true, publicName: "Chest" });
  const drop = planIdentity(nick(), { name: "Chest", keepName: false });
  expect(drop).toMatchObject({ edit: { name: null }, revealing: true, publicName: "Mimic", showDisguise: false });
});

test("text typed before returning to the creature name is never sent", () => {
  expect(planIdentity(nick(), { name: "Crate", keepName: false }).edit).toEqual({ name: null });
  expect(planIdentity(copy(), { name: "Crate", keepName: false }).edit).toBeNull();
});

test("disguising again, and choosing what the server already has, send the minimum", () => {
  const revealed = nick({ publicIdentity: { disguised: false } });
  expect(planIdentity(revealed, { name: "Chest", keepName: true, disguised: true }).edit).toEqual({ disguised: true });
  expect(planIdentity(nick(), { name: "Chest", keepName: true, disguised: true }).edit).toBeNull();
});

test("a PC is never disguised", () => {
  const pc = copy({ role: "pc", displayName: "Bram", displayNameSource: "explicit" });
  const plan = planIdentity(pc, { name: "Bram the Bold", keepName: true, disguised: true });
  expect(plan).toMatchObject({ edit: { name: "Bram the Bold" }, showDisguise: false, after: false });
});

test("a reused copy disguised under its automatic name can be revealed", () => {
  const reused = copy({ publicIdentity: { disguised: true } });
  expect(planIdentity(reused, { name: "Mimic 3", keepName: true, disguised: false })).toMatchObject({
    edit: { disguised: false }, revealing: true,
  });
});

test("a first public name after a reveal starts with the plain token in the form too, and an icon picked for it is sent", () => {
  const revealed = copy({ publicIdentity: { disguised: false, icon: "tent" } });
  const basis = { entities: [revealed], lastCopyNumber: { [revealed.templateId]: 3 } };
  const art = (icon?: string) => {
    const { edit } = planIdentity(revealed, { name: "Crate", keepName: true, icon });
    const shown = previewIdentity(basis, revealed, edit);
    return shown?.visible && shown.identity.art;
  };
  expect(startingIcon(revealed)).toBeNull();
  expect(art()).toEqual({ kind: "token" });
  expect(planIdentity(revealed, { name: "Crate", keepName: true, icon: "tent" }).edit).toEqual({ name: "Crate", icon: "tent" });
  expect(art("tent")).toEqual({ kind: "icon", icon: "tent" });
  // One that is still disguised keeps its icon, so picking that one again changes nothing.
  const disguised = copy({ publicIdentity: { disguised: true, icon: "tent" } });
  expect(startingIcon(disguised)).toBe("tent");
  expect(planIdentity(disguised, { name: "Crate", keepName: true, icon: "tent" }).edit).toEqual({ name: "Crate" });
});

test("a draft treats the icon a revealed copy kept as the one it already has", () => {
  const kept = nick({ publicIdentity: { disguised: false, icon: "GiChest" } });
  expect(startingIcon(kept)).toBe("GiChest");
  // Disguising again with the kept icon chosen is no icon change. Another icon, or the plain token, is one.
  expect(settleDraft({ disguised: true, icon: "GiChest" }, kept)).toMatchObject({ disguised: true, icon: undefined });
  expect(settleDraft({ disguised: true, icon: "GiCrown" }, kept)).toMatchObject({ disguised: true, icon: "GiCrown" });
  expect(settleDraft({ disguised: true, icon: null }, kept)).toMatchObject({ disguised: true, icon: null });
  // While the copy stays revealed no icon choice waits for a later disguise.
  expect(settleDraft({ icon: "GiCrown" }, kept).icon).toBeUndefined();
  expect(withoutReverted({ disguised: true, icon: "GiChest" }, kept)).toMatchObject({ disguised: true, icon: undefined });
  expect(withoutReverted({ disguised: true, icon: null }, kept)).toMatchObject({ disguised: true, icon: null });
});

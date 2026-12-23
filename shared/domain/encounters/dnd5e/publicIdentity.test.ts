import { expect, test } from "vitest";
import { applyRosterChange } from "./combat/roster.js";
import type { RosterEdit } from "./combat/rosterRequest.js";
import type { RosterState } from "./combat/rosterTypes.js";
import type { DnD5eEntityDetails, DnD5eEntityState } from "./entity.js";
import { normalizeDnD5eEncounterState } from "./normalizeEncounterState.js";
import { disguisedDetails, editPublicIdentity, finalIdentities, playerIdentities, publicIdentities, resolvePublicIdentity, type IdentityProfile, type PublicIdentityEdit } from "./publicIdentity.js";
import { entity, state } from "./testSupport.js";
import { hpDisplayFor } from "./view.js";
import { mergeSettings } from "../settings.js";

const MIMIC = 7;
const WOLF = 8;
const SEREN = 9;
const profiles = new Map<number, IdentityProfile>([
  [MIMIC, { name: "Mimic", role: "creature" }],
  [WOLF, { name: "Wolf", role: "npc" }],
  [SEREN, { name: "Seren Vale", role: "pc" }],
]);
const template = { kind: "template" };
const token = { kind: "token" };

const change = (board: RosterState, edit: RosterEdit) => applyRosterChange(board, edit)!;
const add = (board: RosterState, templateId: number, member: Partial<DnD5eEntityState> = {}, inReserve = false) =>
  change(board, { type: "add", member: entity({ templateId, ...member }), name: profiles.get(templateId)!.name,
    partyMember: templateId === SEREN, inReserve });
const roster = (...templateIds: number[]) => templateIds.reduce((board, id) => add(board, id),
  normalizeDnD5eEncounterState(state(0, { phase: "setup", currentRound: 0 })));
const legacy = (...members: Partial<DnD5eEntityState>[]) => normalizeDnD5eEncounterState(state(members.length, {
  entityStates: members.map((member, instanceId) => entity({ instanceId, templateId: MIMIC, ...member })),
}));

/** Save one copy, then reopen the board from its stored JSON. */
function save(board: RosterState, instanceId: number, edit: PublicIdentityEdit): RosterState {
  const saved = editPublicIdentity(board, instanceId, edit, profiles);
  if (!saved) throw new Error("The edit was refused.");
  const entityStates = board.entityStates.map(member => member.instanceId === instanceId ? saved : member);
  return normalizeDnD5eEncounterState(JSON.parse(JSON.stringify({ ...board, entityStates })));
}
const shown = (board: RosterState, instanceId: number, using = profiles) =>
  publicIdentities(board.entityStates, using).get(instanceId);

test("Automatic copies keep their creature art and are numbered without counting hidden, reserve or disguised siblings", () => {
  let board = roster(WOLF, WOLF, WOLF, WOLF, WOLF);
  board = change(board, { type: "edit", instanceId: 0, hidden: true });
  board = change(board, { type: "park", memberIds: [2] });
  board = change(board, { type: "bury", instanceId: 4 });
  expect([...publicIdentities(board.entityStates, profiles)]).toEqual([
    [1, { name: "Wolf 1", disguised: false, art: template }],
    [3, { name: "Wolf 2", disguised: false, art: template }],
    [4, { name: "Wolf 3", disguised: false, art: template }],
  ]);
  board = save(board, 1, { name: "Shaggy dog" });
  expect(shown(board, 1)).toEqual({ name: "Shaggy dog", disguised: true, art: token });
  expect(shown(board, 3)?.name).toBe("Wolf 1");
  expect(shown(board, 4)?.name).toBe("Wolf 2");
});

test("A GM-only label or a renamed template leaves an automatic copy undisguised and never exposes the label", () => {
  let board = change(roster(MIMIC, MIMIC), { type: "edit", instanceId: 1, privateLabel: "West alcove" });
  const renamed = new Map(profiles).set(MIMIC, { name: "Greater Mimic", role: "creature" });
  expect(shown(board, 1, renamed)).toEqual({ name: "Greater Mimic 2", disguised: false, art: template });
  board = save(board, 1, { name: "Chest" });
  expect(board.entityStates[1].privateLabel).toBe("West alcove");
  expect(shown(board, 1, renamed)).toEqual({ name: "Chest", disguised: true, art: token });
});

test("A public name starts disguised even when it repeats the automatic or creature name", () => {
  const board = roster(MIMIC, MIMIC);
  expect(board.entityStates[1].displayName).toBe("Mimic 2");
  for (const name of ["Mimic 2", "Mimic"]) {
    expect(shown(save(board, 1, { name }), 1)).toEqual({ name, disguised: true, art: token });
  }
  // The current roster writers record the name and no identity choice.
  const added = add(roster(), MIMIC, { displayName: "Mimic" });
  expect(shown(added, 0)).toMatchObject({ disguised: true, art: token });
  const renamed = change(board, { type: "edit", instanceId: 1, displayName: "Mimic 2" });
  expect(shown(renamed, 1)).toMatchObject({ disguised: true, art: token });
});

test("Older names without provenance keep their numbering but stay protected until the GM reveals that copy", () => {
  const board = legacy({ displayName: "Mimic 1", hidden: true }, { displayName: "Mimic 2" }, { displayName: "Mimic 3" },
    { displayName: "Chest" }, { templateId: WOLF });
  expect([...publicIdentities(board.entityStates, profiles)]).toEqual([
    [1, { name: "Mimic 1", disguised: true, art: token }],
    [2, { name: "Mimic 2", disguised: true, art: token }],
    [3, { name: "Chest", disguised: true, art: token }],
    [4, { name: "Wolf", disguised: false, art: template }],
  ]);
  // Choosing art or revealing must not freeze a stored number that would betray the hidden copy.
  const decorated = save(board, 1, { icon: "chest" });
  expect(shown(decorated, 1)).toEqual({ name: "Mimic 1", disguised: true, art: { kind: "icon", icon: "chest" } });
  const revealed = save(decorated, 1, { disguised: false });
  expect(shown(revealed, 1)).toEqual({ name: "Mimic 1", disguised: false, art: template });
  expect(shown(revealed, 2)?.disguised).toBe(true);
});

test("Exact HP, damage and hiding then showing a disguised copy do not reveal it", () => {
  let board = save(roster(MIMIC), 0, { name: "Chest" });
  board = { ...board, settings: mergeSettings(board.settings, { visibility: { monsterHp: "exact" } }) };
  expect(hpDisplayFor({ userId: 2, isGm: false }, { role: "creature" }, board.settings)).toBe("exact");
  board.entityStates[0].currentHp = 0;
  board = change(board, { type: "edit", instanceId: 0, hidden: true });
  expect(shown(board, 0)).toBeUndefined();
  board = change(board, { type: "edit", instanceId: 0, hidden: false });
  expect(shown(board, 0)).toEqual({ name: "Chest", disguised: true, art: token });
});

test("Public art belongs to one copy, accepts any catalog key and clears back to the plain token", () => {
  let board = roster(MIMIC, MIMIC);
  board = save(save(board, 0, { name: "Chest", icon: "gi/any-later-key" }), 1, { name: "Crate" });
  expect(shown(board, 0)?.art).toEqual({ kind: "icon", icon: "gi/any-later-key" });
  expect(shown(board, 1)?.art).toEqual(token);
  board = save(board, 0, { name: "Trunk" });
  expect(shown(board, 0)).toMatchObject({ name: "Trunk", disguised: true, art: { kind: "icon" } });
  board = save(board, 0, { icon: null });
  expect(shown(board, 0)).toEqual({ name: "Trunk", disguised: true, art: token });
});

test("Both reveal choices survive reopening, and a dropped preview leaves the disguise saved", () => {
  const disguised = save(roster(MIMIC, MIMIC), 0, { name: "Chest", icon: "chest" });
  const before = structuredClone(disguised);
  expect(editPublicIdentity(disguised, 0, { disguised: false }, profiles)?.publicIdentity?.disguised).toBe(false);
  expect(editPublicIdentity(disguised, 0, { name: null }, profiles)?.displayName).toBe("Mimic 1");
  expect(disguised).toEqual(before);

  let nickname = save(disguised, 0, { disguised: false });
  nickname = change(nickname, { type: "edit", instanceId: 0, privateLabel: "Seen", affiliation: "neutral" });
  nickname = save(nickname, 0, { name: "Chompy" });
  expect(shown(nickname, 0)).toEqual({ name: "Chompy", disguised: false, art: template });
  expect(shown(save(nickname, 0, { disguised: true }), 0)?.art).toEqual({ kind: "icon", icon: "chest" });

  const automatic = save(nickname, 0, { name: null });
  expect(shown(automatic, 0)).toEqual({ name: "Mimic 1", disguised: false, art: template });
  // An earlier reveal and its art say nothing about a later disguise.
  for (const renamed of [save(automatic, 0, { name: "Barrel" }),
    change(automatic, { type: "edit", instanceId: 0, displayName: "Barrel" })]) {
    expect(shown(renamed, 0)).toEqual({ name: "Barrel", disguised: true, art: token });
  }
});

test("A lone copy returned to its automatic name stays unnumbered until a second copy arrives", () => {
  let board = save(save(roster(MIMIC), 0, { name: "Chest" }), 0, { name: null });
  expect(shown(board, 0)?.name).toBe("Mimic");
  board = add(board, MIMIC);
  expect(board.entityStates.map(member => member.displayName)).toEqual(["Mimic 1", "Mimic 2"]);
  expect([0, 1].map(id => shown(board, id)?.name)).toEqual(["Mimic 1", "Mimic 2"]);
});

test("An identity kept from before a reveal still describes what players knew then", () => {
  const board = save(roster(MIMIC), 0, { name: "Chest", icon: "chest" });
  const recorded = shown(board, 0)!;
  const revealed = editPublicIdentity(board, 0, { name: null }, profiles)!;
  board.entityStates[0].publicIdentity!.icon = "changed";
  expect(publicIdentities([revealed], profiles).get(0)).toEqual({ name: "Mimic", disguised: false, art: template });
  expect(JSON.parse(JSON.stringify(recorded))).toEqual({
    name: "Chest", disguised: true, art: { kind: "icon", icon: "chest" },
  });
});

test("PCs keep their usual presentation under a public name and cannot take a disguise", () => {
  const board = save(roster(SEREN), 0, { name: "The Stranger" });
  expect(shown(board, 0)).toEqual({ name: "The Stranger", disguised: false, art: template });
  expect(board.entityStates[0].publicIdentity).toBeUndefined();
  expect(editPublicIdentity(board, 0, { disguised: true }, profiles)).toBeNull();
  expect(editPublicIdentity(board, 0, { icon: "chest" }, profiles)).toBeNull();
});

test("A copy whose template cannot be read is protected, and edits that do not fit a copy are refused", () => {
  const board = roster(MIMIC);
  expect(shown(board, 0, new Map())).toEqual({ name: "Unknown", disguised: true, art: token });
  const refused: PublicIdentityEdit[] = [{ name: "  " }, { disguised: true }, { icon: "chest" }, { name: null, disguised: true },
    { name: "Chest", icon: " " }];
  for (const edit of refused) expect(editPublicIdentity(board, 0, edit, profiles)).toBeNull();
  expect(editPublicIdentity(board, 99, { name: "Chest" }, profiles)).toBeNull();
  expect(editPublicIdentity(board, 0, { name: "Chest" }, new Map())).toBeNull();
});

test("The replayed edit always carries all three saved fields, so clearing a disguise is recorded as clearing it", () => {
  const board = roster(MIMIC);
  expect(resolvePublicIdentity(board, 0, { name: "Chest", icon: "chest" }, profiles)).toEqual({ type: "identity", instanceId: 0,
    displayName: "Chest", displayNameSource: "explicit", publicIdentity: { disguised: true, icon: "chest" } });
  expect(resolvePublicIdentity(save(board, 0, { name: "Chest" }), 0, { name: null }, profiles)).toEqual({ type: "identity", instanceId: 0,
    displayName: null, displayNameSource: null, publicIdentity: null });
  expect(resolvePublicIdentity(board, 0, { name: " " }, profiles)).toBeNull();
});

test("A disguised creature's details keep only what the table rules need", () => {
  const details: DnD5eEntityDetails = {
    templateId: MIMIC, name: "Mimic", role: "creature", createdAt: "2026-01-01", ac: 12, hp: 58, hpFormula: "9d8 + 18", cr: "2",
    creatureType: "monstrosity", typeTags: ["shapechanger"], imageUrl: "/images/mimic.png", speeds: { walk: 15 },
    size: "Medium", alignment: "Neutral", source: "XMM", page: 217, imported: true, locallyEdited: false, controllerUserIds: [2],
    abilityScores: { str: 17, dex: 12, con: 15, int: 5, wis: 13, cha: 8 }, senses: ["Darkvision 60 ft."],
    traits: [{ name: "Adhesive", description: "The Mimic adheres" }], actions: [{ name: "Bite", description: "Mimic bite", actionType: "action" }],
  };
  const shown = disguisedDetails(details, "Chest");
  expect(shown).toMatchObject({ templateId: MIMIC, name: "Chest", ac: 12, controllerUserIds: [2] });
  expect(JSON.stringify(shown)).not.toMatch(/mimic|monstrosity|shapechanger|darkvision|adhesive|bite|XMM|217|58|9d8/i);
});

test("An ended fight reads what End recorded, and an older one never lets a later PC role lift a disguise", () => {
  const board = save(roster(MIMIC, MIMIC, SEREN), 0, { name: "Chest" });
  const now = new Map(profiles).set(MIMIC, { name: "Greater Mimic", role: "pc" });
  const ended = { ...board, phase: "ended" as const, finalIdentities: finalIdentities(board.entityStates, profiles) };
  expect(playerIdentities(ended, now)).toEqual(new Map(Object.entries(ended.finalIdentities).map(([id, identity]) => [Number(id), identity])));
  expect(ended.finalIdentities).toMatchObject({ 0: { name: "Chest", disguised: true, role: "creature" },
    1: { name: "Mimic", disguised: false, role: "creature" }, 2: { role: "pc" } });

  const older = { ...ended, finalIdentities: undefined };
  expect(playerIdentities(older, now).get(0)).toMatchObject({ name: "Chest", disguised: true, role: "npc" });
  expect(playerIdentities(older, now, () => "pc").get(0)).toMatchObject({ disguised: false, role: "pc" });
  const seated = { ...older, entityStates: older.entityStates.map(member => ({ ...member, pcCarryRevision: 1 })) };
  expect(playerIdentities(seated, now).get(0)).toMatchObject({ disguised: false, role: "pc" });
  // While the fight runs the template of the moment decides.
  expect(playerIdentities({ ...ended, phase: "running" }, now).get(0)).toMatchObject({ disguised: false, role: "pc" });
});

test("A copy disguised under its automatic name counts with the others in sight and keeps the disguise until revealed or renamed", () => {
  let board = add(add(add(roster(), MIMIC, { publicIdentity: { disguised: true, icon: "chest" }, hidden: true }), MIMIC,
    { publicIdentity: { disguised: true } }), MIMIC);
  expect(shown(board, 1)).toEqual({ name: "Mimic 1", disguised: true, art: token });
  expect(shown(board, 2)).toEqual({ name: "Mimic 2", disguised: false, art: template });
  board = change(board, { type: "edit", instanceId: 0, hidden: false });
  expect([0, 1, 2].map(id => shown(board, id)?.name)).toEqual(["Mimic 1", "Mimic 2", "Mimic 3"]);
  board = save(board, 1, { icon: "tent" });
  expect(shown(board, 1)).toEqual({ name: "Mimic 2", disguised: true, art: { kind: "icon", icon: "tent" } });
  expect(shown(save(board, 1, { name: "Crate" }), 1)).toMatchObject({ name: "Crate", disguised: true });
  expect(shown(save(board, 1, { disguised: false }), 1)).toEqual({ name: "Mimic 2", disguised: false, art: template });
  expect(shown(save(save(board, 1, { disguised: false }), 1, { name: "Crate" }), 1)).toMatchObject({ disguised: true });
});

test("Lifting a disguise from an automatic name keeps its icon for the Library alone: a first public name takes the plain token, and the way back to automatic forgets it", () => {
  const board = add(add(roster(), MIMIC, { publicIdentity: { disguised: true, icon: "tent" } }), MIMIC);
  const revealed = save(board, 0, { disguised: false });
  expect(shown(revealed, 0)).toEqual({ name: "Mimic 1", disguised: false, art: template });
  expect(revealed.entityStates[0].publicIdentity).toEqual({ disguised: false, icon: "tent" });
  expect(save(revealed, 0, { disguised: false })).toEqual(revealed);
  for (const named of [save(revealed, 0, { name: "Crate" }), change(revealed, { type: "edit", instanceId: 0, displayName: "Crate" })]) {
    expect(shown(named, 0)).toEqual({ name: "Crate", disguised: true, art: token });
    expect(named.entityStates[0].publicIdentity?.icon).toBeUndefined();
  }
  for (const from of [board, revealed]) expect(save(from, 0, { name: null }).entityStates[0].publicIdentity).toBeUndefined();
  expect(save(board, 1, { disguised: false }).entityStates[1].publicIdentity).toBeUndefined();
});

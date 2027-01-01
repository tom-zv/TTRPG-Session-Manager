import { fightId, previewHandler } from "../../Shared/damagePreviewFixture.js";
import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, expect, test, vi } from "vitest";
import type { DnD5eEntity, DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import { creatureRolls } from "shared/domain/encounters/dnd5e/combat/rollsNow.js";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { LiveEncounter } from "../LiveEncounterView.js";
import { actionLabel } from "./actionNumbers.js";
import { CreatureReader } from "./CreatureReader.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);

const campaign = testCampaign({ id: 1 });
const encounter = {
  id: 7, campaignId: 1, name: "Ford", system: "dnd5e", status: "active",
  description: "", location: "", difficulty: "", createdAt: "2026-11-01",
} as const;
const scout: DnD5eEntityDetails = {
  catalog: { revision: 2, roles: { kind: "manual", value: [{ role: "Artillery", evidence: "Long-range shots" }, { role: "Controller", evidence: "Hook pulls enemies" }] } },
  templateId: 100, name: "Scout", role: "creature", controllerUserIds: [2], controllerRevision: 3,
  createdAt: "2026-01-01", source: "homebrew", imported: false, locallyEdited: false, ac: 15, hp: 10,
  speeds: { walk: 30 }, size: "medium", alignment: "neutral",
  traits: [{ name: "Watchful", description: "The scout sees even in mist." }],
  resistances: [{ damageType: "cold", conditionNote: "while submerged" }],
  actions: [
    { actionType: "action", name: "Hook", description: "Melee Attack Roll: +7, reach 5 ft. Hit: 2d6 + 4. DC 15 Strength save." },
    { actionType: "legendary", name: "Slip", description: "Move ten feet." },
  ],
  abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
};
const socket = () => fakeSocket("/encounter");

afterEach(() => {
  resetFakeSockets();
  vi.restoreAllMocks();
});

function board(isGm = true, role: DnD5eEntityDetails["role"] = "creature", patch: Partial<DnD5eEntityDetails> = {}) {
  const snapshot = state(2, {
    id: 7, entityStates: [0, 1].map(instanceId => entity({
      instanceId, displayName: `Stranger ${instanceId}`, displayNameSource: "explicit",
      privateLabel: `Lookout ${instanceId}`, currentHp: 6, tempHp: 2,
      conditions: [{ name: "Prone", duration: null, startedOnRound: null }],
    })),
  });
  const userId = isGm ? 1 : 2;
  const width = 1440;
  installLayoutApis();
  installMatchMedia(width);
  server.use(
    previewHandler(() => snapshot.version),
    http.get("/api/users/me/preferences", () => json({ preferences: {} })),
    http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [{ ...encounter, id: snapshot.id }] })),
    http.post("/api/dnd5e/entities/batch", () => json({ entities: [{ ...scout, role, ...patch }] })),
    http.get(`/api/dnd5e/encounters/${snapshot.id}/history`, () => json({
      encounterId: snapshot.id, version: snapshot.version, phase: "running", runId: fightId, entries: [], nextCursor: null,
    })),
  );
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(snapshot) }));
  socket().autoAck("encounter:leave", () => ({ success: true }));
  socket().autoAck("encounter:request", () => ({ success: true }));
  renderWithProviders(
    <KeyboardShortcutsProvider>
      <LiveEncounter system="dnd5e" campaignId={1} encounterId={snapshot.id} isGm={isGm}
        playerBoard={isGm ? undefined : { details: encounter }} />
    </KeyboardShortcutsProvider>,
    { route: isGm ? `/encounter-manager/1/${snapshot.id}` : "/encounter-manager/1", campaigns: [campaign],
      user: testUser({ id: userId, isGm }) },
  );
  return userEvent.setup();
}

const inspector = () => within(screen.getByRole("complementary", { name: "Stat block" }));

test("1613 · reading a disguised copy and jumping through attacks preserves wording and sends no command", async () => {
  // Supply only the scroll host and destination geometry missing in jsdom.
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) {
    return this.getAttribute("aria-label") === "Combatant reader" ? 900 : 0;
  });
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(300);
  const user = board();
  const host = await screen.findByRole("region", { name: "Combatant reader" });
  const reader = within(host);
  await reader.findByText("Lookout 0");
  expect(host).toHaveTextContent("cold (while submerged)");
  expect(host).toHaveTextContent(/The scout sees even in mist\..*Hook\.\s*Use\s*Melee Attack Roll: \+7, reach 5 ft\. Hit: 2d6 \+ 4\. DC 15 Strength save\./);
  expect(reader.getByRole("row", { name: /^Save/ }).children).toHaveLength(7);
  const actions = reader.getByRole("heading", { name: "Actions" }).closest("section")!;
  const legendary = reader.getByRole("heading", { name: "Legendary Actions" }).closest("section")!;
  vi.spyOn(actions, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 250));
  vi.spyOn(legendary, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 120));
  await user.click(reader.getByRole("button", { name: "Actions" }));
  expect(host.scrollTop).toBe(250);
  for (const value of ["+7", "2d6 + 4", "DC 15"]) {
    const emphasis = reader.getByText(value, { selector: "strong" });
    await user.click(emphasis);
  }
  await user.selectOptions(reader.getByRole("combobox", { name: "More sections" }), "Legendary Actions");
  expect(host.scrollTop).toBe(370);
  await user.click(reader.getByRole("button", { name: "Stats" }));
  expect(host.scrollTop).toBe(0);
  expect(socket().emitsOf("encounter:request")).toEqual([]);
});

test("the player sees the disguised card on the same board without GM content", async () => {
  board(false);
  await screen.findByText(/Only the GM sees the details/);
  expect(inspector().getByText("Stranger 0")).toBeVisible();
  expect(inspector().queryByText(/Lookout|Watchful|Hook/)).toBeNull();
  expect(inspector().queryByRole("region", { name: "Combatant reader" })).toBeNull();
  expect(screen.queryByRole("button", { name: /^(Roll|Open Damage)/ })).toBeNull();
});

const rays: DnD5eEntityDetails["actions"] = [
  { actionType: "action", name: "Glare", description: "The scout casts {@spell Light} at DC 15.\n\n- Each creature in the area must make a DC 15 Dexterity saving throw, taking 7 (2d6) fire damage on a failed save, or half as much damage on a successful one." },
  { actionType: "action", name: "Jab", description: "Melee Attack Roll: +5, reach 5 ft.\n\nHit: 5 piercing damage." },
  { actionType: "action", name: "Flail", description: "Hit: 8 (1d10 + 3) slashing damage—plus 4 (1d8) Necrotic damage if the scout is Bloodied." },
];

test("each control stands on its own occurrence, and unread text and traits keep none", async () => {
  server.use(http.get("/api/dnd5e/spells", () => json({ spells: [] })));
  board(true, "creature", { actions: rays, traits: [{ name: "Heated", description: rays![1]!.description }] });
  const host = await screen.findByRole("region", { name: "Combatant reader" });
  const controls = await within(host).findAllByRole("button", { name: /^(Roll|Open Damage)/ });
  expect(controls.map(control => control.getAttribute("aria-label"))).toEqual([
    "Open Damage and mark who saved: Glare, DC 15",
    "Open Damage and mark who saved: Glare, 7 (2d6)",
    "Roll to hit: Jab, +5",
    "Roll and open Damage: Jab, 5",
  ]);
  expect(controls[0]!.closest("li")).not.toBeNull();
  expect(controls[1]!.closest("li")).toBe(controls[0]!.closest("li"));
  expect(controls[3]!.parentElement).toHaveTextContent(/^Hit: 5 piercing damage\.$/);
});

test("linked mentions open beside the controls, which keep their labels and damage, and a number inside a mention stays a control", async () => {
  const asked: unknown[] = [];
  server.use(http.post("/api/dnd5e/rules/resolve", async ({ request }) => {
    const { refs } = await request.json() as { refs: { kind: string; name: string; source: string }[] };
    asked.push(refs);
    return json({ results: refs.map(ref => ({ ref, rule: { ...ref, page: 1, body: "Crawling only." } })) });
  }));
  const fire = "{@rule Fire|XPHB|term|fire}";
  const user = board(true, "creature", { actions: [{ actionType: "action", name: "Jab", description:
    `{@rule Attack Roll|XPHB|term|Melee Attack Roll}: +5, reach 5 ft. {@rule Hit|XPHB|term|Hit:} 7 (1d8 + 3) ${fire} damage, and the target is {@condition prone|XPHB|Prone}. ` +
    "A creature escapes with a {@rule DC|XPHB|term|DC 12} Strength saving throw." }] });
  const host = within(await screen.findByRole("region", { name: "Combatant reader" }));
  const prone = await host.findByRole("button", { name: "Prone" });
  expect(host.getAllByRole("button", { name: /^(Roll|Open Damage)/ }).map(control => control.getAttribute("aria-label"))).toEqual([
    "Roll to hit: Jab, +5", "Roll and open Damage: Jab, 7 (1d8 + 3)",
  ]);
  expect(host.getByRole("button", { name: "fire" }).closest("[role=button]")).toBeNull();
  expect(host.getByRole("button", { name: "DC 12" })).toBeVisible();

  await user.click(prone);
  expect(await screen.findByRole("dialog", { name: "Prone" })).toHaveTextContent("Crawling only.");
  expect(host.getByRole("status", { name: "" })).toBeEmptyDOMElement();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog", { name: "Prone" })).toBeNull();
  expect(prone).toHaveFocus();
});

test("a number that stands in a mention is the control, and the mention is its words", async () => {
  const user = board(true, "creature", { actions: [{ actionType: "action", name: "Gaze", description:
    "Each creature makes a {@rule Saving Throw|XPHB|term|DC 15} Dexterity saving throw, taking 7 (2d6) fire damage on a failed save." }] });
  const host = within(await screen.findByRole("region", { name: "Combatant reader" }));
  const dc = await host.findByRole("button", { name: "Open Damage and mark who saved: Gaze, DC 15" });
  expect(dc.parentElement).toHaveTextContent("makes a DC 15 Dexterity saving throw");
  expect(host.queryByRole("button", { name: /^DC/ })).toBeNull();
  await user.click(dc);
});

test.each([["Fire Breath (Recharge 5-6)", "Fire Breath"], ["Roar (3/Day)", "Roar"], ["Claw (Bear Form)", "Claw (Bear Form)"]])(
  "%s is called %s", (printed, label) => expect(actionLabel(printed)).toBe(label));

test("a second roll of an attack shows the one before it, and nothing is sent", async () => {
  const die = vi.spyOn(Math, "random").mockReturnValue(0.99);
  const user = board(true, "creature", { actions: rays!.slice(1) });
  const bonus = await screen.findByRole("button", { name: "Roll to hit: Jab, +5" });
  await user.click(bonus);
  const strip = within(screen.getByRole("region", { name: "Combatant reader" })).getByRole("status", { name: "" });
  expect(strip).toHaveTextContent("Jab to hit · 25 (20 + 5) · natural 20");
  die.mockReturnValue(0);
  bonus.focus();
  await user.keyboard("{Enter}");
  expect(strip).toHaveTextContent("Jab to hit · 6 (1 + 5) · natural 1 · before that 25");
  expect(socket().emitsOf("encounter:request")).toEqual([]);
});

function readBlock(block: DnD5eEntity) {
  // The reader measures the region that scrolls it.
  // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role
  renderWithProviders(<div role="region" aria-label="Host"><CreatureReader entity={block} /></div>, { user: testUser() });
}

test("the reader adds an unprinted skill from its ability and keeps printed training under its original key", () => {
  const block = { ...scout, skills: { Acrobatics: "+5" }, abilityScores: { ...scout.abilityScores, dex: 14 } };
  const rolls = creatureRolls(block, [{ id: "aid", source: "Aid", rows: [
    { kind: "add", to: "check", only: { skills: ["stealth", "acrobatics"] }, amount: { count: 1, sides: 4 } },
  ] }]);
  readBlock({ ...entity(), ...block, rolls });
  expect(screen.getByText(/Acrobatics \+5 \+1d4/)).toBeInTheDocument();
  expect(screen.getByText(/Stealth \+2 \+1d4/)).toBeInTheDocument();
  expect(screen.queryByText(/Acrobatics \+2/)).toBeNull();
});

test("a reader that is not given the board's handler keeps the numbers as plain text", () => {
  readBlock({ ...entity(), ...scout, actions: rays!.slice(1) });
  expect(screen.getByText("+5", { selector: "strong" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^(Roll|Open Damage)/ })).toBeNull();
  expect(screen.queryByRole("status", { name: "" })).toBeNull();
});

test("a PC without a sheet shows board vitals and conditions without a stat block", async () => {
  // The GM inspector now opens an eligible PC's sheet by itself; with no sheet to read it falls back to this summary.
  server.use(http.get("/api/dnd5e/entities/:id/pc-sheet", () => HttpResponse.json({ error: "No sheet" }, { status: 404 })));
  board(true, "pc");
  const host = await screen.findByRole("dialog");
  await within(host).findByText("Lookout 0");
  expect(host).toHaveTextContent("6 / 10 +2 temp");
  expect(within(host).getByRole("button", { name: /Manage.*Prone/ })).toBeVisible();
  expect(host).not.toHaveTextContent(/Watchful|Hook|SAVE/);
});

test("tactical reasoning is available only from the GM reader and stays off initiative", async () => {
  const user = board();
  const toggle = await screen.findByRole("button", { name: "Artillery / Controller" });
  expect(inspector().getByRole("button", { name: "Artillery / Controller" })).toBe(toggle);
  expect(screen.getByText(/Hook pulls enemies/)).not.toBeVisible();
  await user.click(toggle);
  expect(screen.getByText(/Long-range shots/)).toBeVisible();
  expect(screen.getByText(/Hook pulls enemies/)).toBeVisible();
  await user.keyboard("{Escape}");
  expect(toggle).toHaveAttribute("aria-expanded", "false");
});

test("the reader shows the printed AC, speed and initiative, and keeps the running HP", async () => {
  const user = board(true, "creature", {
    printedDetails: { ac: "15 (17 with shield)", hp: "40", speed: "30 ft., fly 60 ft. (moth form only)", initiative: "+9", gear: "Longbow", cr: "10 (XP 2,950)" },
  });
  const host = await screen.findByRole("region", { name: "Combatant reader" });
  await user.click(await within(host).findByRole("button", { name: /^Armor Class \d+$/ }));
  expect(screen.getByText("Printed: 15 (17 with shield)")).toBeVisible();
  await user.click(within(host).getByRole("button", { name: "30 ft" }));
  expect(await screen.findByText("Printed · 30 ft., fly 60 ft. (moth form only)")).toBeVisible();
  expect(host).toHaveTextContent("Initiative +9");
  expect(host).toHaveTextContent(/HP 6 \/ \d+/);
  expect(host).toHaveTextContent("Hit Points: 40");
  expect(host).toHaveTextContent("Gear: Longbow");
  expect(host).toHaveTextContent("CR 10 (XP 2,950)");
});

test("a creature without a stored passive Perception shows none when something changes its checks", () => {
  // The server sends the empty column as null.
  const block = { ...scout, passivePerception: null as unknown as undefined };
  readBlock({ ...entity(), ...block, rolls: creatureRolls(block, [], 2) });
  expect(screen.getAllByText(/Exhaustion/).length).toBeGreaterThan(0);
  expect(screen.queryByText(/passive Perception/i)).not.toBeInTheDocument();
});

import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, expect, test, vi } from "vitest";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuildSave } from "shared/DTO/pcSheets/types.js";
import { PcSheetSocketEvents } from "shared/sockets/encounters/socketEvents.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { NERIS_IDS, legacyPc, nerisVoss, reprojectSheet } from "../testSupport/fixtures.js";
import { deferred } from "../testSupport/renderSheet.js";
import { PcSheetHost } from "./PcSheetHost.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);

const gm = testUser({ isGm: true });
const campaign = testCampaign();
const scope = { viewer: { userId: gm.id, isGm: true, campaignId: campaign.id }, isCurrent: () => true };

const warlock: PcCatalogOptionDetail = {
  id: 76, name: "Warlock", kind: "class", source: "XPHB", edition: "2024", origin: "imported",
  sections: [{ text: "A pact with a patron." }], metadata: { hitDie: { count: 1, faces: 8 } },
  references: [], choices: [],
};

function openHost(id: number) {
  return renderWithProviders(
    <PcSheetHost scope={scope} entityId={id} viewerRole="gm" tab="play" onTabChange={() => {}} onBuildClose={() => {}} />,
    { user: gm, campaigns: [campaign] },
  );
}

beforeEach(() => {
  installLayoutApis();
  installMatchMedia(1280);
  resetFakeSockets();
  fakeSocket("/encounter").autoAck(PcSheetSocketEvents.WATCH, () => ({ success: true }));
  server.use(
    http.get("/api/dnd5e/pc-options", ({ request }) => {
      const rows = new URL(request.url).searchParams.get("kind") === "class" ? [warlock] : [];
      return json({ rows, total: rows.length, limit: 25, offset: 0 });
    }),
    http.get(`/api/dnd5e/pc-options/${warlock.id}`, () => json(warlock)),
  );
});

test("a multiclass build previews proficiency and Pact Magic, then keeps local classes and adopts a remote background on conflict", async () => {
  const user = userEvent.setup();
  const initial = reprojectSheet(nerisVoss, { build: {
    ...nerisVoss.build,
    classes: [nerisVoss.build.classes[0]],
    spellSources: nerisVoss.build.spellSources.filter(source => source.classId !== NERIS_IDS.warlock),
    attacks: nerisVoss.build.attacks.filter(attack => attack.roll.kind !== "spell" || attack.roll.sourceId !== NERIS_IDS.warlockSource),
  } });
  const current = reprojectSheet(initial, {
    build: { ...initial.build, classes: [{ ...initial.build.classes[0], level: 5 }], background: { name: "Sailor" } },
    revisions: { ...initial.revisions, build: initial.revisions.build + 1 },
  });
  const path = `/api/dnd5e/entities/${initial.entity.templateId}/pc-sheet`;
  const saves: PcBuildSave[] = [];
  const reply = deferred<void>();
  let fresh = initial;
  server.use(
    http.get(path, () => json(fresh)),
    http.put(`${path}/build`, async ({ request }) => {
      saves.push(await request.json() as PcBuildSave);
      if (saves.length === 1) {
        await reply.promise;
        return json({ reason: "stale", message: "The build changed.", sheet: current }, 409);
      }
      return json(reprojectSheet(current, { build: saves[1].build, revisions: { ...current.revisions, build: current.revisions.build + 1 } }));
    }),
  );
  openHost(initial.entity.templateId);
  const form = within(await screen.findByRole("form", { name: "Edit build" }));
  await user.click(form.getByRole("button", { name: "Add class" }));
  const picker = within(screen.getByRole("dialog", { name: "Add class" }));
  await user.click(await picker.findByRole("button", { name: /^Warlock Class/ }));
  await user.click(await picker.findByRole("button", { name: "Select Warlock" }));
  const level = form.getByRole("spinbutton", { name: "Warlock level" });
  await user.clear(level);
  await user.type(level, "2");
  const preview = form.getByRole("region", { name: "Build preview" });
  expect(preview).toHaveTextContent("Level 6");
  expect(preview).toHaveTextContent("Proficiency bonus +3");
  expect(preview).toHaveTextContent(/Pact.*2 slots/);
  expect(preview).toHaveTextContent("Maximum HP 40");
  expect(form.queryByRole("spinbutton", { name: "Current XP" })).not.toBeInTheDocument();

  // A watch notification may flag a stale draft, but it must not compose a new draft from the server.
  fresh = current;
  act(() => fakeSocket("/encounter").serverEmit(PcSheetSocketEvents.CHANGED, { reason: "sheet" }));
  expect(await form.findByText(/server has a newer build/)).toBeVisible();
  expect(form.getByText("Sage")).toBeVisible();
  expect(level).toHaveValue(2);
  await user.click(form.getByRole("button", { name: "Save" }));
  try {
    await waitFor(() => expect(saves).toHaveLength(1));
    expect(form.getByRole("spinbutton", { name: "Warlock level" })).toBeDisabled();
    expect(saves[0]).toMatchObject({ expectedRevision: initial.revisions.build, build: { classes: [
      { origin: { name: "Wizard" }, level: 4 },
      { origin: { name: "Warlock", catalogId: warlock.id }, level: 2 },
    ] } });
  } finally {
    reply.resolve();
  }
  expect(await form.findByText(/Changed on both sides: Classes and levels/)).toBeVisible();
  expect(form.getByRole("spinbutton", { name: "Warlock level" })).toHaveValue(2);
  expect(form.getByText("Sailor")).toBeVisible();
  expect(saves).toHaveLength(1);

  await user.click(form.getByRole("button", { name: "Save" }));
  expect(await form.findByText("Build saved.")).toBeVisible();
  expect(saves[1]).toMatchObject({ expectedRevision: current.revisions.build, build: { background: { name: "Sailor" } } });
  expect(form.getByRole("button", { name: "Save" })).toBeDisabled();
});

test("an explicit legacy Arcana total survives editing another field until Derive is chosen", async () => {
  const user = userEvent.setup();
  let canonical = reprojectSheet(legacyPc, { entity: { ...legacyPc.entity, skills: { arcana: "+7" } } });
  const path = `/api/dnd5e/entities/${canonical.entity.templateId}/pc-sheet`;
  const saves: PcBuildSave[] = [];
  server.use(
    http.get(path, () => json(canonical)),
    http.put(`${path}/build`, async ({ request }) => {
      const change = await request.json() as PcBuildSave;
      saves.push(change);
      canonical = reprojectSheet(canonical, { build: change.build, revisions: { ...canonical.revisions, build: canonical.revisions.build + 1 } });
      return json(canonical);
    }),
  );
  openHost(canonical.entity.templateId);
  const form = within(await screen.findByRole("form", { name: "Edit build" }));
  await user.click(form.getByText("Skill overrides"));
  const arcana = within(form.getByRole("group", { name: "Arcana" }));
  expect(arcana.getByRole("textbox", { name: "Total override" })).toHaveValue("7");

  await user.type(form.getByRole("textbox", { name: "Progression notes" }), "Training soon.");
  await user.click(form.getByRole("button", { name: "Save" }));
  await form.findByText("Build saved.");
  expect(saves[0]?.build.skills.arcana?.totalOverride).toBe(7);
  await user.click(arcana.getByRole("button", { name: "Derive" }));
  expect(arcana.getByText("Derived total")).toBeVisible();
  await user.click(form.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(saves[1]?.build.skills.arcana?.totalOverride).toBeNull());
});

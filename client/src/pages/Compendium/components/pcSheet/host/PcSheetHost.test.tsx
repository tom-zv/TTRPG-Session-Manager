import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, expect, test, vi } from "vitest";
import type { PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import { PcSheetSocketEvents } from "shared/sockets/encounters/socketEvents.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { NERIS_IDS, nerisVoss, reprojectSheet } from "../testSupport/fixtures.js";
import { PcSheetHost } from "./PcSheetHost.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);

const campaign = testCampaign();
const gm = testUser({ isGm: true });
const scope = { viewer: { userId: gm.id, campaignId: campaign.id, isGm: true }, isCurrent: () => true };
const id = nerisVoss.entity.templateId;

beforeEach(() => {
  installLayoutApis();
  installMatchMedia(1280);
  resetFakeSockets();
  fakeSocket("/encounter").autoAck(PcSheetSocketEvents.WATCH, () => ({ success: true }));
});

test("two views show the same canonical counter and a stale spend reports conflict without resending", async () => {
  const full = reprojectSheet(nerisVoss, {
    play: { ...nerisVoss.play, spent: { ...nerisVoss.play.spent, [NERIS_IDS.magicalCunningPool]: 0 } },
  });
  const spent = reprojectSheet(nerisVoss, {
    revisions: { ...nerisVoss.revisions, play: nerisVoss.revisions.play + 1 },
  });
  const sent: PcSheetCommand[] = [];
  let release = () => {};
  const firstResponse = new Promise<void>(resolve => { release = resolve; });
  server.use(
    http.get("/api/dnd5e/spells", () => json({ spells: [] })),
    http.get(`/api/dnd5e/entities/${id}/pc-sheet`, () => json(sent.length === 0 ? full : spent)),
    http.post(`/api/dnd5e/entities/${id}/pc-sheet/commands`, async ({ request }) => {
      sent.push(await request.json() as PcSheetCommand);
      if (sent.length === 1) {
        await firstResponse;
        return json(spent);
      }
      return json({ reason: "resource", message: "Already spent elsewhere.", sheet: spent }, 409);
    }),
  );
  const host = <PcSheetHost scope={scope} entityId={id} viewerRole="gm" tab="play" onTabChange={() => {}} />;
  renderWithProviders(<><section aria-label="First view">{host}</section><section aria-label="Second view">{host}</section></>, {
    user: gm, campaigns: [campaign],
  });
  const counters = async (name: string) =>
    within(await within(screen.getByRole("region", { name })).findByRole("region", { name: "Limited uses" }));
  const first = await counters("First view");
  const second = await counters("Second view");
  const spend = { name: "Spend one Magical Cunning use (pip 1)" };
  const remaining = { name: "Magical Cunning remaining" };
  await waitFor(() => expect(first.getByRole("button", spend)).toBeEnabled());
  await waitFor(() => expect(second.getByRole("button", spend)).toBeEnabled());
  expect(first.getByRole("status", remaining)).toHaveTextContent("1 / 1");
  try {
    await userEvent.click(first.getByRole("button", spend));
    await waitFor(() => expect(sent).toHaveLength(1));
    await userEvent.click(second.getByRole("button", spend));
    expect(await second.findByText(/Already spent elsewhere/i)).toBeVisible();
    expect(second.getByRole("status", remaining)).toHaveTextContent("0 / 1");
  } finally {
    release();
  }
  await waitFor(() => expect(first.getByRole("status", remaining)).toHaveTextContent("0 / 1"));
  expect(sent).toEqual([
    expect.objectContaining({ kind: "spendPool", expected: { build: nerisVoss.revisions.build, play: nerisVoss.revisions.play } }),
    expect.objectContaining({ kind: "spendPool", expected: { build: nerisVoss.revisions.build, play: nerisVoss.revisions.play } }),
  ]);
});

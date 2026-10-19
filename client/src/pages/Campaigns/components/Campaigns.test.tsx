import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, describe, expect, test } from "vitest";
import type { CampaignDTO, CampaignMemberDTO, CampaignPartyMemberDTO } from "shared/DTO/campaigns/types.js";
import type { DnD5eEntitySummary } from "shared/domain/encounters/dnd5e/entity.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { Campaigns } from "./Campaigns.js";

const gm = testUser({ id: 1, username: "table-gm", isGm: true });
const ashes: CampaignDTO = { id: 11, name: "Ashes", description: "", memberCount: 1 };

const pc = (templateId: number, name: string): DnD5eEntitySummary => ({
  templateId, name, role: "pc", hp: 30, size: "medium", featuredNpc: false, source: "homebrew", imported: false, locallyEdited: false,
});
const SUMMARIES: DnD5eEntitySummary[] = [
  pc(100, "Bram"), pc(101, "Aria"), pc(102, "Cora"),
  { ...pc(103, "Mara"), role: "npc" },
];
const NAMES: Record<number, string> = { 100: "Bram", 101: "Aria", 102: "Cora" };
// Who runs each character: Bram's player is on the roster, Cora's is not, Aria has none.
const CONTROLLERS: Record<number, { userId: number; username: string }[]> = {
  100: [{ userId: 2, username: "bram-player" }],
  101: [],
  102: [{ userId: 3, username: "cora-player" }],
};

let roster: CampaignMemberDTO[];
let partyIds: number[];
let partyWrites: string[];

const partyBody = (): { party: CampaignPartyMemberDTO[] } => ({
  party: [...partyIds].sort((a, b) => NAMES[a].localeCompare(NAMES[b])).map(entityId => ({
    entityId,
    name: NAMES[entityId],
    controllers: CONTROLLERS[entityId].map(controller => ({ ...controller, member: roster.some(member => member.userId === controller.userId) })),
  })),
});

beforeEach(() => {
  roster = [{ userId: 2, username: "bram-player", addedAt: "2026-11-01T00:00:00.000Z" }];
  partyIds = [100, 102];
  partyWrites = [];
  server.use(
    http.get("/api/campaigns", () => json({ campaigns: [ashes] })),
    http.get("/api/users", () => json({ users: [] })),
    http.get("/api/campaigns/:id/members", () => json({ members: roster })),
    http.delete("/api/campaigns/:id/members/:userId", ({ params }) => {
      roster = roster.filter(member => member.userId !== Number(params.userId));
      return new Response(null, { status: 204 });
    }),
    http.get("/api/dnd5e/entities/summary", () => json({ entities: SUMMARIES })),
    http.get("/api/campaigns/:id/party", () => json(partyBody())),
    http.put("/api/campaigns/:id/party/:entityId", ({ params }) => {
      partyWrites.push(`PUT ${params.entityId}`);
      if (!partyIds.includes(Number(params.entityId))) partyIds.push(Number(params.entityId));
      return json(partyBody());
    }),
    http.delete("/api/campaigns/:id/party/:entityId", ({ params }) => {
      partyWrites.push(`DELETE ${params.entityId}`);
      partyIds = partyIds.filter(id => id !== Number(params.entityId));
      return new Response(null, { status: 204 });
    }),
  );
});

const party = () => within(screen.getByRole("region", { name: "Ashes party" }));
const players = () => within(screen.getByRole("region", { name: "Ashes players" }));
// Each character chip, without the last item, which holds the picker.
const partyNames = () => party().getAllByRole("listitem").filter(item => !within(item).queryByRole("combobox")).map(item => item.textContent);

describe("campaign party", () => {
  test("the party lists each character with who runs it, and changes apart from the roster", async () => {
    const user = userEvent.setup();
    renderWithProviders(<Campaigns />, { user: gm, campaigns: [ashes] });

    await waitFor(() => expect(partyNames()).toEqual(["BBrambram-player", "CCoracora-player (not a player here)"]));
    // Only player characters outside the party are offered.
    const picker = party().getByRole("combobox", { name: "Add character to the Ashes party" });
    await waitFor(() => expect(within(picker).getAllByRole("option").map(option => option.textContent)).toEqual(["Add character", "Aria"]));

    await user.selectOptions(picker, "Aria");
    await waitFor(() => expect(partyNames()).toEqual(["AAriano player", "BBrambram-player", "CCoracora-player (not a player here)"]));
    await user.click(party().getByRole("button", { name: "Remove Bram from the Ashes party" }));
    await waitFor(() => expect(partyNames()).toEqual(["AAriano player", "CCoracora-player (not a player here)"]));
    expect(partyWrites).toEqual(["PUT 101", "DELETE 100"]);
    // Bram's player is still on the roster.
    expect(players().getByText("bram-player")).toBeInTheDocument();

    // Removing that player leaves the party as it was.
    await user.click(players().getByRole("button", { name: "Remove bram-player from Ashes" }));
    await waitFor(() => expect(players().queryByText("bram-player")).not.toBeInTheDocument());
    expect(partyNames()).toEqual(["AAriano player", "CCoracora-player (not a player here)"]);
    expect(partyWrites).toEqual(["PUT 101", "DELETE 100"]);
  });
});

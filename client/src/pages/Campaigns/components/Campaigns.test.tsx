import { onlineManager } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http, HttpResponse, type JsonBodyType } from "msw";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { CampaignDTO, CampaignInvitationDTO, CampaignMemberDTO, CampaignPartyMemberDTO } from "shared/DTO/campaigns/types.js";
import type { PcPartyLevelGrant, PcPartyLevelRow } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntitySummary } from "shared/domain/encounters/dnd5e/entity.js";
import { WAITING_READ_MS } from "src/api/query/useCampaignQueries.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { MY_CHARACTER_KEYS } from "src/pages/Compendium/api/query/myCharacterKeys.js";
import { PC_SHEET_KEYS } from "src/pages/Compendium/api/query/pcSheetKeys.js";
import { Campaigns } from "./Campaigns.js";

const gm = testUser({ id: 1, username: "table-gm", isGm: true });
const ashes: CampaignDTO = { id: 11, name: "Ashes", description: "", driveUrl: null, archived: false, memberCount: 1 };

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
let invitations: CampaignInvitationDTO[];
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
  invitations = [];
  partyIds = [100, 102];
  partyWrites = [];
  server.use(
    http.get("/api/campaigns", () => json({ campaigns: [ashes] })),
    http.get("/api/users", () => json({ users: [] })),
    http.get("/api/campaigns/:id/members", () => json({ members: roster })),
    http.get("/api/campaigns/:id/invitations", () => json({ invitations })),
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
const expectParty = (expected: Record<string, string>) => {
  const chips = party().getAllByRole("listitem").filter(item => !within(item).queryByRole("combobox"));
  expect(chips).toHaveLength(Object.keys(expected).length);
  Object.entries(expected).forEach(([name, players], index) => {
    expect(within(chips[index]).getByText(name)).toBeInTheDocument();
    expect(within(chips[index]).getByText(players)).toBeInTheDocument();
  });
};

describe("resetting a player's password", () => {
  test("asks first, then shows the temporary password until the dialog closes", async () => {
    const user = userEvent.setup();
    const resets: string[] = [];
    server.use(http.post("/api/campaigns/:id/members/:userId/password-reset", ({ params }) => {
      resets.push(`${params.id}/${params.userId}`);
      return json({ temporaryPassword: "abcd-efgh-jkmn" });
    }));
    renderWithProviders(<Campaigns />, { user: gm, campaigns: [ashes] });
    const open = await screen.findByRole("button", { name: "Reset bram-player’s password" });

    await user.click(open);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(resets).toEqual([]);

    await user.click(open);
    await user.click(screen.getByRole("button", { name: "Reset password" }));
    expect(await screen.findByRole("status", { name: "Temporary password" })).toHaveTextContent("abcd-efgh-jkmn");
    expect(resets).toEqual(["11/2"]);

    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByText("abcd-efgh-jkmn")).toBeNull();
    await user.click(open);
    expect(screen.getByRole("button", { name: "Reset password" })).toBeInTheDocument();
  });
});

describe("inviting a player", () => {
  const invitation = (id: number): CampaignInvitationDTO =>
    ({ id, createdAt: `2026-12-0${id}T10:00:00.000Z`, expiresAt: `2026-12-1${id}T10:00:00.000Z` });
  const openOnes = () => screen.queryAllByRole("button", { name: /^Revoke the invitation/ });
  const answerCreate = (appUrl: string | null) => server.use(
    http.post("/api/campaigns/:id/invitations", () => {
      invitations = [invitation(2), ...invitations];
      return json({ invitation: invitation(2), code: "the-code", appUrl }, 201);
    }),
    http.delete("/api/campaigns/:id/invitations/:invitationId", ({ params }) => {
      invitations = invitations.filter(each => each.id !== Number(params.invitationId));
      return new Response(null, { status: 204 });
    }),
  );

  test("shows the link once with Copy, lists the open invitations and revokes one", async () => {
    const user = userEvent.setup();
    invitations = [invitation(1)];
    answerCreate("https://table.example.test");
    renderWithProviders(<Campaigns />, { user: gm, campaigns: [ashes] });
    await waitFor(() => expect(openOnes()).toHaveLength(1));
    const invite = screen.getByRole("button", { name: "Invite a player" });

    await user.click(invite);
    const link = "https://table.example.test/login#invitation=the-code";
    expect(await screen.findByRole("textbox", { name: "Invitation link" })).toHaveValue(link);
    expect(screen.queryByText(/opens only on this PC/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Copy" }));
    expect(await screen.findByText(/^Copied\./)).toBeInTheDocument();
    expect(await navigator.clipboard.readText()).toBe(link);
    await waitFor(() => expect(openOnes()).toHaveLength(2));

    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("textbox", { name: "Invitation link" })).toBeNull();
    await waitFor(() => expect(invite).toHaveFocus());

    await user.click(openOnes()[1]);
    await waitFor(() => expect(openOnes()).toHaveLength(1));
    expect(invitations.map(each => each.id)).toEqual([2]);
  });

  test("says so when the link opens only on this PC, and takes a revoked link away", async () => {
    const user = userEvent.setup();
    answerCreate(null);
    renderWithProviders(<Campaigns />, { user: gm, campaigns: [ashes] });
    await user.click(await screen.findByRole("button", { name: "Invite a player" }));

    expect(await screen.findByRole("textbox", { name: "Invitation link" }))
      .toHaveValue(`${window.location.origin}/login#invitation=the-code`);
    expect(screen.getByRole("alert")).toHaveTextContent(/opens only on this PC.*APP_PUBLIC_URL/);
    await waitFor(() => expect(openOnes()).toHaveLength(1));
    await user.click(openOnes()[0]);
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Invitation link" })).toBeNull());
    expect(screen.getByRole("button", { name: "Invite a player" })).toHaveFocus();
  });

  describe("while the new link is shown", () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
      let made = 1;
      server.use(
        http.post("/api/campaigns/:id/invitations", () => {
          made += 1;
          invitations = [invitation(made), ...invitations];
          return json({ invitation: invitation(made), code: `code-${made}`, appUrl: "https://table.example.test" }, 201);
        }),
        http.delete("/api/campaigns/:id/invitations/:invitationId", ({ params }) => {
          invitations = invitations.filter(each => each.id !== Number(params.invitationId));
          return new Response(null, { status: 204 });
        }),
      );
    });
    afterEach(() => {
      vi.useRealTimers();
      onlineManager.setOnline(true);
    });

    const poll = () => act(async () => { await vi.advanceTimersByTimeAsync(WAITING_READ_MS); });
    const invite = () => screen.getByRole("button", { name: "Invite a player" });
    const link = () => screen.queryByRole("textbox", { name: "Invitation link" });
    const showsCode = (code: string) =>
      waitFor(() => expect(link()).toHaveValue(`https://table.example.test/login#invitation=${code}`));
    const use = (id: number) => { invitations = invitations.filter(each => each.id !== id); };
    const renderPage = async () => {
      renderWithProviders(<Campaigns />, { route: "/campaigns", user: gm, campaigns: [ashes] });
      await screen.findByRole("button", { name: "Invite a player" });
      return userEvent.setup();
    };

    test("a used invitation takes its link away, and the GM can invite the next player at once", async () => {
      const user = await renderPage();
      await user.click(invite());
      await showsCode("code-2");
      expect(screen.getByRole("button", { name: "Copy" })).toHaveFocus();
      // Another GM's invitation shows that the poll was answered.
      invitations = [...invitations, invitation(1)];
      await poll();
      await waitFor(() => expect(openOnes()).toHaveLength(2));
      expect(link()).toBeInTheDocument();

      use(2);
      await poll();
      await waitFor(() => expect(link()).toBeNull());
      expect(openOnes()).toHaveLength(1);
      expect(invite()).toHaveFocus();

      await user.click(invite());
      await showsCode("code-3");
    });

    test("a link used before the list was read again goes once that read answers", async () => {
      const user = await renderPage();
      const next = Promise.withResolvers<void>();
      server.use(http.get("/api/campaigns/:id/invitations", async () => {
        await next.promise;
        return json({ invitations });
      }));
      await user.click(invite());
      await showsCode("code-2");

      use(2);
      await act(async () => { next.resolve(); });
      await waitFor(() => expect(link()).toBeNull());
      expect(invite()).toBeEnabled();
    });

    test("a read from before the invitation, a failed one and a paused one leave the link", async () => {
      const early = Promise.withResolvers<void>();
      server.use(
        http.get("/api/campaigns/:id/invitations", async () => {
          await early.promise;
          return json({ invitations: [] });
        }, { once: true }),
        http.get("/api/campaigns/:id/invitations", () => apiError(500, "The list is away")),
      );
      const user = await renderPage();
      await user.click(invite());
      await showsCode("code-2");
      await act(async () => { early.resolve(); });
      expect(await screen.findByText("The list is away")).toBeInTheDocument();
      expect(link()).toBeInTheDocument();

      server.use(http.get("/api/campaigns/:id/invitations", () => json({ invitations })));
      await poll();
      await waitFor(() => expect(openOnes()).toHaveLength(1));

      use(2);
      act(() => onlineManager.setOnline(false));
      await poll();
      expect(link()).toBeInTheDocument();
      act(() => onlineManager.setOnline(true));
      await waitFor(() => expect(link()).toBeNull());
    });

    test("the link going leaves focus where the GM moved it", async () => {
      const user = await renderPage();
      await user.click(invite());
      await showsCode("code-2");
      const elsewhere = screen.getByRole("button", { name: "Reset bram-player’s password" });
      act(() => elsewhere.focus());
      use(2);
      await poll();
      await waitFor(() => expect(link()).toBeNull());
      expect(elsewhere).toHaveFocus();

      await user.click(invite());
      await showsCode("code-3");
      await user.click(document.body);
      use(3);
      await poll();
      await waitFor(() => expect(link()).toBeNull());
      expect(document.body).toHaveFocus();
    });

    test("revoking an older invitation does not bring focus back when the link goes later", async () => {
      invitations = [invitation(1)];
      const user = await renderPage();
      await user.click(invite());
      await showsCode("code-2");
      await waitFor(() => expect(openOnes()).toHaveLength(2));
      await user.click(openOnes()[1]);
      await waitFor(() => expect(openOnes()).toHaveLength(1));
      expect(link()).toBeInTheDocument();

      use(2);
      await poll();
      await waitFor(() => expect(link()).toBeNull());
      expect(document.body).toHaveFocus();
    });

    test("a late answer to revoking the last link leaves the next one", async () => {
      const user = await renderPage();
      const gate = Promise.withResolvers<void>();
      server.use(http.delete("/api/campaigns/:id/invitations/:invitationId", async ({ params }) => {
        use(Number(params.invitationId));
        await gate.promise;
        return new Response(null, { status: 204 });
      }));
      await user.click(invite());
      await showsCode("code-2");
      await waitFor(() => expect(openOnes()).toHaveLength(1));
      await user.click(openOnes()[0]);
      await poll();
      await waitFor(() => expect(link()).toBeNull());
      await user.click(invite());
      await showsCode("code-3");

      await act(async () => { gate.resolve(); });
      // Revoke works again once the answer has been handled.
      await waitFor(() => expect(openOnes()[0]).toBeEnabled());
      await showsCode("code-3");
    });
  });

  test("an archived campaign offers none", async () => {
    server.use(http.get("/api/campaigns", () => json({ campaigns: [{ ...ashes, archived: true }] })));
    renderWithProviders(<Campaigns />, { user: gm, campaigns: [ashes] });
    await screen.findByText("bram-player");
    expect(screen.queryByRole("button", { name: "Invite a player" })).toBeNull();
  });
});

describe("campaign party", () => {
  test("the party lists each character with who runs it, and changes apart from the roster", async () => {
    const user = userEvent.setup();
    renderWithProviders(<Campaigns />, { user: gm, campaigns: [ashes] });

    await waitFor(() => expectParty({ Bram: "bram-player", Cora: "cora-player (not a player here)" }));
    // Only player characters outside the party are offered.
    const picker = party().getByRole("combobox", { name: "Add character to the party of Ashes" });
    await waitFor(() => expect(within(picker).getAllByRole("option").map(option => option.textContent)).toEqual(["Add character", "Aria"]));

    await user.selectOptions(picker, "Aria");
    await waitFor(() => expectParty({ Aria: "no player", Bram: "bram-player", Cora: "cora-player (not a player here)" }));
    await user.click(party().getByRole("button", { name: "Remove Bram from the party of Ashes" }));
    await waitFor(() => expectParty({ Aria: "no player", Cora: "cora-player (not a player here)" }));
    expect(partyWrites).toEqual(["PUT 101", "DELETE 100"]);
    // Bram's player is still on the roster.
    expect(players().getByText("bram-player")).toBeInTheDocument();

    // Removing that player leaves the party as it was.
    await user.click(players().getByRole("button", { name: "Remove bram-player from Ashes" }));
    await waitFor(() => expect(players().queryByText("bram-player")).not.toBeInTheDocument());
    expectParty({ Aria: "no player", Cora: "cora-player (not a player here)" });
    expect(partyWrites).toEqual(["PUT 101", "DELETE 100"]);
  });
});

describe("who plays a party character", () => {
  const accounts = [
    { id: 2, username: "bram-player", isGm: false },
    { id: 3, username: "cora-player", isGm: false },
    { id: 4, username: "dax-player", isGm: false },
  ];
  let assigned: number[];
  let writes: number[][];
  const bramParty = () => ({ party: [{
    entityId: 100, name: "Bram",
    controllers: accounts.filter(user => assigned.includes(user.id)).map(user => ({
      userId: user.id, username: user.username, member: roster.some(member => member.userId === user.id),
    })),
  }] });

  beforeEach(() => {
    assigned = [];
    writes = [];
    server.use(
      http.get("/api/users", () => json({ users: [gm, ...accounts] })),
      http.get("/api/campaigns/:id/party", () => json(bramParty())),
      http.put("/api/dnd5e/entities/100/controllers", async ({ request }) => {
        const { userIds } = await request.json() as { userIds: number[] };
        writes.push(userIds);
        assigned = userIds;
        return json({ controllerUserIds: assigned, controllerRevision: writes.length });
      }),
    );
  });

  const openChoice = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(await party().findByRole("button", { name: /Played by .*Bram/ }));
    const dialog = within(screen.getByRole("dialog", { name: /Bram/ }));
    const picker = dialog.getByRole("combobox", { name: "Played by" });
    await waitFor(() => expect(picker).toBeEnabled());
    return { dialog, picker, save: dialog.getByRole("button", { name: "Save" }) };
  };

  test("assigning and clearing a non-member refreshes both campaigns, even across a slow first read, without changing membership", async () => {
    const user = userEvent.setup();
    const mist = { ...ashes, id: 12, name: "Mist" };
    let release = () => {};
    const held = new Promise<void>(resolve => { release = resolve; });
    server.use(
      http.get("/api/campaigns", () => json({ campaigns: [ashes, mist] })),
      http.get("/api/campaigns/12/party", async () => {
        const first = bramParty();
        await held;
        return json(first);
      }, { once: true }),
    );
    const { queryClient } = renderWithProviders(<Campaigns />, { user: gm, campaigns: [ashes, mist] });
    const characters = MY_CHARACTER_KEYS.list(3, ashes.id);
    queryClient.setQueryData(characters, []);
    const other = within(await screen.findByRole("region", { name: "Mist party" }));

    const { dialog, picker, save } = await openChoice(user);
    expect(dialog.getByText(/every campaign and encounter/)).toBeInTheDocument();
    expect(within(picker).queryByRole("option", { name: gm.username })).toBeNull();
    await user.selectOptions(picker, "cora-player");
    await user.click(save);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    release();
    const warning = "cora-player (not a player here)";
    expect(await other.findByText(warning)).toBeInTheDocument();
    expect(await party().findByText(warning)).toBeInTheDocument();
    expect(queryClient.getQueryState(characters)?.isInvalidated).toBe(true);
    expect(players().queryByRole("button", { name: "Remove cora-player from Ashes" })).toBeNull();

    const clear = await openChoice(user);
    await user.selectOptions(clear.picker, "GM only");
    await user.click(clear.save);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await other.findByText("no player")).toBeInTheDocument();
    expect(await party().findByText("no player")).toBeInTheDocument();
    expect(writes).toEqual([[3], []]);
  });

  test("a shared PC keeps all players on cancel or refusal, and keeping just the first player names everyone else before saving", async () => {
    const user = userEvent.setup();
    assigned = [2, 3, 4];
    renderWithProviders(<Campaigns />, { user: gm, campaigns: [ashes] });
    const saved = "bram-player, cora-player (not a player here), dax-player (not a player here)";
    expect(await screen.findByText(saved)).toBeInTheDocument();
    const first = await openChoice(user);
    expect(first.save).toBeDisabled();
    await user.selectOptions(first.picker, "GM only");
    expect(first.dialog.getByRole("status")).toHaveTextContent("bram-player, cora-player, dax-player");
    await user.click(first.dialog.getByRole("button", { name: "Cancel" }));
    expect(writes).toEqual([]);
    expect(party().getByText(saved)).toBeInTheDocument();

    const { dialog, picker, save } = await openChoice(user);
    expect(save).toBeDisabled();
    await user.selectOptions(picker, "bram-player");
    expect(dialog.getByRole("status")).toHaveTextContent("cora-player, dax-player");
    expect(dialog.getByRole("status")).not.toHaveTextContent("bram-player");
    server.use(http.put("/api/dnd5e/entities/100/controllers", () => apiError(409, "Assignment refused."), { once: true }));
    await user.click(save);
    expect(await dialog.findByRole("alert")).toHaveTextContent("Assignment refused.");
    await waitFor(() => expect(save).toBeEnabled());
    expect(dialog.getByText(/Currently played by/)).toHaveTextContent(saved);
    await user.click(save);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await party().findByText("bram-player")).toBeInTheDocument();
    expect(writes).toEqual([[2]]);
  });

  test("the warning follows players added before opening and the saved replacement after a lost reply", async () => {
    const user = userEvent.setup();
    assigned = [2];
    renderWithProviders(<Campaigns />, { user: gm, campaigns: [ashes] });
    await screen.findByRole("button", { name: /Played by bram-player\./ });
    assigned = [2, 4];
    const { dialog, picker, save } = await openChoice(user);
    await user.selectOptions(picker, "cora-player");
    expect(dialog.getByRole("status")).toHaveTextContent("bram-player, dax-player");

    server.use(http.put("/api/dnd5e/entities/100/controllers", async ({ request }) => {
      assigned = (await request.json() as { userIds: number[] }).userIds;
      return HttpResponse.error();
    }, { once: true }));
    await user.click(save);
    await dialog.findByRole("alert");
    await waitFor(() => expect(dialog.getByText(/Currently played by/)).toHaveTextContent("cora-player (not a player here)"));
    expect(dialog.getByRole("alert")).toBeInTheDocument();
    expect(save).toBeDisabled();
    await user.selectOptions(picker, "bram-player");
    expect(dialog.getByRole("status")).toHaveTextContent("cora-player");
    expect(save).toBeEnabled();
  });

  test("a failed opening read cannot offer to overwrite players based on the old party", async () => {
    const user = userEvent.setup();
    assigned = [2];
    renderWithProviders(<Campaigns />, { user: gm, campaigns: [ashes] });
    const open = await screen.findByRole("button", { name: /Played by .*Bram/ });
    server.use(http.get("/api/campaigns/11/party", () => apiError(500, "Party unavailable.")));
    await user.click(open);
    const dialog = within(screen.getByRole("dialog"));
    expect(await dialog.findByRole("alert")).toHaveTextContent("Party unavailable.");
    expect(dialog.getByRole("combobox", { name: "Played by" })).toBeDisabled();
    expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();
    await user.keyboard("{Escape}");
    expect(open).toHaveFocus();
    expect(writes).toEqual([]);
  });
});

describe("archive and Drive link", () => {
  let campaigns: CampaignDTO[];
  let writes: { method: string; path: string; body?: JsonBodyType }[];

  beforeEach(() => {
    campaigns = [ashes];
    writes = [];
    const setArchived = (id: number, archived: boolean) => {
      campaigns = campaigns.map(campaign => campaign.id === id ? { ...campaign, archived } : campaign);
      return json({ campaign: campaigns.find(campaign => campaign.id === id)! });
    };
    server.use(
      http.get("/api/campaigns", () => json({ campaigns })),
      http.post("/api/campaigns/:id/archive", ({ params, request }) => {
        writes.push({ method: "POST", path: new URL(request.url).pathname });
        return setArchived(Number(params.id), true);
      }),
      http.post("/api/campaigns/:id/restore", ({ params, request }) => {
        writes.push({ method: "POST", path: new URL(request.url).pathname });
        return setArchived(Number(params.id), false);
      }),
      http.patch("/api/campaigns/:id", async ({ params, request }) => {
        const body = await request.json() as { driveUrl?: string | null };
        writes.push({ method: "PATCH", path: new URL(request.url).pathname, body });
        campaigns = campaigns.map(campaign => campaign.id === Number(params.id) ? { ...campaign, driveUrl: body.driveUrl ?? null } : campaign);
        return json({ campaign: campaigns[0] });
      }),
    );
  });

  test("archiving asks first, moves the campaign to Archived read-only, and Restore brings it back", async () => {
    const user = userEvent.setup();
    renderWithProviders(<Campaigns />, { user: gm, campaigns: [ashes] });

    await user.click(await screen.findByRole("button", { name: "Archive Ashes" }));
    const dialog = screen.getByRole("dialog", { name: "Archive Ashes?" });
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(writes).toEqual([]);

    await user.click(screen.getByRole("button", { name: "Archive Ashes" }));
    await user.click(within(screen.getByRole("dialog", { name: "Archive Ashes?" })).getByRole("button", { name: "Archive campaign" }));
    const archived = within(await screen.findByRole("region", { name: "Archived" }));
    expect(writes).toEqual([{ method: "POST", path: "/api/campaigns/11/archive" }]);
    // Its roster and party are still listed, without controls to change them.
    expect(await within(archived.getByRole("region", { name: "Ashes players" })).findByText("bram-player")).toBeInTheDocument();
    expect(await within(archived.getByRole("region", { name: "Ashes party" })).findByText("Bram")).toBeInTheDocument();
    expect(archived.queryByRole("button", { name: /Played by/ })).not.toBeInTheDocument();
    expect(archived.queryByRole("button", { name: /Remove/ })).not.toBeInTheDocument();
    expect(archived.queryByRole("combobox")).not.toBeInTheDocument();
    expect(archived.queryByRole("button", { name: "Edit Ashes" })).not.toBeInTheDocument();

    await user.click(archived.getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Archived" })).not.toBeInTheDocument());
    expect(writes.at(-1)).toEqual({ method: "POST", path: "/api/campaigns/11/restore" });
    expect(screen.getByRole("button", { name: "Archive Ashes" })).toBeInTheDocument();
  });

  test("the Drive folder link is checked before saving, kept as entered, shown on the card and cleared when emptied", async () => {
    const user = userEvent.setup();
    const link = "https://drive.google.com/drive/folders/1Synthetic?usp=sharing";
    renderWithProviders(<Campaigns />, { user: gm, campaigns: [ashes] });

    await user.click(await screen.findByRole("button", { name: "Edit Ashes" }));
    const field = screen.getByRole("textbox", { name: "Drive folder link" });
    await user.type(field, "https://docs.google.com/document/d/1Abc");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByRole("alert")).toHaveTextContent("The link must be on drive.google.com");
    expect(field).toBeInvalid();
    expect(writes).toEqual([]);

    await user.clear(field);
    await user.type(field, link);
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("link", { name: "Drive folder" })).toHaveAttribute("href", link);
    expect(writes).toEqual([{ method: "PATCH", path: "/api/campaigns/11", body: { name: "Ashes", description: "", driveUrl: link } }]);

    await user.click(screen.getByRole("button", { name: "Edit Ashes" }));
    await user.clear(screen.getByRole("textbox", { name: "Drive folder link" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("link", { name: "Drive folder" })).not.toBeInTheDocument());
    expect(writes.at(-1)?.body).toEqual({ name: "Ashes", description: "", driveUrl: null });
  });
});

describe("level party up", () => {
  const row = (entityId: number, name: string, level: number, availableLevel = level): PcPartyLevelRow => ({
    entityId, name, players: [`${name.toLowerCase()}-player`], level, availableLevel, advancement: "milestone",
  });
  let levels: PcPartyLevelRow[];
  let reads: number;
  let grants: PcPartyLevelGrant[];
  let answerGrant: (grant: PcPartyLevelGrant) => Promise<Response> | Response;

  /** Raises each granted row's available level, as the server does. */
  const applyGrant = (grant: PcPartyLevelGrant) => {
    levels = levels.map(entry => {
      const sent = grant.grants.find(item => item.entityId === entry.entityId);
      return sent ? { ...entry, availableLevel: Math.max(entry.availableLevel, sent.toLevel) } : entry;
    });
    return json({ party: levels });
  };

  beforeEach(() => {
    // Bram has walked every level granted; Cora has one granted level to walk; Dax is at the maximum.
    levels = [row(100, "Bram", 2), row(102, "Cora", 2, 3), row(104, "Dax", 20)];
    reads = 0;
    grants = [];
    answerGrant = applyGrant;
    server.use(
      http.get("/api/dnd5e/party-levels", () => {
        reads += 1;
        return json({ party: levels });
      }),
      http.post("/api/dnd5e/party-levels", async ({ request }) => {
        const grant = await request.json() as PcPartyLevelGrant;
        grants.push(grant);
        return answerGrant(grant);
      }),
    );
  });

  const openDialog = async (user: ReturnType<typeof userEvent.setup>) => {
    await screen.findByRole("region", { name: "Ashes party" });
    await user.click(await party().findByRole("button", { name: "Level party up" }));
    return within(screen.getByRole("dialog", { name: "Level up the party of Ashes" }));
  };
  const rowsOf = async (dialog: ReturnType<typeof within>) =>
    (await dialog.findAllByRole("row")).slice(1).map((item: HTMLElement) => [within(item).getByRole("rowheader"), ...within(item).getAllByRole("cell")].map(cell => cell.textContent));

  test("opening reads the levels, Confirm grants the levels shown, and the dialog then shows the answer", async () => {
    const user = userEvent.setup();
    renderWithProviders(<Campaigns />, { user: gm, campaigns: [ashes] });

    let dialog = await openDialog(user);
    expect(await rowsOf(dialog)).toEqual([
      ["Bram", "bram-player", "2 → 3"],
      ["Cora", "cora-player", "2 → 4, 1 level not walked yet"],
      ["Dax", "dax-player", "20 (maximum)"],
    ]);
    expect(reads).toBe(1);

    await user.click(dialog.getByRole("button", { name: "Grant levels" }));
    expect(await dialog.findByRole("status")).toHaveTextContent("Levels granted");
    expect(grants).toEqual([{ grants: [{ entityId: 100, toLevel: 3 }, { entityId: 102, toLevel: 4 }] }]);
    expect(await rowsOf(dialog)).toEqual([
      ["Bram", "bram-player", "2 → 4, 1 level not walked yet"],
      ["Cora", "cora-player", "2 → 5, 2 levels not walked yet"],
      ["Dax", "dax-player", "20 (maximum)"],
    ]);

    // A second Confirm sends what is shown now.
    await user.click(dialog.getByRole("button", { name: "Grant levels" }));
    await waitFor(() => expect(grants).toHaveLength(2));
    expect(grants[1]).toEqual({ grants: [{ entityId: 100, toLevel: 4 }, { entityId: 102, toLevel: 5 }] });

    // Levels change in other browsers: opening again reads again.
    await user.click(dialog.getByRole("button", { name: "Done" }));
    levels = levels.map(entry => entry.entityId === 100 ? { ...entry, level: 4 } : entry);
    dialog = await openDialog(user);
    await waitFor(() => expect(reads).toBe(2));
    expect((await rowsOf(dialog))[0]).toEqual(["Bram", "bram-player", "4 → 5"]);
  });

  test("a double activation of Confirm sends one request", async () => {
    const user = userEvent.setup();
    let release = () => {};
    answerGrant = grant => new Promise(resolve => { release = () => resolve(applyGrant(grant)); });
    renderWithProviders(<Campaigns />, { user: gm, campaigns: [ashes] });

    const dialog = await openDialog(user);
    await rowsOf(dialog);
    await user.dblClick(dialog.getByRole("button", { name: "Grant levels" }));
    await waitFor(() => expect(grants).toHaveLength(1));
    release();
    expect(await dialog.findByRole("status")).toHaveTextContent("Levels granted");
    expect(grants).toHaveLength(1);
  });

  test("a refused party grant names the server's reasons and keeps the offer", async () => {
    const user = userEvent.setup();
    answerGrant = () => json({ message: "Invalid party level grant.", details: [
      { path: "grants.0", message: "Bram is no longer in the party." },
      { path: "grants.1", message: "Cora is already level 20." },
    ] }, 400);
    renderWithProviders(<Campaigns />, { user: gm, campaigns: [ashes] });
    const dialog = await openDialog(user);
    const before = await rowsOf(dialog);
    await user.click(dialog.getByRole("button", { name: "Grant levels" }));
    const error = await dialog.findByRole("alert");
    expect(error).toHaveTextContent("Bram is no longer in the party.");
    expect(error).toHaveTextContent("Cora is already level 20.");
    // The levels were read again and came back unchanged.
    expect(reads).toBe(2);
    expect(await rowsOf(dialog)).toEqual(before);
  });

  test("a failed grant keeps the dialog open with the message and its rows, reads the levels again and sends nothing else", async () => {
    const user = userEvent.setup();
    answerGrant = () => apiError(500, "The party could not be levelled.");
    renderWithProviders(<Campaigns />, { user: gm, campaigns: [ashes] });

    const dialog = await openDialog(user);
    const before = await rowsOf(dialog);
    await user.click(dialog.getByRole("button", { name: "Grant levels" }));
    expect(await dialog.findByRole("alert")).toHaveTextContent("The party could not be levelled.");
    expect(screen.getByRole("dialog", { name: "Level up the party of Ashes" })).toBeInTheDocument();
    expect(await rowsOf(dialog)).toEqual(before);
    expect(grants).toHaveLength(1);
    // The reconciliation read, since a failure can follow committed grants.
    expect(reads).toBe(2);
  });

  test("a grant that fails after granting Bram offers only what is still missing, and reads the requested sheets again", async () => {
    const user = userEvent.setup();
    // The server grants one character at a time: Bram's commits, then Cora's hits a revision conflict.
    // The levels are read again after that, held until released.
    let releaseRead = () => {};
    answerGrant = grant => {
      void applyGrant({ grants: grant.grants.slice(0, 1) });
      const held = new Promise<void>(resolve => { releaseRead = resolve; });
      server.use(http.get("/api/dnd5e/party-levels", async () => {
        reads += 1;
        await held;
        return json({ party: levels });
      }));
      return apiError(409, "Cora's sheet changed meanwhile.");
    };
    const { queryClient } = renderWithProviders(<Campaigns />, { user: gm, campaigns: [ashes] });
    const viewer = { userId: gm.id, isGm: true, campaignId: ashes.id };
    queryClient.setQueryData(PC_SHEET_KEYS.detail(viewer, 100), { entityId: 100 });
    queryClient.setQueryData(PC_SHEET_KEYS.detail(viewer, 102), { entityId: 102 });

    const dialog = await openDialog(user);
    await rowsOf(dialog);
    await user.click(dialog.getByRole("button", { name: "Grant levels" }));
    await waitFor(() => expect(reads).toBe(2));
    // Until that read answers, the earlier offer (Bram to level 3) cannot be sent again.
    await user.click(dialog.getByRole("button", { name: "Grant levels" }));
    expect(grants).toHaveLength(1);
    releaseRead();
    expect(await dialog.findByRole("alert")).toHaveTextContent("Cora's sheet changed meanwhile.");
    expect(await rowsOf(dialog)).toEqual([
      ["Bram", "bram-player", "2 → 4, 1 level not walked yet"],
      ["Cora", "cora-player", "2 → 4, 1 level not walked yet"],
      ["Dax", "dax-player", "20 (maximum)"],
    ]);
    expect(grants).toHaveLength(1);
    expect([100, 102].map(id => queryClient.getQueryState(PC_SHEET_KEYS.detail(viewer, id))?.isInvalidated)).toEqual([true, true]);

    // A retry sends Bram's next level, never the level 3 already granted.
    answerGrant = applyGrant;
    await user.click(dialog.getByRole("button", { name: "Grant levels" }));
    expect(await dialog.findByRole("status")).toHaveTextContent("Levels granted");
    expect(grants[1]).toEqual({ grants: [{ entityId: 100, toLevel: 4 }, { entityId: 102, toLevel: 4 }] });
  });

  test("a grant whose answer is lost offline offers nothing until the levels are read again after reconnecting", async () => {
    const user = userEvent.setup();
    // Bram's grant commits, then the connection drops before the answer arrives.
    let releaseRead = () => {};
    answerGrant = grant => {
      void applyGrant({ grants: grant.grants.slice(0, 1) });
      const held = new Promise<void>(resolve => { releaseRead = resolve; });
      server.use(http.get("/api/dnd5e/party-levels", async () => {
        reads += 1;
        await held;
        return json({ party: levels });
      }));
      onlineManager.setOnline(false);
      return HttpResponse.error();
    };
    renderWithProviders(<Campaigns />, { user: gm, campaigns: [ashes] });
    try {
      const dialog = await openDialog(user);
      await rowsOf(dialog);
      await user.click(dialog.getByRole("button", { name: "Grant levels" }));

      // Offline, the read of the levels waits: the earlier offer is not shown and cannot be sent.
      await waitFor(() => expect(dialog.queryByRole("table", { name: "Party levels" })).not.toBeInTheDocument());
      expect(dialog.getByRole("button", { name: "Grant levels" })).toBeDisabled();
      await user.click(dialog.getByRole("button", { name: "Grant levels" }));
      expect(reads).toBe(1);

      // Back online, the read starts and is held: still nothing to send.
      act(() => onlineManager.setOnline(true));
      await waitFor(() => expect(reads).toBe(2));
      expect(dialog.queryByRole("table", { name: "Party levels" })).not.toBeInTheDocument();
      await user.click(dialog.getByRole("button", { name: "Grant levels" }));
      expect(grants).toHaveLength(1);

      releaseRead();
      expect(await rowsOf(dialog)).toEqual([
        ["Bram", "bram-player", "2 → 4, 1 level not walked yet"],
        ["Cora", "cora-player", "2 → 4, 1 level not walked yet"],
        ["Dax", "dax-player", "20 (maximum)"],
      ]);
      expect(dialog.getByRole("alert")).toBeInTheDocument();
      expect(grants).toHaveLength(1);

      // A retry sends what the current read offers.
      answerGrant = applyGrant;
      await user.click(dialog.getByRole("button", { name: "Grant levels" }));
      expect(await dialog.findByRole("status")).toHaveTextContent("Levels granted");
      expect(grants[1]).toEqual({ grants: [{ entityId: 100, toLevel: 4 }, { entityId: 102, toLevel: 4 }] });
    } finally {
      act(() => onlineManager.setOnline(true));
    }
  });

  test("when the read after a failed grant also fails, no earlier offer can be sent again", async () => {
    const user = userEvent.setup();
    // Both grants commit, then the server's final read fails; so does the next read of the levels.
    answerGrant = grant => {
      void applyGrant(grant);
      server.use(http.get("/api/dnd5e/party-levels", () => {
        reads += 1;
        return apiError(500, "The levels could not be read.");
      }));
      return apiError(500, "The party could not be levelled.");
    };
    renderWithProviders(<Campaigns />, { user: gm, campaigns: [ashes] });

    const dialog = await openDialog(user);
    await rowsOf(dialog);
    await user.click(dialog.getByRole("button", { name: "Grant levels" }));
    await waitFor(() => expect(dialog.getAllByRole("alert").map(alert => alert.textContent)).toEqual([
      "The levels could not be read.", "The party could not be levelled.",
    ]));
    expect(dialog.queryByRole("table", { name: "Party levels" })).not.toBeInTheDocument();
    expect(dialog.getByRole("button", { name: "Grant levels" })).toBeDisabled();
    await user.click(dialog.getByRole("button", { name: "Grant levels" }));
    expect(grants).toHaveLength(1);
    expect(reads).toBe(2);
  });

  test("a party all at level 20 cannot be granted, and an empty party says why the button is disabled", async () => {
    const user = userEvent.setup();
    levels = [row(100, "Bram", 20), row(102, "Cora", 19, 20)];
    renderWithProviders(<Campaigns />, { user: gm, campaigns: [ashes] });

    const dialog = await openDialog(user);
    expect(await rowsOf(dialog)).toEqual([
      ["Bram", "bram-player", "20 (maximum)"],
      ["Cora", "cora-player", "19 → 20 (maximum), 1 level not walked yet"],
    ]);
    expect(dialog.getByRole("button", { name: "Grant levels" })).toBeDisabled();
    await user.click(dialog.getByRole("button", { name: "Cancel" }));

    await user.click(party().getByRole("button", { name: "Remove Bram from the party of Ashes" }));
    await waitFor(() => {
      expect(party().queryByRole("button", { name: "Remove Bram from the party of Ashes" })).not.toBeInTheDocument();
      expect(party().getByRole("button", { name: "Remove Cora from the party of Ashes" })).toBeEnabled();
    });
    await user.click(party().getByRole("button", { name: "Remove Cora from the party of Ashes" }));
    const button = await party().findByRole("button", { name: "Level party up" });
    await waitFor(() => expect(button).toBeDisabled());
    expect(button).toHaveAccessibleDescription("Add a character to the party first.");
    expect(grants).toEqual([]);
  });

  test("an archived campaign shows no Level party up", async () => {
    server.use(http.get("/api/campaigns", () => json({ campaigns: [{ ...ashes, archived: true }] })));
    renderWithProviders(<Campaigns />, { user: gm, campaigns: [ashes] });

    expect(await within(await screen.findByRole("region", { name: "Ashes party" })).findByText("Bram")).toBeInTheDocument();
    expect(party().queryByRole("button", { name: "Level party up" })).not.toBeInTheDocument();
  });
});

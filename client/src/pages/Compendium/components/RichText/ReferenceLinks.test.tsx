import { useRef, useState } from "react";
import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, describe, expect, test } from "vitest";
import type { RuleDefinition, RuleResolveRequest } from "shared/DTO/dnd5eLibrary/types.js";
import type { PcCatalogOptionDetail, PcCatalogOptionSummary } from "shared/DTO/pcCatalog/types.js";
import type { EntityIdentity, EntityResolveRequest, OptionResolveRequest } from "shared/domain/dnd5e/references.js";
import type { User } from "src/api/types.js";
import { useCampaignSelection } from "src/app/contexts/CampaignSelectionContext.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { ReferenceVisit } from "../../hooks/ReferenceVisit.js";
import { useItemViewer } from "../../hooks/useItemViewer.js";
import { patchFor, SheetEditContext, type SheetEditApi } from "../sheetEditor/SheetEditContext.js";
import { LiveSourceText } from "../sheetEditor/live/LiveSourceText.js";
import { OptionPreview } from "../pcSheet/features/OptionLibrary.js";
import { PlayerDetails } from "src/pages/EncounterManager/components/dnd5e/Shared/DnD5eEntityCard/DnD5eEntityCard.js";
import { EntityEntrySections } from "src/pages/EncounterManager/components/dnd5e/Shared/DnD5eEntityCard/DnD5eEntityCardSections.js";
import type { DnD5eEntity, DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import { LinkedText } from "./LinkedText.js";

// Mentions of options, creatures and conditions in rich text: what the `{` menu writes, and what a
// GM and a player see for a record they can or cannot open.

const gm = testUser({ id: 1, isGm: true });
const player = testUser({ id: 2, username: "ann", isGm: false });

const option = (id: number, name: string, patch: Partial<PcCatalogOptionSummary> = {}): PcCatalogOptionSummary =>
  ({ id, kind: "class", name, source: "RUNE", origin: "homebrew", ...patch });
const runeguard = option(5, "Runeguard");

const owlbear: EntityIdentity = { templateId: 9, name: "Owlbear", role: "creature", size: "large", source: "MM" };

/** Answers as the server does for a viewer who may see only these records, and keeps which creatures each request asked. */
function serve({ options = [], creatures = [] }: { options?: PcCatalogOptionSummary[]; creatures?: EntityIdentity[] }) {
  const asked: string[][] = [];
  const fits = (name: string, wanted: string) => name.toLowerCase() === wanted.trim().toLowerCase();
  server.use(
    http.post("/api/dnd5e/pc-options/resolve", async ({ request }) => {
      const { refs } = await request.json() as OptionResolveRequest;
      return json({ results: refs.map(ref => ({ ref, option: options.find(entry => fits(entry.name, ref.name)) ?? null })) });
    }),
    http.get("/api/dnd5e/pc-options", ({ request }) => {
      const q = new URL(request.url).searchParams.get("q")?.toLowerCase() ?? "";
      const rows = options.filter(entry => entry.name.toLowerCase().includes(q));
      return json({ rows, total: rows.length, limit: 50, offset: 0 });
    }),
    http.get("/api/dnd5e/pc-options/:id", ({ params }) => {
      const found = options.find(entry => entry.id === Number(params.id));
      const detail: PcCatalogOptionDetail | undefined = found
        && { ...found, sections: [{ text: "Carves wards into {@item Shield|PHB|steel}." }], metadata: {}, choices: [], references: [] };
      return detail ? json(detail) : apiError(404, "Option not found");
    }),
    http.post("/api/dnd5e/entities/resolve", async ({ request }) => {
      const { refs } = await request.json() as EntityResolveRequest;
      asked.push(refs.map(ref => [ref.name, ref.source].filter(Boolean).join("|")));
      return json({ results: refs.map(ref => {
        const fitting = creatures.filter(entry => fits(entry.name, ref.name) && (!ref.source || fits(entry.source, ref.source)));
        return { ref: { ...ref }, entity: fitting.length === 1 ? { ...fitting[0] } : null };
      }) });
    }),
  );
  return asked;
}

const render = (ui: React.ReactElement, user: User) => renderWithProviders(ui, { user, campaigns: [testCampaign()], route: "/notes" });

beforeEach(() => {
  installMatchMedia(390, { pointer: "coarse" });
  installLayoutApis();
});

describe("Mentions in text", () => {
  test("a tap on an option opens its preview inside the dialog that holds the text", async () => {
    const user = userEvent.setup();
    serve({ options: [runeguard] });
    render(<Dialog isOpen onClose={() => undefined} title="Feat"><LinkedText text="Needs {@option runeguard|RUNE|class|the guard}." /></Dialog>, player);

    const dialog = within(screen.getByRole("dialog", { name: "Feat" }));
    await user.pointer({ keys: "[TouchA]", target: await dialog.findByRole("button", { name: "the guard" }) });
    const preview = within(await dialog.findByRole("dialog", { name: "Runeguard" }));
    // Inside a preview a mention is its text, so previews never nest.
    expect(await preview.findByText("Carves wards into steel.")).toBeVisible();
    expect(preview.getByRole("link", { name: "Open in Compendium" })).toHaveAttribute("href", expect.stringContaining("option=5"));
    await user.click(preview.getByRole("button", { name: "Close option preview" }));
    await waitFor(() => expect(dialog.queryByRole("dialog", { name: "Runeguard" })).not.toBeInTheDocument());
  });

  test("an option page links the mentions in its sections, lists, prerequisite and manual choices", async () => {
    serve({ options: [runeguard] });
    const mention = (display: string) => `{@option Runeguard|RUNE|class|${display}}`;
    render(<OptionPreview detail={{
      ...option(6, "Rune Adept"), prerequisiteText: `Be a ${mention("guard")}`, metadata: {}, references: [],
      sections: [{ title: "Oath", text: `Swear to a ${mention("warden")}.` }, { text: `- Follow the ${mention("keeper")}.` }],
      choices: [{ kind: "manual", key: "m", label: "Mentor", text: `Name a ${mention("mentor")}.` }],
    }} />, player);
    for (const name of ["guard", "warden", "mentor"]) expect(await screen.findByRole("button", { name })).toBeVisible();
    expect(within(screen.getAllByRole("listitem")[0]).getByRole("button", { name: "keeper" })).toBeVisible();
  });

  test("a class's preview gives its hit die once, as a fact, and its provenance after the description", () => {
    const { container } = render(<OptionPreview detail={{
      ...option(5, "Runeguard"), metadata: { hitDie: { count: 1, faces: 10 } }, references: [],
      sections: [{ text: "Carves wards into steel." }], choices: [],
    }} />, player);
    expect(container.textContent?.match(/d10/g)).toHaveLength(1);
    const text = container.textContent ?? "";
    expect(text.indexOf("Carves wards")).toBeLessThan(text.indexOf("Made in the app"));
  });

  test("a player sees only the authored text for an option and a creature they cannot see", async () => {
    serve({ options: [option(6, "Wizard")], creatures: [owlbear] });
    const { container } = render(
      <p><LinkedText text="Ask {@option Runeguard|RUNE|class|the order} about {@creature Vex the Hidden|HB|the stranger}, the {@creature Owlbear|MM} or a {@option Wizard}." /></p>,
      player,
    );
    // The records they can see are links, so both lookups have answered.
    expect(await screen.findByRole("button", { name: "Owlbear" })).toBeVisible();
    expect(await screen.findByRole("button", { name: "Wizard" })).toBeVisible();
    expect(container).toHaveTextContent("Ask the order about the stranger, the Owlbear or a Wizard.");
    expect(screen.getAllByRole("button")).toHaveLength(2);
    expect(container.innerHTML).not.toMatch(/Runeguard|Vex/);
  });

  test("a GM is told that a mention links to nothing", async () => {
    serve({});
    render(<p><LinkedText text="Ask {@option Runeguard|RUNE|class|the order}." /></p>, gm);
    expect(await screen.findByTitle(/No single option here fits "Runeguard"/)).toHaveTextContent("the order");
  });

  test("a creature name that two visible creatures share links to neither without a source", async () => {
    serve({ creatures: [owlbear, { ...owlbear, templateId: 10, source: "HB" }] });
    render(<p><LinkedText text="An {@creature Owlbear} or an {@creature Owlbear|HB|elder owlbear}." /></p>, player);
    expect(await screen.findByRole("button", { name: "elder owlbear" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Owlbear" })).not.toBeInTheDocument();
  });

  test("a page asks once for all the creatures it names, and never for the list of creatures", async () => {
    const lists: string[] = [];
    server.use(http.get("/api/dnd5e/entities/summary", ({ request }) => { lists.push(request.url); return json({ entities: [] }); }));
    const asked = serve({ creatures: [owlbear] });
    const text = "Two {@creature Owlbear|MM|owlbears} and an {@creature owlbear|mm|Owlbear}.\n\n| Roll | Beast |\n| --- | --- |\n| 1 | {@creature Bat|MM} |";
    const page = render(<LinkedText block text={text} />, player);
    expect(await screen.findByRole("button", { name: "owlbears" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Owlbear" })).toBeVisible();
    expect(asked).toEqual([["Bat|MM", "owlbear|mm"]]);
    page.unmount();

    render(<LinkedText block text="No creature here, only {@condition prone}." />, player);
    expect(await screen.findByRole("button", { name: "prone" })).toBeVisible();
    expect(asked).toHaveLength(1);
    expect(lists).toEqual([]);
  });

  test("on a new visit a creature is words until the fresh answer, and a link no more once hidden", async () => {
    const text = <LinkedText text="An {@creature Owlbear|MM}." />;
    serve({ creatures: [owlbear] });
    const page = render(<ReferenceVisit value="first">{text}</ReferenceVisit>, player);
    expect(await screen.findByRole("button", { name: "Owlbear" })).toBeVisible();

    let answer = () => {};
    const answered = new Promise<void>(resolve => { answer = resolve; });
    server.use(http.post("/api/dnd5e/entities/resolve", async ({ request }) => {
      const { refs } = await request.json() as EntityResolveRequest;
      await answered;
      return json({ results: refs.map(ref => ({ ref: { ...ref }, entity: null })) });
    }));
    page.rerender(<ReferenceVisit value="second">{text}</ReferenceVisit>);
    expect(screen.queryByRole("button", { name: "Owlbear" })).not.toBeInTheDocument();
    await act(async () => { answer(); await answered; });
    expect(page.container).toHaveTextContent("An Owlbear.");
    expect(screen.queryByRole("button", { name: "Owlbear" })).not.toBeInTheDocument();
  });

  test("an answer that arrives after a campaign switch links nothing", async () => {
    const kobold: EntityIdentity = { ...owlbear, templateId: 10, name: "Kobold" };
    const answers = new Map<string | null, (visible: EntityIdentity[]) => void>();
    server.use(http.post("/api/dnd5e/entities/resolve", async ({ request }) => {
      const { refs } = await request.json() as EntityResolveRequest;
      const visible = await new Promise<EntityIdentity[]>(resolve => {
        answers.set(new URL(request.url).searchParams.get("campaignId"), resolve);
      });
      return json({ results: refs.map(ref => ({ ref: { ...ref }, entity: visible.find(entry => entry.name === ref.name) ?? null })) });
    }));
    const text = <LinkedText text="An {@creature Owlbear|MM} and a {@creature Kobold|MM}." />;
    const Switcher = () => {
      const { select } = useCampaignSelection();
      return <>{text}<button type="button" onClick={() => select(7)}>To Ashes</button><button type="button" onClick={() => select(8)}>To Brine</button></>;
    };
    const user = userEvent.setup();
    renderWithProviders(<Switcher />, { user: player, campaigns: [testCampaign({ id: 7, name: "Ashes" }), testCampaign({ id: 8, name: "Brine" })], route: "/notes" });
    await user.click(await screen.findByRole("button", { name: "To Ashes" }));
    await waitFor(() => expect([...answers.keys()]).toEqual(["7"]));
    await user.click(screen.getByRole("button", { name: "To Brine" }));
    await waitFor(() => expect([...answers.keys()]).toEqual(["7", "8"]));
    // Ashes answers first, so its answer has landed when Brine's shows.
    answers.get("7")!([owlbear, kobold]);
    answers.get("8")!([kobold]);
    expect(await screen.findByRole("button", { name: "Kobold" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Owlbear" })).not.toBeInTheDocument();
  });

  test("Retry keeps the focus of a creature preview, also when it fails again, and leaves it to Close", async () => {
    const user = userEvent.setup();
    serve({ creatures: [owlbear] });
    const reads: Array<(answer: ReturnType<typeof json>) => void> = [];
    server.use(http.get("/api/dnd5e/entities/9", () => apiError(503, "Creatures are away")));
    render(<LinkedText text="An {@creature Owlbear|MM}." />, player);
    (await screen.findByRole("button", { name: "Owlbear" })).focus();
    await user.keyboard("{Enter}");
    const retry = await screen.findByRole("button", { name: "Retry creature" });
    retry.focus();
    server.use(http.get("/api/dnd5e/entities/9", () => new Promise<ReturnType<typeof json>>(resolve => { reads.push(resolve); })));

    await user.keyboard("{Enter}");
    await waitFor(() => expect(reads).toHaveLength(1));
    expect(retry).toHaveFocus();
    expect(retry).toHaveAttribute("aria-disabled", "true");
    await user.keyboard("{Enter}");
    expect(reads).toHaveLength(1);
    reads[0]!(apiError(503, "Still away"));
    expect(await screen.findByText("Still away")).toBeVisible();
    expect(retry).toHaveFocus();

    await user.keyboard("{Enter}");
    await waitFor(() => expect(reads).toHaveLength(2));
    reads[1]!(json({ entity: {
      ...owlbear, createdAt: "", imported: true, locallyEdited: false, ac: 13, hp: 59, speeds: { walk: 40 }, alignment: "unaligned",
      abilityScores: { str: 20, dex: 12, con: 17, int: 3, wis: 12, cha: 7 },
    } }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Retry creature" })).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Close creature preview" })).toHaveFocus();
  });

  test("a condition opens its reminder", async () => {
    const user = userEvent.setup();
    render(<p><LinkedText text="The target is {@condition prone}." /></p>, player);
    await user.click(await screen.findByRole("button", { name: "prone" }));
    expect(await screen.findByRole("dialog", { name: "Prone" })).toHaveTextContent(/crawl/);
  });
});

const dodge: RuleDefinition = {
  kind: "action", name: "Dodge", source: "XPHB", detail: "1 action", page: 366, body: "Attackers have Disadvantage.\n\n- See {@spell Light|XPHB}.",
};
const prone: RuleDefinition = { kind: "condition", name: "Prone", source: "XPHB", page: 373, body: "Your only movement options are crawling." };

/** Answers as the server does with these rules stored, and keeps what each request asked. */
function serveRules(rules: RuleDefinition[]) {
  const asked: string[][] = [];
  server.use(http.post("/api/dnd5e/rules/resolve", async ({ request }) => {
    const { refs } = await request.json() as RuleResolveRequest;
    asked.push(refs.map(ref => [ref.kind, ref.name, ref.source].join("|")));
    return json({ results: refs.map(ref => ({
      ref, rule: rules.find(rule => rule.kind === ref.kind && rule.name.toLowerCase() === ref.name.toLowerCase()) ?? null,
    })) });
  }));
  return asked;
}

describe("Printed rules", () => {
  test("one request serves every mention, and a tap opens the whole rule with its book and page", async () => {
    const user = userEvent.setup();
    const asked = serveRules([dodge, prone]);
    render(<LinkedText block text={"Take the {@rule Dodge|XPHB|action} action; {@rule dodge|XPHB|action|dodging} helps.\n\n| a |\n| {@condition prone|XPHB|Prone} |"} />, player);

    await user.pointer({ keys: "[TouchA]", target: await screen.findByRole("button", { name: "dodging" }) });
    const preview = within(await screen.findByRole("dialog", { name: "Dodge" }));
    expect(preview.getByText("Action (1 action)")).toBeVisible();
    expect(preview.getByText("XPHB, page 366")).toBeVisible();
    expect(preview.getByRole("listitem")).toHaveTextContent("See Light.");
    expect(preview.getAllByRole("button")).toHaveLength(1); // its close button: no mention nests
    expect(preview.queryByRole("link")).not.toBeInTheDocument();
    expect(asked).toEqual([["action|dodge|XPHB", "condition|prone|XPHB"]]);

    await user.click(screen.getByRole("button", { name: "Prone" }));
    const condition = await screen.findByRole("dialog", { name: "Prone" });
    expect(condition).toHaveTextContent("Your only movement options are crawling.");
    expect(condition).toHaveTextContent("XPHB, page 373");
  });

  test("Escape returns focus to the mention", async () => {
    const user = userEvent.setup();
    serveRules([dodge]);
    render(<LinkedText text="Take {@rule Dodge|XPHB|action}." />, player);
    const mention = await screen.findByRole("button", { name: "Dodge" });
    mention.focus();
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("button", { name: "Close rule preview" })).toHaveFocus();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(mention).toHaveFocus();
  });

  test("without a stored rule a condition keeps its reminder and any other mention is its words, for a GM too", async () => {
    const user = userEvent.setup();
    const asked = serveRules([]);
    const { container } = render(<p><LinkedText text="{@rule Dodge|XPHB|action|Dodges} while {@condition prone|XPHB|Prone}." /></p>, gm);
    await waitFor(() => expect(asked).toHaveLength(1));
    await user.click(await screen.findByRole("button", { name: "Prone" }));
    expect(await screen.findByRole("dialog", { name: "Prone" })).toHaveTextContent(/crawl/);
    expect(screen.queryByRole("button", { name: "Dodges" })).not.toBeInTheDocument();
    expect(container.querySelector("[title]")).toBeNull();
  });

  test("a failed lookup says so in the preview, and Retry loads the rule", async () => {
    const user = userEvent.setup();
    server.use(http.post("/api/dnd5e/rules/resolve", () => apiError(503, "Rules are away")));
    render(<LinkedText text="{@rule Dodge|XPHB|action} or {@condition prone|XPHB}" />, player);
    await user.click(await screen.findByRole("button", { name: "Dodge" }, { timeout: 4000 }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Rules are away");
    // The preview stays open while a slow second try runs.
    let answer = () => {};
    const answered = new Promise<void>(resolve => { answer = resolve; });
    server.use(http.post("/api/dnd5e/rules/resolve", async () => {
      await answered;
      return json({ results: [dodge, prone].map(rule => ({ ref: { kind: rule.kind, name: rule.name, source: rule.source }, rule })) });
    }));
    await user.click(screen.getByRole("button", { name: "Retry rule" }));
    const preview = within(screen.getByRole("dialog", { name: "Dodge" }));
    expect(await preview.findByText("Loading…")).toBeVisible();
    const retry = preview.getByRole("button", { name: "Retry rule" });
    expect(retry).toHaveAttribute("aria-disabled", "true");
    expect(retry).toHaveFocus();
    answer();
    expect(await screen.findByText("Attackers have Disadvantage.")).toBeVisible();
    expect(preview.getByRole("button", { name: "Close rule preview" })).toHaveFocus();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  test("a creature card links what its text mentions, asking once however often the creature changes", async () => {
    const asked = serveRules([dodge]);
    const creatures = serve({ options: [runeguard], creatures: [owlbear] });
    const card = (hp: number) => ({
      templateId: 10, name: "Wild Hunt", role: "creature", origin: "imported", hp, traits: [], abilityScores: {},
      legendaryHeader: ["With its {@creature Owlbear|MM|owlbears}."],
      actions: [{ name: "Guard", actionType: "action", description:
        "Takes the {@rule Dodge|XPHB|action|dodge} action, or is {@condition prone|XPHB|Prone} or {@condition stunned}, like {@option Runeguard|RUNE|class|a guard}." }],
    }) as unknown as DnD5eEntityDetails;
    const { rerender } = render(<EntityEntrySections entity={card(9)} />, player);
    for (const name of ["owlbears", "dodge", "Prone", "stunned", "a guard"]) {
      expect(await screen.findByRole("button", { name })).toBeVisible();
    }
    // A board update hands the card a new creature with the same text.
    rerender(<EntityEntrySections entity={card(4)} />);
    expect(screen.getByRole("button", { name: "dodge" })).toBeVisible();
    expect(asked).toHaveLength(1);
    expect(creatures).toEqual([["Owlbear|MM"]]);
  });

  test("a creature card shows a player only words for what they cannot see", async () => {
    serve({ creatures: [owlbear] });
    const entity = {
      templateId: 10, name: "Wild Hunt", role: "creature", origin: "imported", traits: [], abilityScores: {},
      actions: [{ name: "Call", actionType: "action", description:
        "Calls {@creature Vex the Hidden|HB|the stranger}, {@option Runeguard|RUNE|class|the order} and {@creature Owlbear|MM}." }],
    } as unknown as DnD5eEntityDetails;
    const { container } = render(<EntityEntrySections entity={entity} />, player);
    expect(await screen.findByRole("button", { name: "Owlbear" })).toBeVisible();
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(container).toHaveTextContent("Calls the stranger, the order and Owlbear.");
    expect(container.innerHTML).not.toMatch(/Vex|Runeguard|title=/);
  });

  test("a player's stat block looks nothing up before it is opened", async () => {
    const user = userEvent.setup();
    const asked = serve({ creatures: [owlbear] });
    const member = (instanceId: number, identity?: object) => ({
      instanceId, templateId: 10, name: "Wild Hunt", role: "creature", origin: "imported", traits: [], abilityScores: {},
      ac: 10, maxHp: 9, currentHp: 9, tempHp: 0, speeds: { walk: 30 }, conditions: [], identity,
      actions: [{ name: "Call", actionType: "action", description: "Calls an {@creature Owlbear|MM}." }],
    }) as unknown as DnD5eEntity;
    const probe = <LinkedText text="A {@condition prone}." />;
    const { rerender } = render(<><PlayerDetails member={member(1)} exact />{probe}</>, player);
    await screen.findByRole("button", { name: "prone" });
    expect(asked).toEqual([]);

    await user.click(screen.getByText("Stat block"));
    expect(await screen.findByRole("button", { name: "Owlbear" })).toBeVisible();
    expect(asked).toEqual([["Owlbear|MM"]]);
    rerender(<><PlayerDetails member={member(1, { disguised: true, name: "Stranger" })} exact />{probe}</>);
    expect(screen.queryByRole("button", { name: "Owlbear" })).not.toBeInTheDocument();
    // Revealed again, the block is closed and draws nothing until it is opened.
    rerender(<><PlayerDetails member={member(1)} exact />{probe}</>);
    expect(screen.queryByText(/Calls an/)).not.toBeInTheDocument();
  });
});

type Draft = { text: string };

/** One rich-text source field, as a sheet editor hosts it. */
const SourceField = () => {
  const viewer = useItemViewer();
  const [draft, setDraft] = useState<Draft>({ text: "" });
  const commitRef = useRef<(() => boolean) | null>(null);
  const focusOpenRef = useRef<(() => void) | null>(null);
  if (!viewer) return null;
  const edit: SheetEditApi<Draft, object> = {
    activeId: null, narrow: false, presentation: "live", viewer, commitRef, focusOpenRef, editorFocusId: null, pendingLive: [], carriedId: null,
    open: () => true, close: () => undefined, closeTo: () => undefined, switchTo: () => undefined, takeFocus: () => false,
    claim: () => true, registerLive: () => () => undefined, requestLiveFocus: () => undefined,
    draft, modes: {}, commit: patch => { setDraft(current => ({ ...current, ...patchFor(patch, current) })); return undefined; },
  };
  return (
    <SheetEditContext.Provider value={edit}>
      <LiveSourceText<Draft, object> id="text" label="Text" read={({ text }) => text} parse={text => ({ ok: true, patch: { text } })} />
      <output aria-label="Saved text">{draft.text}</output>
    </SheetEditContext.Provider>
  );
};

describe("The { menu", () => {
  test("picking an option writes a tag with its source and kind", async () => {
    const user = userEvent.setup();
    serve({ options: [runeguard] });
    render(<SourceField />, gm);
    await user.click(await screen.findByLabelText("Text"));
    await user.keyboard("Joins the {{o rune");
    await user.click(await screen.findByRole("option", { name: /^Runeguard/ }));
    await user.tab();
    expect(screen.getByRole("status", { name: "Saved text" })).toHaveTextContent("Joins the {@option Runeguard|RUNE|class}");
  });

  test("options a tag cannot tell apart are listed but cannot be picked", async () => {
    const user = userEvent.setup();
    const extraAttack = { kind: "classFeature", source: "PHB" } as const;
    serve({ options: [option(20, "Extra Attack", extraAttack), option(21, "Extra Attack", extraAttack)] });
    render(<SourceField />, gm);
    const field = await screen.findByLabelText("Text");
    await user.click(field);
    await user.keyboard("{{o extra");
    expect(await screen.findByRole("listbox")).toBeVisible();
    await waitFor(() => expect(screen.getByRole("listbox")).toHaveTextContent(/several share this name/));
    await user.keyboard("{Enter}");
    expect((field as HTMLTextAreaElement).value).not.toContain("{@option");
  });

  test("creatures a tag cannot tell apart are listed but cannot be picked, and Tab picks the one it can", async () => {
    const user = userEvent.setup();
    const owlbears = [owlbear, { ...owlbear, templateId: 10 }, { ...owlbear, templateId: 11, source: "XMM" }];
    server.use(http.get("/api/dnd5e/entities/summary", () => json({ entities: owlbears })));
    render(<SourceField />, gm);
    const field = await screen.findByLabelText("Text");
    await user.click(field);
    await user.keyboard("{{creature owl");
    await user.click(await screen.findByRole("option", { name: "Owlbear (MM): several share this name" }));
    expect(field).toHaveValue("{creature owl");
    await user.keyboard("{Tab}");
    expect(field).toHaveValue("{@creature Owlbear|XMM}");
    expect(field).toHaveFocus();
  });
});

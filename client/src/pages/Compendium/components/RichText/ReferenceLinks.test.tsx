import { useRef, useState } from "react";
import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, describe, expect, test } from "vitest";
import type { PcCatalogOptionDetail, PcCatalogOptionSummary } from "shared/DTO/pcCatalog/types.js";
import type { OptionResolveRequest } from "shared/domain/dnd5e/references.js";
import type { DnD5eEntitySummary } from "shared/domain/encounters/dnd5e/entity.js";
import type { User } from "src/api/types.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { useItemViewer } from "../../hooks/useItemViewer.js";
import { SheetEditContext, type SheetEditApi } from "../sheetEditor/SheetEditContext.js";
import { LiveSourceText } from "../sheetEditor/live/LiveSourceText.js";
import { OptionPreview } from "../pcSheet/features/OptionLibrary.js";
import { LinkedText } from "./LinkedText.js";

// Mentions of options, creatures and conditions in rich text: what the `{` menu writes, and what a
// GM and a player see for a record they can or cannot open.

const gm = testUser({ id: 1, isGm: true });
const player = testUser({ id: 2, username: "ann", isGm: false });

const option = (id: number, name: string, patch: Partial<PcCatalogOptionSummary> = {}): PcCatalogOptionSummary =>
  ({ id, kind: "class", name, source: "RUNE", origin: "homebrew", ...patch });
const runeguard = option(5, "Runeguard");

const owlbear: DnD5eEntitySummary = {
  templateId: 9, name: "Owlbear", role: "creature", hp: 59, size: "large", featuredNpc: false, source: "MM", imported: true, locallyEdited: false,
};

/** Answers as the server does for a viewer who may see only these records. */
function serve({ options = [], creatures = [] }: { options?: PcCatalogOptionSummary[]; creatures?: DnD5eEntitySummary[] }) {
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
    http.get("/api/dnd5e/entities/summary", () => json({ entities: creatures })),
  );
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

  test("a condition opens its reminder", async () => {
    const user = userEvent.setup();
    render(<p><LinkedText text="The target is {@condition prone}." /></p>, player);
    await user.click(await screen.findByRole("button", { name: "prone" }));
    expect(await screen.findByRole("dialog", { name: "Prone" })).toHaveTextContent(/crawl/);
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
    draft, modes: {}, commit: patch => { setDraft(current => ({ ...current, ...patch })); return undefined; },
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
});

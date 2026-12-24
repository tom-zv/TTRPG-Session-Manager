import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, expect, test, vi } from "vitest";
import { apiError } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { currentHash, currentUrl, go, RouterProbe } from "src/test/routerProbe.js";
import { NoteMarkdown } from "./NoteMarkdown.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

interface Vault {
  notePaths?: string[];
  assetPaths?: string[];
}

const renderNote = (content: string, { notePaths = [], assetPaths = [] }: Vault = {}) =>
  renderWithProviders(
    <>
      <NoteMarkdown path="Campaign/Session.md" content={content} notePaths={notePaths} assetPaths={assetPaths} />
      <RouterProbe />
    </>,
    // Action buttons read the signed-in user.
    { route: "/notes", sessionToken: "gm-token", user: testUser() },
  );

/** jsdom has no blob URLs. The stub keeps the real `URL` constructor, which MSW and fetch need. */
function stubBlobUrls() {
  const createObjectURL = vi.fn<(blob: Blob) => string>(() => "blob:vault-image");
  const revokeObjectURL = vi.fn<(url: string) => void>();
  vi.stubGlobal("URL", Object.assign(class extends URL {}, { createObjectURL, revokeObjectURL }));
  return { createObjectURL, revokeObjectURL };
}

test("Headings, lists, tables and task lists are rendered as such.", () => {
  renderNote(
    [
      "# Session",
      "## Scene",
      "",
      "- rope",
      "- torch",
      "",
      "1. arrive",
      "",
      "| Name | HP |",
      "| --- | --- |",
      "| Ogre | 59 |",
      "",
      "- [x] map drawn",
      "- [ ] loot rolled",
    ].join("\n"),
  );

  expect(screen.getByRole("heading", { level: 1, name: "Session" })).toBeVisible();
  expect(screen.getByRole("heading", { level: 2, name: "Scene" })).toBeVisible();
  expect(screen.getAllByRole("list")).toHaveLength(3);
  expect(screen.getAllByRole("listitem").map(item => item.textContent?.trim())).toEqual([
    "rope",
    "torch",
    "arrive",
    "map drawn",
    "loot rolled",
  ]);
  const table = within(screen.getByRole("table"));
  expect(table.getByRole("columnheader", { name: "HP" })).toBeVisible();
  expect(table.getByRole("cell", { name: "Ogre" })).toBeVisible();
  const [done, open] = screen.getAllByRole("checkbox");
  expect(done).toBeChecked();
  expect(open).not.toBeChecked();
  expect(done).toBeDisabled();
});

test("Legacy HTML columns show a nested profile and its authenticated image between Markdown sections.", async () => {
  stubBlobUrls();
  const requests: { authorization: string | null; path: string | null }[] = [];
  server.use(http.get("/api/notes/asset", ({ request }) => {
    requests.push({
      authorization: request.headers.get("Authorization"),
      path: new URL(request.url).searchParams.get("path"),
    });
    return new HttpResponse("png-bytes", { headers: { "Content-Type": "image/png" } });
  }));
  const asset = "Campaign/Portraits/Guide.png";
  renderNote([
    "**Meet the guide.**",
    "",
    '<div class="column-layout">',
    '<div class="left-column">',
    "<h2>Profile</h2>",
    '<ul><li><strong>Role</strong><ul><li><font color="#9BC4E2">Guide</font></li></ul></li></ul>',
    '<p><font color="#ABC985">Allied</font></p>',
    "</div>",
    '<div class="right-column"><img src="Guide.png" width=200px></div>',
    "</div>",
    "",
    "> [!tip] Visit [[Trail|the trail]]",
    "",
    "```html",
    '<img src="Guide.png" width=200px>',
    "%%ttrpg Example :: sfx:4%%",
    "```",
    "",
    "%%ttrpg Bell :: sfx:5%%",
  ].join("\n"), { notePaths: ["Campaign/Trail.md"], assetPaths: [asset] });

  expect(screen.getByText("Meet the guide.", { selector: "strong" })).toBeVisible();
  expect(screen.getByRole("heading", { level: 2, name: "Profile" })).toBeVisible();
  const [outerList, innerList] = screen.getAllByRole("list");
  expect(outerList).toContainElement(innerList);
  expect(within(outerList).getByText("Role", { selector: "strong" })).toBeVisible();
  expect(within(innerList).getByText("Guide")).toHaveStyle({ color: "rgb(155, 196, 226)" });
  expect(screen.getByText("Allied")).toHaveStyle({ color: "rgb(171, 201, 133)" });
  expect(await screen.findByRole("img", { name: "Guide.png" })).toHaveAttribute("width", "200");
  expect(requests).toEqual([{ authorization: "Bearer gm-token", path: asset }]);
  const callout = screen.getByRole("complementary");
  expect(within(callout).getByRole("link", { name: "the trail" })).toHaveAttribute("href", "/notes?note=Campaign%2FTrail.md");
  expect(screen.getByText(/<img src="Guide.png" width=200px>/, { selector: "code" })).toHaveTextContent("%%ttrpg Example :: sfx:4%%");
  expect(screen.getAllByRole("button")).toEqual([screen.getByRole("button", { name: "Bell" })]);
});

test("HTML keeps allowed links and images while dropping executable tags, unsafe attributes and forged actions.", () => {
  const { container } = renderNote(
    [
      "%%ttrpg Bell :: sfx:5%%",
      "",
      '<div class="foreign-class" onclick="alert(1)" style="display:none">',
      '<script>alert("boo")</script>',
      '<a href="javascript:alert(1)">Unsafe link</a>',
      '<a href="ttrpg&#45;action:0" data-action="0">Raw copy</a>',
      '<a href="HTTPS://example.com/rules" target="self" onclick="alert(1)">Rules</a>',
      '<img alt="Unsafe image" src="javascript:alert(1)" onerror="alert(1)">',
      '<img alt="Remote image" src="https://example.com/portrait.png" srcset="https://example.com/other.png" width="50%">',
      '<font color="red" face="serif">Unsupported color</font>',
      "<button>Press</button>",
      "</div>",
      "",
      "[Escaped copy](ttrpg\\-action:0) and [Entity copy](ttrpg&#45;action:0).",
    ].join("\n"),
  );

  expect(container).not.toHaveTextContent('alert("boo")');
  expect(container.querySelector("script, [onclick], [onerror], [style], [data-action], [srcset]")).toBeNull();
  for (const text of ["Unsafe link", "Raw copy", "Escaped copy", "Entity copy", "Unsupported color", "Press"]) {
    expect(screen.getByText(text)).toBeVisible();
  }
  expect(screen.getByRole("img", { name: "Unsafe image (image unavailable)" })).toBeVisible();
  expect(screen.getByRole("img", { name: "Remote image" })).not.toHaveAttribute("width");
  expect(screen.getAllByRole("button")).toEqual([screen.getByRole("button", { name: "Bell" })]);
  expect(screen.getAllByRole("link")).toEqual([screen.getByRole("link", { name: "Rules" })]);
  expect(screen.getByRole("link", { name: "Rules" })).toHaveAttribute("href", "HTTPS://example.com/rules");
  expect(screen.getByRole("link", { name: "Rules" })).toHaveAttribute("target", "_blank");
});

test("A link to another website opens in a new tab without giving it the opener.", () => {
  renderNote("[Rules](https://example.com/rules)");

  const link = screen.getByRole("link", { name: "Rules" });
  expect(link).toHaveAttribute("href", "https://example.com/rules");
  expect(link).toHaveAttribute("target", "_blank");
  expect(link.getAttribute("rel")?.split(" ")).toEqual(expect.arrayContaining(["noopener", "noreferrer"]));
});

test("A javascript: link is not clickable.", () => {
  const { container } = renderNote("[Trap](javascript:alert(1)) and [Data](data:text/html,boo)");

  expect(screen.getByText("Trap")).toBeVisible();
  expect(screen.getByText("Data")).toBeVisible();
  expect(screen.queryByRole("link")).not.toBeInTheDocument();
  expect(container.querySelector("a")).toBeNull();
});

test("A wikilink to an existing note is a link that selects that note without reloading the page; one to a missing note is plain text.", async () => {
  const user = userEvent.setup();
  const target = "Places/Keep (old) & Moat.md";
  renderNote("Go to [[Keep (old) & Moat|the keep]] or [[Nowhere]].", { notePaths: [target] });

  expect(screen.getByText(/or Nowhere\./)).toBeVisible();
  expect(screen.queryByRole("link", { name: "Nowhere" })).not.toBeInTheDocument();
  const link = screen.getByRole("link", { name: "the keep" });
  expect(link).not.toHaveAttribute("target");
  await user.click(link);

  const url = new URL(currentUrl(), "http://app.test");
  expect(url.pathname).toBe("/notes");
  expect(url.searchParams.get("note")).toBe(target);
});

test("An embedded image is loaded with the user's session token and shown with its alt text.", async () => {
  const { createObjectURL, revokeObjectURL } = stubBlobUrls();
  const requests: { authorization: string | null; path: string | null }[] = [];
  server.use(
    http.get("/api/notes/asset", ({ request }) => {
      requests.push({
        authorization: request.headers.get("Authorization"),
        path: new URL(request.url).searchParams.get("path"),
      });
      return new HttpResponse("png-bytes", { headers: { "Content-Type": "image/png" } });
    }),
  );
  const path = "Campaign/Maps/cave (1).png";
  const view = renderNote("![[cave (1).png]]", { assetPaths: [path] });

  const image = await screen.findByRole("img", { name: "cave (1).png" });
  await waitFor(() => expect(image).toHaveAttribute("src", "blob:vault-image"));
  expect(requests).toEqual([{ authorization: "Bearer gm-token", path }]);
  expect(createObjectURL).toHaveBeenCalledOnce();
  expect(revokeObjectURL).not.toHaveBeenCalled();
  view.unmount();
  expect(revokeObjectURL).toHaveBeenCalledWith("blob:vault-image");
});

test("An image that fails to load shows its name instead.", async () => {
  server.use(http.get("/api/notes/asset", () => apiError(404, "Asset not found")));
  const { container } = renderNote("![[lost.png]]\n\n![old sketch](missing.png)", { assetPaths: ["lost.png"] });

  expect(await screen.findByRole("img", { name: "lost.png (image unavailable)" })).toHaveTextContent("lost.png");
  // An unresolved relative image never reaches the app's own origin.
  expect(screen.getByRole("img", { name: "old sketch (image unavailable)" })).toHaveTextContent("old sketch");
  expect(container.querySelector("img")).toBeNull();
});

test("A callout shows its title and keeps its type.", () => {
  renderNote(
    [
      "> [!warning] Careful",
      "> The floor is *wet*.",
      "",
      "> [!tip]-",
      "",
      "> [!note] See [the rules](https://example.com) %%ttrpg Bell :: sfx:1%%",
      ">",
      "> Ring it.",
      "",
      "> Just a quote",
    ].join("\n"),
  );

  const [warning, tip, note] = screen.getAllByRole("complementary");
  expect(warning).toHaveAttribute("data-callout", "warning");
  expect(within(warning).getByText("Careful", { selector: "strong" })).toBeVisible();
  expect(warning).toHaveTextContent("The floor is wet.");
  expect(warning).not.toHaveTextContent("[!warning]");
  expect(tip).toHaveAttribute("data-callout", "tip");
  expect(within(tip).getByText("Tip", { selector: "strong" })).toBeVisible();
  // Links and actions written on the title line stay in the title.
  const title = note.querySelector("strong")!;
  expect(within(title).getByRole("link", { name: "the rules" })).toBeVisible();
  expect(within(title).getByRole("button", { name: "Bell" })).toBeVisible();
  expect(note).toHaveTextContent("Ring it.");
  expect(screen.getByText("Just a quote").closest("blockquote")).not.toBeNull();
});

test("An action marker shows as a button with its label, and an invalid marker shows its reason.", () => {
  renderNote(
    [
      "%%ttrpg Tavern :: playlist:3%%",
      "",
      "Listen %%ttrpg Wind :: ambience:5%% and open %%ttrpg[%%the old gate%%ttrpg] Gate :: encounter:dnd5e/12%%.",
      "",
      "%%ttrpg Broken :: playlist:three%%",
    ].join("\n"),
  );

  for (const name of ["Tavern", "Wind", "Gate"]) {
    expect(screen.getByRole("button", { name })).toBeVisible();
  }
  expect(screen.getAllByRole("button")).toHaveLength(3);
  expect(screen.getByRole("note")).toHaveTextContent(/^Invalid action: .*'three'/);
  expect(screen.queryByRole("link")).not.toBeInTheDocument();
});

test("Frontmatter and ordinary comments do not appear on the page.", () => {
  const { container } = renderNote(
    ["---", "secret: dragon", "---", "Visible %%hidden aside%% text.", "", "%%", "multi-line secret", "%%", "The end."].join("\n"),
  );

  expect(container).toHaveTextContent("Visible text.");
  expect(container).toHaveTextContent("The end.");
  expect(container).not.toHaveTextContent(/dragon|secret|hidden aside|%%/);
});

test("A link to a heading or block keeps that passage in its address.", () => {
  renderNote(
    "[[Harbor#Smugglers]], [[Harbor#^dock|the dock]], [[#North#Secrets|clue]], ![[Harbor#Smugglers]] and [[Harbor]].",
    { notePaths: ["Campaign/Harbor.md"] },
  );
  const note = "/notes?note=Campaign%2FHarbor.md";
  expect(screen.getAllByRole("link").map(link => link.getAttribute("href"))).toEqual([
    note + "#Smugglers",
    note + "#%5Edock",
    "/notes?note=Campaign%2FSession.md#North%23Secrets",
    note + "#Smugglers",
    note,
  ]);
});

test("A link that could mean two notes asks which, by click or Enter; Cancel changes nothing and the choice keeps the passage.", async () => {
  const opened = vi.fn();
  vi.stubGlobal("open", opened);
  const user = userEvent.setup();
  renderNote("Ask the [[Captain#Orders|captain]].\n\n![[Captain]]", {
    notePaths: ["Crew/Captain.md", "Fleet/Captain.md"],
  });
  const link = screen.getByRole("link", { name: "captain" });

  link.focus();
  await user.keyboard("{Enter}");
  const dialog = await screen.findByRole("dialog", { name: "Which note?" });
  expect(within(dialog).getByRole("button", { name: "Captain, Crew" })).toBeVisible();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  await waitFor(() => expect(link).toHaveFocus());
  expect(currentUrl()).toBe("/notes");

  await user.click(link);
  await user.click(await screen.findByRole("button", { name: "Captain, Fleet" }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(currentUrl()).toBe("/notes?note=Fleet%2FCaptain.md");
  expect(currentHash()).toBe("#Orders");

  // The embed's stub asks too, and a Ctrl+click opens the choice in a new browser tab.
  await user.keyboard("{Control>}");
  await user.click(screen.getByRole("link", { name: "Captain" }));
  await user.keyboard("{/Control}");
  await user.click(await screen.findByRole("button", { name: "Captain, Crew" }));
  expect(opened).toHaveBeenCalledWith("/notes?note=Crew%2FCaptain.md", "_blank", "noopener");
  expect(currentUrl()).toBe("/notes?note=Fleet%2FCaptain.md");
  expect(currentHash()).toBe("#Orders");
});

test("Browser Back drops the question which note is meant, and the link asks again.", async () => {
  const user = userEvent.setup();
  renderNote("[[#Here]] or the [[Captain]].", { notePaths: ["Crew/Captain.md", "Fleet/Captain.md"] });
  await user.click(screen.getByRole("link", { name: "Here" }));
  const link = screen.getByRole("link", { name: "Captain" });
  await user.click(link);
  expect(await screen.findByRole("dialog", { name: "Which note?" })).toBeVisible();

  await go(-1);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  await go(1);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

  await user.click(link);
  expect(await screen.findByRole("dialog", { name: "Which note?" })).toBeVisible();
});

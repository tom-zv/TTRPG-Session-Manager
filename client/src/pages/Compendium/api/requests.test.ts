import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, test } from "vitest";
import { WriteValidationError } from "src/api/writeFailure.js";
import { NotesApi, NotesApiError } from "src/pages/Notes/api/notesApi.js";
import { uploadNoteImage } from "src/pages/Notes/api/uploadNoteImage.js";
import { ITEM_LISTS, apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { InventoryApi, InventoryConflictError } from "./inventoryApi.js";
import { ItemApi } from "./itemApi.js";
import { LibraryApi, LibraryHttpError } from "./libraryApi.js";
import { MyCharacterApi } from "./myCharacterApi.js";
import { PcCatalogApi, PcCatalogDependantsError, PcCatalogHttpError } from "./pcCatalogApi.js";
import { PcSheetApi, PcSheetUnavailableError } from "./pcSheetApi.js";
import { SpellApi } from "./spellApi.js";

/** A proxy answering while the server restarts: an HTML page, not the API's JSON. */
const badGateway = () => new HttpResponse("<html><body>Bad Gateway</body></html>", {
  status: 502,
  headers: { "Content-Type": "text/html" },
});

const issue = { path: "name", message: "Required" };

afterEach(() => localStorage.clear());

/** Records the next request a handler sees, then answers `reply`. */
function capture(method: "get" | "put" | "post" | "delete", path: string, reply: () => Response = () => json({})) {
  const seen = { url: "", headers: new Headers(), method: "" };
  server.use(http[method](path, ({ request }) => {
    seen.url = new URL(request.url).search;
    seen.headers = request.headers;
    seen.method = request.method;
    return reply();
  }));
  return seen;
}

describe("request details", () => {
  test("a campaign goes in one query string, after any existing parameters", async () => {
    localStorage.setItem("sessionToken", "tok");
    const members = capture("get", "/api/dnd5e/items/4/members", () => json({ members: [] }));
    await ItemApi.members(4, { offset: 10, limit: 5 }, 3);
    expect(members.url).toBe("?offset=10&limit=5&campaignId=3");
    expect(members.headers.get("authorization")).toBe("Bearer tok");
    expect(members.headers.get("content-type")).toBe("application/json");

    const plain = capture("get", "/api/dnd5e/items/4", () => json({ item: { id: 4 } }));
    await ItemApi.get(4, null);
    expect(plain.url).toBe("");
  });

  test("spell usage and list reads keep their parameter order", async () => {
    const usage = capture("get", "/api/dnd5e/spells/2/usage", () => json({}));
    await SpellApi.getUsage(2, 7, "affected");
    expect(usage.url).toBe("?campaignId=7&scope=affected");
    const alone = capture("get", "/api/dnd5e/spells/2/usage", () => json({}));
    await SpellApi.getUsage(2, null, "affected");
    expect(alone.url).toBe("?scope=affected");
    const lists = capture("get", "/api/dnd5e/spells", () => json({ spells: [] }));
    await SpellApi.getListSpells(9, 7);
    expect(lists.url).toBe("?listOptionId=9&campaignId=7");
  });

  test("inventory, character and sheet calls name the campaign as before", async () => {
    const inventory = capture("put", "/api/dnd5e/entities/5/inventory", () => json({ items: [], revision: 2 }));
    await InventoryApi.saveInventory(5, { items: [], expectedRevision: 1 } as never, 3);
    expect(inventory.url).toBe("?campaignId=3");
    expect(inventory.method).toBe("PUT");
    const mine = capture("get", "/api/dnd5e/entities/mine", () => json({ entities: [] }));
    await MyCharacterApi.getSummaries(3);
    expect(mine.url).toBe("?campaignId=3");
    const sheet = capture("get", "/api/dnd5e/entities/5/pc-sheet", () => json({ id: 5 }));
    await PcSheetApi.read(3, 5);
    expect(sheet.url).toBe("?campaignId=3");
    const spells = capture("get", "/api/dnd5e/spells", () => json({ spells: [{ id: 1 }] }));
    await expect(PcSheetApi.spellListIds(3, 9)).resolves.toEqual([1]);
    expect(spells.url).toBe("?listOptionId=9&campaignId=3");
  });

  test("a note save sends markdown with the revision; an image upload sends only the bearer token", async () => {
    localStorage.setItem("sessionToken", "tok");
    const save = capture("put", "/api/notes/note", () => json({ path: "a.md" }));
    await NotesApi.saveNote("a.md", "# Hi", "abc");
    expect(save.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    expect(save.headers.get("if-match")).toBe('"abc"');
    expect(save.headers.get("authorization")).toBe("Bearer tok");
    const upload = capture("post", "/api/notes/asset", () => json({ path: "x.png" }));
    await uploadNoteImage("a.md", new Blob(["x"]), "image/png");
    expect(upload.url).toBe("?note=a.md");
    expect(upload.headers.get("content-type")).toBe("image/png");
    expect(upload.headers.get("authorization")).toBe("Bearer tok");
  });
});

describe("error details survive", () => {
  test("a library 409 keeps its count and status", async () => {
    server.use(http.delete("/api/dnd5e/sources/xyz", () => HttpResponse.json({ message: "In use", count: 3 }, { status: 409 })));
    const failure = await LibraryApi.deleteSource("xyz").catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(LibraryHttpError);
    expect(failure).toMatchObject({ message: "In use", status: 409, count: 3 });
  });

  test("a library error without a JSON body shows the call's text; 204 is undefined", async () => {
    server.use(http.get("/api/dnd5e/sources", badGateway), http.delete("/api/dnd5e/vocabulary/k/c", () => new HttpResponse(null, { status: 204 })));
    await expect(LibraryApi.listSources()).rejects.toThrow("Failed to load sources");
    await expect(LibraryApi.deleteTerm("k" as never, "c")).resolves.toBeUndefined();
  });

  test("a catalog 409 with dependants, validation issues and the GM-only reads", async () => {
    server.use(
      http.delete("/api/dnd5e/pc-options/4", () => HttpResponse.json({ message: "Has children", details: { descendants: 2 } }, { status: 409 })),
      http.put("/api/dnd5e/pc-options/5", () => HttpResponse.json({ message: "Invalid", details: [issue] }, { status: 400 })),
      http.get("/api/dnd5e/pc-options/6", () => apiError(404, "Gone")),
      http.get("/api/dnd5e/pc-options/7", () => apiError(403, "No")),
      http.get("/api/dnd5e/pc-options/8/official", () => apiError(409, "Homebrew")),
      http.get("/api/dnd5e/pc-options/9", badGateway),
    );
    await expect(PcCatalogApi.remove(null, 4, false)).rejects.toBeInstanceOf(PcCatalogDependantsError);
    await expect(PcCatalogApi.remove(null, 4, false)).rejects.toMatchObject({ count: 2 });
    const invalid = await PcCatalogApi.update(null, 5, {} as never).catch((error: unknown) => error);
    expect(invalid).toBeInstanceOf(PcCatalogHttpError);
    expect(invalid).toMatchObject({ status: 400, issues: [issue] });
    await expect(PcCatalogApi.detail(6, null)).resolves.toBeNull();
    await expect(PcCatalogApi.detail(7, null)).resolves.toBeNull();
    await expect(PcCatalogApi.official(null, 8)).rejects.toMatchObject({ message: "Homebrew", status: 409 });
    await expect(PcCatalogApi.detail(9, null)).rejects.toMatchObject({ message: "Failed to access PC options", status: 502 });
  });

  test("a failed delete of a catalog option without dependants shows its text", async () => {
    server.use(http.delete("/api/dnd5e/pc-options/4", badGateway));
    await expect(PcCatalogApi.remove(2, 4, true, 3)).rejects.toMatchObject({ message: "Failed to delete the option", status: 502 });
  });

  test("item and spell writes keep validation issues; a missing record reads as null", async () => {
    server.use(
      http.put("/api/dnd5e/items/1", () => HttpResponse.json({ message: "Invalid", details: [issue] }, { status: 400 })),
      http.get("/api/dnd5e/items/2", () => apiError(404, "Gone")),
      http.get(ITEM_LISTS, badGateway),
      http.get("/api/dnd5e/spells/2", () => apiError(404, "Gone")),
      http.get("/api/dnd5e/spells", badGateway),
      http.delete("/api/dnd5e/spells/3", () => new HttpResponse(null, { status: 204 })),
      http.delete("/api/dnd5e/items/3", () => new HttpResponse(null, { status: 204 })),
    );
    const invalid = await ItemApi.update(1, {} as never, null).catch((error: unknown) => error);
    expect(invalid).toBeInstanceOf(WriteValidationError);
    expect(invalid).toMatchObject({ issues: [issue] });
    await expect(ItemApi.get(2, null)).resolves.toBeNull();
    await expect(ItemApi.list({}, null)).rejects.toThrow("Failed to load items");
    await expect(SpellApi.getSpell(2, null)).resolves.toBeNull();
    await expect(SpellApi.getIndex(null)).rejects.toThrow("Failed to load spells");
    await expect(SpellApi.deleteSpell(3, null)).resolves.toBeUndefined();
    await expect(ItemApi.remove(3, null)).resolves.toBeUndefined();
  });

  test("an inventory 409 carries the stored inventory; 404 reads as null", async () => {
    server.use(
      http.put("/api/dnd5e/entities/5/inventory", () => HttpResponse.json({ message: "Stale", items: [], revision: 4 }, { status: 409 })),
      http.get("/api/dnd5e/entities/6/inventory", () => apiError(404, "None")),
      http.get("/api/dnd5e/entities/7/inventory", badGateway),
      http.post("/api/dnd5e/entities/5/inventory/items", () => apiError(403, "No")),
    );
    const conflict = await InventoryApi.saveInventory(5, {} as never, null).catch((error: unknown) => error);
    expect(conflict).toBeInstanceOf(InventoryConflictError);
    expect(conflict).toMatchObject({ message: "Stale", current: { items: [], revision: 4 } });
    await expect(InventoryApi.getInventory(6)).resolves.toBeNull();
    await expect(InventoryApi.getInventory(7)).rejects.toThrow("Failed to load the inventory");
    await expect(InventoryApi.appendItem(5, {} as never, null)).rejects.toThrow("No");
  });

  test("my characters: 404 reads as null, a create keeps its issues", async () => {
    server.use(
      http.get("/api/dnd5e/entities/mine/3", () => apiError(404, "Gone")),
      http.get("/api/dnd5e/entities/mine", badGateway),
      http.post("/api/dnd5e/entities/mine", () => HttpResponse.json({ message: "Invalid", details: [issue] }, { status: 400 })),
    );
    await expect(MyCharacterApi.getCharacter(1, 3)).resolves.toBeNull();
    await expect(MyCharacterApi.getSummaries(1)).rejects.toThrow("Failed to load your characters");
    await expect(MyCharacterApi.create(1, {} as never)).rejects.toMatchObject({ issues: [issue] });
  });

  test("sheet reads and writes keep their outcomes", async () => {
    const sheet = { id: 5 };
    server.use(
      http.get("/api/dnd5e/entities/1/pc-sheet", () => apiError(403, "No")),
      http.get("/api/dnd5e/entities/2/pc-sheet", badGateway),
      http.post("/api/dnd5e/entities/1/pc-sheet/commands", () => apiError(404, "Gone")),
      http.post("/api/dnd5e/entities/2/pc-sheet/commands", () => HttpResponse.json({ message: "Changed", sheet, reason: "stale" }, { status: 409 })),
      http.post("/api/dnd5e/entities/3/pc-sheet/commands", () => HttpResponse.json({ message: "Odd" }, { status: 409 })),
      http.post("/api/dnd5e/entities/4/pc-sheet/commands", () => HttpResponse.json({ message: "Bad", details: [issue] }, { status: 400 })),
      http.post("/api/dnd5e/entities/5/pc-sheet/commands", () => apiError(400, "Nope")),
      http.post("/api/dnd5e/entities/6/pc-sheet/commands", badGateway),
      http.post("/api/dnd5e/entities/7/pc-sheet/commands", () => apiError(422, "Unprocessable")),
      http.put("/api/dnd5e/entities/8/pc-sheet/build", () => json(sheet)),
    );
    await expect(PcSheetApi.read(1, 1)).rejects.toBeInstanceOf(PcSheetUnavailableError);
    await expect(PcSheetApi.read(1, 2)).rejects.toThrow("Failed to load the character sheet");
    const command = (entity: number) => PcSheetApi.command(1, entity, {} as never);
    await expect(command(1)).resolves.toEqual({ kind: "unavailable" });
    await expect(command(2)).resolves.toEqual({ kind: "conflict", sheet, reason: "Changed", code: "stale" });
    await expect(command(3)).resolves.toEqual({
      kind: "failed", message: "Odd Refresh the character sheet before making changes.", retryable: true,
    });
    await expect(command(4)).resolves.toEqual({ kind: "invalid", issues: [issue] });
    await expect(command(5)).resolves.toEqual({ kind: "invalid", issues: [{ path: "", message: "Nope" }] });
    await expect(command(6)).resolves.toEqual({ kind: "failed", message: "Failed to save the character sheet", retryable: true });
    await expect(command(7)).resolves.toEqual({ kind: "failed", message: "Unprocessable", retryable: false });
    await expect(PcSheetApi.saveBuild(1, 8, {} as never)).resolves.toEqual({ kind: "ok", sheet });
  });

  test("notes keep the status of a failed save and fall back to their own text", async () => {
    server.use(
      http.put("/api/notes/note", () => apiError(412, "Changed elsewhere")),
      http.get("/api/notes/tree", badGateway),
      http.post("/api/notes/asset", () => apiError(413, "Too large")),
    );
    const stale = await NotesApi.saveNote("a.md", "x", "h").catch((error: unknown) => error);
    expect(stale).toBeInstanceOf(NotesApiError);
    expect(stale).toMatchObject({ message: "Changed elsewhere", status: 412 });
    await expect(NotesApi.getTree()).rejects.toMatchObject({ message: "Failed to load the notes tree", status: 502 });
    await expect(uploadNoteImage("a.md", new Blob(["x"]), "image/png")).rejects.toMatchObject({ message: "Too large", status: 413 });
  });
});

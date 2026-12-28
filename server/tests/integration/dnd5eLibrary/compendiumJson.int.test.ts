import { expect, test } from "vitest";
import { createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";

test.each([
  { path: "/api/dnd5e/sources", parser: "Invalid library request body.", primitive: "Invalid library input." },
  { path: "/api/dnd5e/pc-options", parser: "Invalid PC option request body.", primitive: "Invalid PC option input." },
  { path: "/api/dnd5e/effects", parser: "Invalid effect request body.", primitive: "Invalid effect request body." },
])("$path checks access before parsing and distinguishes malformed, primitive and oversized JSON", async ({
  path, parser, primitive,
}) => {
  const http = createHttpAgent();
  const player = await createPlayer();
  const effects = path === "/api/dnd5e/effects";
  const writer = effects ? player : await createGm();
  const post = () => http.post(path).type("json");

  await post().send("{").expect(401, { message: "Authentication required" });
  // Players can create their own effects, but only a GM can share them.
  const restricted = effects ? http.put(path + "/1/share").type("json") : post();
  await asToken(restricted, player.token).send("{").expect(403, { message: "Only GMs can do this" });

  await asToken(post(), writer.token).send("{").expect(400, { message: parser });
  const response = await asToken(post(), writer.token).send("null").expect(400);
  expect(response.body.message).toBe(primitive);
  // An object one byte beyond the default 100 KiB limit.
  await asToken(post(), writer.token).send({ x: "a".repeat(100 * 1024 - 7) }).expect(413, { message: parser });
});

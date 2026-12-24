import { corePool } from "src/db.js";
import { expect, test } from "vitest";
import { createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";

const path = "/api/users/me/preferences";

test("each GM keeps their own Play choices, and two tabs only replace each other's choice of one entry", async () => {
  const http = createHttpAgent();
  const [first, second] = [await createGm(), await createGm()];
  const save = (token: string, playViews: object) => asToken(http.patch(path), token).send({ playViews }).expect(200);
  await Promise.all([save(first.token, { 7: { ward: false } }), save(first.token, { 7: { parry: true } }), save(first.token, { 8: { ward: true } })]);
  const saved = { preferences: { playViews: { 7: { ward: false, parry: true }, 8: { ward: true } } } };
  await asToken(http.get(path), first.token).expect(200, saved);
  await asToken(http.get(path), second.token).expect(200, { preferences: {} });
  await save(second.token, { 7: { ward: true } });
  await asToken(http.get(path), first.token).expect(200, saved);
  await save(first.token, { 7: { ward: null }, 8: null });
  const { body } = await asToken(http.get(path), first.token).expect(200);
  expect(body).toEqual({ preferences: { playViews: { 7: { parry: true } } } });
});

test("a player can neither save Play choices nor read ones left from another role", async () => {
  const http = createHttpAgent();
  const player = await createPlayer();
  await asToken(http.patch(path), player.token).send({ playViews: { 7: { ward: false } }, feedback: { sound: true } }).expect(403);
  await asToken(http.get(path), player.token).expect(200, { preferences: {} });
  await corePool.execute("UPDATE core.users SET preferences = ? WHERE id = ?", [JSON.stringify({ playViews: { 7: { ward: false } } }), player.user.id]);
  const { body } = await asToken(http.get(path), player.token).expect(200);
  expect(body).toEqual({ preferences: {} });
});

test("choices past the limit are refused whole and leave the saved ones as they were", async () => {
  const http = createHttpAgent();
  const gm = await createGm();
  const entries = (count: number, name: string) => Object.fromEntries(Array.from({ length: count }, (_, index) => [`${name}${index}`, false]));
  const patch = (playViews: object) => asToken(http.patch(path), gm.token).send({ playViews });
  await patch({ 7: entries(200, "a") }).expect(200);
  await patch({ 7: { one: true, a0: true } }).expect(400);
  await patch({ 9: { "legacy:action:0": true } }).expect(400);
  const { body } = await asToken(http.get(path), gm.token).expect(200);
  expect(body).toEqual({ preferences: { playViews: { 7: entries(200, "a") } } });
  await patch({ 7: { one: true, a0: null } }).expect(200);
});

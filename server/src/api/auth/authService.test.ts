import * as argon2 from "argon2";
import { afterEach, expect, test, vi } from "vitest";
import invitationModel from "../campaigns/invitationModel.js";
import type { UserDB } from "../users/types.js";
import usersModel from "../users/userModel.js";
import { login, registerInvitedPlayer } from "./authService.js";

vi.mock("argon2", () => ({ hash: vi.fn(), verify: vi.fn() }));

afterEach(() => vi.restoreAllMocks());

test("a password is hashed only for somebody with a usable invitation, since hashing is slow", async () => {
  vi.mocked(argon2.hash).mockRejectedValue(new Error("The password was hashed"));
  vi.spyOn(usersModel, "getUserByUsername").mockResolvedValue(null);
  const find = vi.spyOn(invitationModel, "findUsable").mockResolvedValue(null);
  const register = () => registerInvitedPlayer({ username: "a", password: "b", email: "c" }, "code", "203.0.113.1");

  await expect(register()).rejects.toMatchObject({ statusCode: 403 });
  find.mockResolvedValue({ id: 1, campaign_id: 1, created_at: "", expires_at: "" });
  await expect(register()).rejects.toThrow("The password was hashed");
});

test("a refused sign-in checks one password whether or not the name exists, and answers the same", async () => {
  vi.mocked(argon2.hash).mockResolvedValue("nobody's hash");
  const verify = vi.mocked(argon2.verify).mockResolvedValue(false);
  const find = vi.spyOn(usersModel, "getUserByUsername");
  const refusal = async (user: UserDB | null) => {
    verify.mockClear();
    find.mockResolvedValue(user);
    const error: unknown = await login("somebody", "a guess").catch((reason: unknown) => reason);
    return { error, checks: verify.mock.calls };
  };

  const known = await refusal({ id: 1, password_hash: "stored hash" } as UserDB);
  const unknown = await refusal(null);
  expect(known.checks).toEqual([["stored hash", "a guess"]]);
  expect(unknown.checks).toEqual([["nobody's hash", "a guess"]]);
  expect(unknown.error).toEqual(known.error);
  expect(unknown.error).toMatchObject({ statusCode: 401, message: "Incorrect username or password" });
});

test("several unknown names at once share one prepared hash, also when preparing it failed before", async () => {
  vi.resetModules();
  const { hash, verify } = vi.mocked(await import("argon2"));
  const { default: users } = await import("../users/userModel.js");
  const { login, prepareSignIn } = await import("./authService.js");
  vi.spyOn(users, "getUserByUsername").mockResolvedValue(null);
  hash.mockRejectedValueOnce(new Error("No memory")).mockResolvedValue("nobody's hash");
  verify.mockResolvedValue(false);
  await expect(prepareSignIn()).rejects.toThrow("No memory");
  hash.mockClear();

  await Promise.allSettled(["ann", "ben", "cat"].map(name => login(name, "a guess")));
  expect(verify).toHaveBeenCalledTimes(3);
  expect(hash).toHaveBeenCalledTimes(1);
});

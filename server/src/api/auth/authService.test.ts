import { expect, test, vi } from "vitest";
import invitationModel from "../campaigns/invitationModel.js";
import usersModel from "../users/userModel.js";
import { registerInvitedPlayer } from "./authService.js";

vi.mock("argon2", () => ({ hash: () => Promise.reject(new Error("The password was hashed")) }));

test("a password is hashed only for somebody with a usable invitation, since hashing is slow", async () => {
  vi.spyOn(usersModel, "getUserByUsername").mockResolvedValue(null);
  const find = vi.spyOn(invitationModel, "findUsable").mockResolvedValue(null);
  const register = () => registerInvitedPlayer({ username: "a", password: "b", email: "c" }, "code", "203.0.113.1");

  await expect(register()).rejects.toMatchObject({ statusCode: 403 });
  find.mockResolvedValue({ id: 1, campaign_id: 1, created_at: "", expires_at: "" });
  await expect(register()).rejects.toThrow("The password was hashed");
});

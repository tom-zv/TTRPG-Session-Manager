import type { UserSummaryDTO } from "shared/DTO/users/types.js";
import { requestJson } from "./request.js";

/** All users, for GM pickers. GM only. */
export async function getUsers(): Promise<UserSummaryDTO[]> {
  const data = await requestJson<{ users: UserSummaryDTO[] }>("/api/users", "Failed to load users", { method: "GET" });
  return data.users;
}

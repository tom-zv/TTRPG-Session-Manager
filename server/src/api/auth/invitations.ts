import crypto from "crypto";
import type { SqlExecutor } from "src/db.js";
import { HttpError } from "../HttpErrors.js";
import { addMember, lockActiveCampaign } from "../campaigns/campaignModel.js";
import invitationModel from "../campaigns/invitationModel.js";
import type { InvitationDB } from "../campaigns/types.js";

const hashOf = (code: string): string => crypto.createHash("sha256").update(code).digest("hex");

export function newInvitationCode(): { code: string; hash: string } {
  const code = crypto.randomBytes(32).toString("base64url");
  return { code, hash: hashOf(code) };
}

/** One answer for unknown, used, expired, revoked and archived, so it tells a stranger nothing. */
const refused = () => new HttpError(403, "This invitation is no longer valid. Ask your GM for a new one.");

/** The usable invitation with this code, or a refusal. */
export async function requireInvitation(code: unknown): Promise<InvitationDB> {
  const invitation = typeof code === "string" ? await invitationModel.findUsable(hashOf(code)) : null;
  if (!invitation) throw refused();
  return invitation;
}

/**
 * Uses the invitation in the caller's transaction for the player `createUser` makes, or refuses. Its row
 * stays locked until commit, so of two people with one link the second finds it used. The campaign is
 * locked first, as its other writers do, which orders this against an archive.
 */
export async function redeemInvitation<User extends { id: number }>(
  db: SqlExecutor, { id, campaign_id }: InvitationDB, createUser: () => Promise<User>,
): Promise<User> {
  if (!(await lockActiveCampaign(db, campaign_id)) || !(await invitationModel.lockOpen(db, id))) throw refused();
  const user = await createUser();
  await addMember(campaign_id, user.id, db);
  await invitationModel.markUsed(db, id, user.id);
  return user;
}

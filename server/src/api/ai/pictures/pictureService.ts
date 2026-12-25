import { randomUUID } from "node:crypto";
import type { AiPicture } from "shared/domain/ai/chat.js";
import { providerName } from "src/ai/providers.js";
import { NotFoundError, ValidationError } from "src/api/HttpErrors.js";
import { corePool, isMissingParentError } from "src/db.js";
import { imageTypeOf } from "src/utils/imageBytes.js";
import { readCatalog } from "../catalog/catalogStore.js";
import { getLiveChat } from "../chats/liveChats.js";
import pictureModel, { type AgentImageDB } from "./pictureModel.js";

const UNSENT_LIFE_MS = 24 * 60 * 60 * 1000;

export const removeOldPictures = (now = new Date()): Promise<void> => pictureModel.deleteUnsent(corePool, new Date(now.getTime() - UNSENT_LIFE_MS));

/** Why the agent of this provider cannot be given pictures, or null. */
export async function refusesPictures(providerId: string, name: string): Promise<string | null> {
  return (await readCatalog(providerId)).takesPictures ? null : `${name} takes no pictures.`;
}

async function addPicture(userId: number, chatId: string, name: string, data: Buffer): Promise<AiPicture> {
  const { chat } = await getLiveChat(chatId, userId);
  // Before a chat's first message a profile or prompt can still say who answers: the message is judged then.
  if (chat.messages.some(({ role }) => role === "user")) {
    const providerId = chat.next?.providerId ?? chat.providerId;
    const problem = await refusesPictures(providerId, providerName(providerId));
    if (problem) throw new ValidationError(problem);
  }
  const mime = imageTypeOf(data);
  if (!mime) throw new ValidationError("Only a PNG, JPEG, GIF or WebP picture can be added");
  const now = new Date();
  await removeOldPictures(now);
  const id = randomUUID();
  try {
    await pictureModel.insertPicture(corePool, { id, chat_id: chatId, mime, name, data, created_at: now });
  } catch (error) {
    // Deleted while the picture was on its way.
    if (isMissingParentError(error)) throw new NotFoundError("Chat not found");
    throw error;
  }
  return { id, name };
}

async function readPicture(userId: number, chatId: string, id: string): Promise<AgentImageDB> {
  await getLiveChat(chatId, userId);
  const picture = await pictureModel.findPicture(corePool, chatId, id);
  if (!picture) throw new NotFoundError("Picture not found");
  return picture;
}

/** The pictures of a message in the order of `ids`. Every one has to be of this chat. */
export async function namePictures(chatId: string, ids: readonly string[]): Promise<AiPicture[]> {
  const found = new Map((await pictureModel.listNames(corePool, chatId, ids)).map(picture => [picture.id, picture]));
  return ids.map(id => {
    const picture = found.get(id);
    if (!picture) throw new ValidationError("A picture is no longer there. Add it again.");
    return { id, name: picture.name };
  });
}

/** As the agent gets them. */
export async function loadPictures(chatId: string, pictures: readonly AiPicture[]): Promise<{ mimeType: string; data: string }[]> {
  return Promise.all(pictures.map(async ({ id }) => {
    const picture = await pictureModel.findPicture(corePool, chatId, id);
    if (!picture) throw new ValidationError("A picture is no longer there. Add it again.");
    return { mimeType: picture.mime, data: picture.data.toString("base64") };
  }));
}

export default { addPicture, readPicture };

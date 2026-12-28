import type { AudioPack, CreateAudioPack } from "shared/audio/packs.js";
import { readFailure, requestJson } from "src/api/request.js";

const url = "/api/audio/packs";

export class PackApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "PackApiError";
  }
}

async function packError(response: Response, fallback: string): Promise<PackApiError> {
  return new PackApiError((await readFailure(response, fallback)).message, response.status);
}

export function listPacks(signal?: AbortSignal): Promise<AudioPack[]> {
  return requestJson(url, "Failed to load sound packs", { signal }, packError);
}

export function getPack(id: number, signal?: AbortSignal): Promise<AudioPack> {
  return requestJson(`${url}/${id}`, "Failed to load sound pack", { signal }, packError);
}

export function createPack(pack: CreateAudioPack): Promise<AudioPack> {
  return requestJson(url, "Failed to save sound pack", { method: "POST", body: JSON.stringify(pack) }, packError);
}

export function deletePack(id: number): Promise<void> {
  return requestJson(`${url}/${id}`, "Failed to delete sound pack", { method: "DELETE" }, packError);
}

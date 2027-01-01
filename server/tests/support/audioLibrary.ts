import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { RowDataPacket } from "mysql2";
import { afterEach, beforeEach, vi } from "vitest";
import type { AudioCollectionDTO } from "shared/DTO/audio/collections.js";
import { resolvePublicDir, serverConfig } from "../../src/config/server-config.js";
import { audioPool } from "../../src/db.js";
import { createGm } from "./factories.js";
import { asToken, createHttpAgent } from "./http.js";

export function useTempLibrary() {
  // Every test runs on its own temp library, as TTRPG_PUBLIC_DIR gives a server or a browser check.
  const realLibrary = { publicDir: serverConfig.publicDir, audioDir: serverConfig.audioDir };
  let libraryRoot: string;

  beforeEach(async () => {
    libraryRoot = await fs.mkdtemp(path.join(tmpdir(), "ttrpg-public-"));
    vi.stubEnv("TTRPG_PUBLIC_DIR", libraryRoot);
    const publicDir = resolvePublicDir(process.env);
    Object.assign(serverConfig, { publicDir, audioDir: path.join(publicDir, "audio") });
    // The seed folders' directories: a scan stops when one is missing.
    for (const folder of ["music", "sfx", "ambience", "upload"]) {
      await fs.mkdir(path.join(serverConfig.audioDir, folder), { recursive: true });
    }
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    Object.assign(serverConfig, realLibrary);
    await fs.rm(libraryRoot, { recursive: true, force: true });
  });
  return realLibrary;
}

/** A real PCM WAV of whole seconds, so the scan reads a known duration. */
export function wav(seconds: number): Buffer {
  const bytes = seconds * 16000;
  const data = Buffer.alloc(44 + bytes);
  data.write("RIFF", 0);
  data.writeUInt32LE(data.length - 8, 4);
  data.write("WAVEfmt ", 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22);
  data.writeUInt32LE(8000, 24);
  data.writeUInt32LE(16000, 28);
  data.writeUInt16LE(2, 32);
  data.writeUInt16LE(16, 34);
  data.write("data", 36);
  data.writeUInt32LE(bytes, 40);
  return data;
}

export const libraryPath = (relPath: string) => path.join(serverConfig.audioDir, relPath);

export async function writeAudio(relPath: string, content: Buffer | string = wav(2)) {
  await fs.mkdir(path.dirname(libraryPath(relPath)), { recursive: true });
  await fs.writeFile(libraryPath(relPath), content);
}

interface FileRow extends RowDataPacket {
  id: number;
  name: string;
  rel_path: string;
  folder_id: number;
  duration: number | null;
}

export async function fileRows(): Promise<FileRow[]> {
  const [rows] = await audioPool.execute<FileRow[]>(
    "SELECT id, name, rel_path, folder_id, duration FROM files ORDER BY rel_path",
  );
  return rows;
}

export async function folderId(name: string): Promise<number | undefined> {
  const [rows] = await audioPool.execute<RowDataPacket[]>("SELECT id FROM folders WHERE name = ?", [name]);
  return rows[0]?.id;
}

export async function session() {
  const agent = createHttpAgent();
  const { token } = await createGm();
  // Loading a page gives this agent the cookie for sound files, as it does a browser.
  await asToken(agent.get("/api/auth/user-session"), token).expect(200);
  const scan = async (removeMissingFileIds?: number[]) => {
    const request = asToken(agent.post("/api/audio/files/scan"), token);
    if (removeMissingFileIds) request.send({ removeMissingFileIds });
    const response = await request.expect(200);
    return response.body;
  };
  const createPlaylist = async (fileIds: number[]) => {
    const playlists = "/api/audio/collections/playlist";
    const created = await asToken(agent.post(playlists), token).send({ name: "Combat" }).expect(201);
    const url = `${playlists}/${created.body.id}`;
    for (const fileId of fileIds) {
      await asToken(agent.post(`${url}/files`), token).send({ fileId }).expect(201);
    }
    return async () => {
      const response = await asToken(agent.get(`${url}?includeFiles=true`), token).expect(200);
      const playlist: AudioCollectionDTO = response.body;
      return playlist.items?.map(({ id, position }) => ({ id, position }));
    };
  };
  return { agent, token, scan, createPlaylist };
}

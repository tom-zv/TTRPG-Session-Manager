import { inSession } from "src/api/campaignsApi.js";
import { getActiveQueryClient } from "src/QueryProvider.js";
import { collectionKeys, getApiForType } from "../../api/collections/useCollectionQueries.js";
import { getAudioFile } from "../../api/files/fileApi.js";
import { AudioFile, AudioMacro, isAudioFile } from "../../types/AudioItem.js";
import type { StartResult } from "./modules/playbackSupport.js";
import { ambienceModule, playlistModule, sfxModule } from "./playback.js";

/*
 * Start sound by id from outside the Sound Manager. Each command states what should be sounding,
 * fetches what it needs to know about the target, and never throws. It resolves once playback has
 * started, was taken over by a later action, or could not start.
 */

export type CommandResult =
  | { ok: true }
  | { ok: false; reason: "missing" | "unavailable"; message: string };

const ok: CommandResult = { ok: true };

const unavailable = (message: string): CommandResult => ({ ok: false, reason: "unavailable", message });

const startOutcome = (result: StartResult, target: string): CommandResult =>
  result === "failed" ? unavailable(`${target} could not be played`) : ok;

/** `target` names what was asked for, for example "Playlist #3". */
async function runCommand(
  target: string,
  command: (sessionToken: string | null) => Promise<CommandResult>,
): Promise<CommandResult> {
  const sessionToken = localStorage.getItem("sessionToken");
  try {
    return await command(sessionToken);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("Status: 404")) {
      return { ok: false, reason: "missing", message: `${target} no longer exists` };
    }
    return unavailable(message);
  }
}

/**
 * The cached collection, fetched first if the Sound Manager never opened it or an edit has
 * invalidated it since (`fetchQuery`, not `ensureQueryData`, which returns invalidated data as is).
 * Runs inside `inSession` so a sign-out cancel that reverts to cached data is still refused.
 */
const ensureCollection = (
  type: "playlist" | "ambience" | "macro",
  id: number,
  sessionToken: string | null,
) =>
  inSession(sessionToken, () =>
    getActiveQueryClient().fetchQuery({
      queryKey: collectionKeys.collection(type, id),
      queryFn: () => getApiForType(type).getCollectionById(id, true),
    }),
  );

/** Plays the playlist if it is not already playing; with a track index, plays that track. */
export async function ensurePlaylistPlaying(id: number, trackIndex?: number): Promise<CommandResult> {
  const target = `Playlist #${id}`;
  return runCommand(target, async (sessionToken) => {
    const playlist = await ensureCollection("playlist", id, sessionToken);
    const tracks = (playlist.items ?? []).filter(isAudioFile);
    if (tracks.length === 0) return unavailable(`${target} has no tracks`);
    const track = tracks[trackIndex ?? 0];
    if (!track) return unavailable(`${target} has no track ${trackIndex}`);

    const alreadyPlaying =
      playlistModule.getCurrentPlaylistId() === id &&
      playlistModule.isPlaylistPlaying() &&
      (trackIndex === undefined || playlistModule.getCurrentTrackId() === track.id);
    if (alreadyPlaying) return ok;

    return startOutcome(await playlistModule.playPlaylist(playlist, track.id), target);
  });
}

/**
 * Makes the ambience collection sound: its saved defaults, or with `fileIds` exactly those member
 * files. Matching running loops continue, so repeating a cue changes nothing. The mix is local to
 * playback and never writes the collection's `active` flags. A file that is no longer a member is
 * reported before playback changes.
 */
export async function ensureAmbiencePlaying(id: number, fileIds?: number[]): Promise<CommandResult> {
  const target = `Ambience #${id}`;
  return runCommand(target, async (sessionToken) => {
    const collection = await ensureCollection("ambience", id, sessionToken);
    const members = (collection.items ?? []).filter(isAudioFile);

    let files: AudioFile[] | null = null;
    if (fileIds) {
      files = [];
      for (const fileId of fileIds) {
        const file = members.find(member => member.id === fileId);
        if (!file) return { ok: false, reason: "missing", message: `${target} no longer has sound #${fileId}` };
        files.push(file);
      }
    }

    // Reconciled after the fetch, so a second request made during it does not restart the first.
    const { failed } = files
      ? await ambienceModule.applyMix(collection, files)
      : await ambienceModule.applyDefaults(collection);
    if (failed.length > 0) {
      const names = failed.map(file => file.name || `#${file.id}`).join(", ");
      return unavailable(`${target} could not play ${names}`);
    }
    return ok;
  });
}

/** Plays the sound; a copy that is still sounding is stopped first. */
export async function retriggerSfxFile(fileId: number): Promise<CommandResult> {
  const target = `Sound #${fileId}`;
  return runCommand(target, async (sessionToken) => {
    const dto = await inSession(sessionToken, () => getAudioFile(fileId));
    const file: AudioFile = {
      type: "file",
      id: fileId,
      name: dto.name,
      audioType: dto.audioType,
      duration: dto.duration ?? 0,
      url: dto.url,
      path: dto.path,
      folderId: dto.folderId,
    };
    // `playFile` replaces a running copy.
    return startOutcome(await sfxModule.playFile(file), target);
  });
}

/** Plays the macro; a running copy is stopped first. */
export async function retriggerMacro(macroId: number): Promise<CommandResult> {
  const target = `Macro #${macroId}`;
  return runCommand(target, async (sessionToken) => {
    const macro = (await ensureCollection("macro", macroId, sessionToken)) as AudioMacro;
    // `playMacro` replaces a running copy.
    return startOutcome(await sfxModule.playMacro(macro), target);
  });
}

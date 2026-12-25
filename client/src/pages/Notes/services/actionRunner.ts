import type { SystemType } from "shared/domain/encounters/coreEncounter.js";
import type { NoteAction, NoteEffect, NoteEffectType } from "shared/domain/notes/types.js";
import { SessionChangedError } from "src/api/campaignsApi.js";
import type {
  CommandResult,
  ensureAmbiencePlaying,
  ensurePlaylistPlaying,
  retriggerMacro,
  retriggerSfxFile,
} from "src/pages/SoundManager/services/AudioService/index.js";

const SESSION_CHANGED_MESSAGE = new SessionChangedError().message;

export type EffectOutcome =
  /** `notice`: it ran, and there is something the GM should know about it. */
  | { effect: NoteEffect; ok: true; notice?: string }
  | { effect: NoteEffect; ok: false; reason: "missing" | "unavailable"; message: string };

export interface ActionRunnerDeps {
  ensurePlaylistPlaying: typeof ensurePlaylistPlaying;
  ensureAmbiencePlaying: typeof ensureAmbiencePlaying;
  retriggerSfxFile: typeof retriggerSfxFile;
  retriggerMacro: typeof retriggerMacro;
  /** Resolves true when an encounter with this id exists for the system. */
  encounterExists: (system: SystemType, id: number) => Promise<boolean>;
  /** Where an encounter that exists is opened. */
  encounterPath: (id: number) => string;
  navigate: (to: string) => void;
  /** Why an ambience that was just started on its saved layers is silent, if it is. */
  silentAmbience: (id: number) => string | undefined;
  /** Whether the session that opened this run is still stored. */
  isSameSession: () => boolean;
}

const EFFECT_NAMES: Record<NoteEffectType, string> = {
  playlist: "Playlist",
  ambience: "Ambience",
  sfx: "Sound",
  macro: "Macro",
  encounter: "Encounter",
};

export function describeEffect(effect: NoteEffect): string {
  if (effect.type === "ambience" && effect.fileIds) {
    return `Ambience #${effect.id} (${effect.fileIds.length === 1 ? "1 sound" : `${effect.fileIds.length} sounds`})`;
  }
  return `${EFFECT_NAMES[effect.type]} #${effect.id}`;
}

async function startEffect(effect: NoteEffect, deps: ActionRunnerDeps): Promise<CommandResult> {
  switch (effect.type) {
    case "playlist":
      return deps.ensurePlaylistPlaying(effect.id, effect.trackIndex);
    case "ambience":
      return deps.ensureAmbiencePlaying(effect.id, effect.fileIds);
    case "sfx":
      return deps.retriggerSfxFile(effect.id);
    case "macro":
      return deps.retriggerMacro(effect.id);
    case "encounter":
      if (!(await deps.encounterExists(effect.system, effect.id))) {
        return { ok: false, reason: "missing", message: `${describeEffect(effect)} no longer exists` };
      }
      if (!deps.isSameSession()) {
        return { ok: false, reason: "unavailable", message: SESSION_CHANGED_MESSAGE };
      }
      deps.navigate(deps.encounterPath(effect.id));
      return { ok: true };
  }
}

async function runEffect(effect: NoteEffect, deps: ActionRunnerDeps): Promise<EffectOutcome> {
  let result: CommandResult;
  try {
    result = await startEffect(effect, deps);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    result = { ok: false, reason: "unavailable", message };
  }
  if (result.ok) {
    // A cue that names its sounds plays those, whichever layers are switched on.
    const notice = effect.type === "ambience" && !effect.fileIds ? deps.silentAmbience(effect.id) : undefined;
    return { effect, ok: true, ...(notice && { notice }) };
  }
  // A cancelled fetch (sign-out during a run) only carries the error's class name.
  const message = result.message === "CancelledError" ? `${describeEffect(effect)} was cancelled` : result.message;
  return { effect, ok: false, reason: result.reason, message };
}

/**
 * Runs the effects one after another. An ordinary failure is reported in its outcome and the rest
 * still run; once the session that opened the run is no longer stored, the run stops with one
 * session-changed outcome.
 */
export async function runAction(action: NoteAction, deps: ActionRunnerDeps): Promise<EffectOutcome[]> {
  const outcomes: EffectOutcome[] = [];
  for (const effect of action.effects) {
    if (!deps.isSameSession()) {
      outcomes.push({ effect, ok: false, reason: "unavailable", message: SESSION_CHANGED_MESSAGE });
      break;
    }
    const outcome = await runEffect(effect, deps);
    outcomes.push(outcome);
    if (!outcome.ok && outcome.message === SESSION_CHANGED_MESSAGE) break;
  }
  return outcomes;
}

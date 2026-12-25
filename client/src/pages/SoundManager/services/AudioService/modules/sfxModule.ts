import { Howl } from "howler";
import { AudioEventTypes, emit } from "../events.js";
import { AudioFile, AudioMacro, isAudioFile } from "../../../types/AudioItem.js";
import { resolveAudioSource } from "../utils/pathResolvers.js";
import { getVolume, setVolume } from "../volumeStore.js";
import {
  PendingStart,
  releaseHowl,
  settleGroup,
  type PlaybackResult,
  type StartResult,
} from "./playbackSupport.js";

/** One toggled sfx file, owned from the click until it ends, fails or is stopped. */
type SfxSound = {
  fileId: number;
  howl: Howl | null;
  fileVolume: number;
  /** The sfx master when the sound started; master changes apply to later starts only. */
  master: number;
  pending: PendingStart;
};

type MacroMember = {
  file: AudioFile;
  howl: Howl | null;
  timer: ReturnType<typeof setTimeout> | null;
  done: boolean;
  pending: PendingStart;
};

/** Seconds from a macro's start until its last member is over, by the members' stored lengths. */
function mixLength(files: AudioFile[]): number {
  return Math.max(0, ...files.map((file) => (file.delay ?? 0) / 1000 + (file.duration || 0)));
}

/** One invocation of a macro. Member delays count from `invokedAt`. */
type MacroRun = {
  macroId: number;
  volume: number;
  master: number;
  invokedAt: number;
  /** `mixLength` of the members, in seconds. */
  length: number;
  members: MacroMember[];
};

async function resolveSource(file: AudioFile): Promise<string> {
  try {
    return await resolveAudioSource(file);
  } catch (error) {
    console.error(`Could not resolve sfx source for ${file.name || file.id}:`, error);
    return "";
  }
}

/**
 * Sfx files and macros. A file plays at most once at a time and a macro runs at most once at a
 * time: a second toggle stops it, including while its sources are still resolving.
 */
export class SfxModule {
  private files = new Map<number, SfxSound>();
  private macros = new Map<number, MacroRun>();

  toggleFile(file: AudioFile): Promise<PlaybackResult> {
    if (this.files.has(file.id)) {
      this.stopFile(file.id);
      return Promise.resolve("stopped");
    }
    return this.playFile(file);
  }

  playFile(file: AudioFile): Promise<StartResult> {
    this.stopFile(file.id);
    const sound: SfxSound = {
      fileId: file.id,
      howl: null,
      fileVolume: file.volume ?? 1,
      master: getVolume("sfx"),
      pending: new PendingStart(),
    };
    this.files.set(file.id, sound);
    this.emitFiles();
    void this.openFile(sound, file);
    return sound.pending.promise;
  }

  stopFile(id: number): void {
    const sound = this.files.get(id);
    if (!sound) return;
    this.files.delete(id);
    sound.pending.settle("cancelled");
    if (sound.howl) releaseHowl(sound.howl);
    sound.howl = null;
    this.emitFiles();
  }

  toggleMacro(macro: AudioMacro): Promise<PlaybackResult> {
    if (this.macros.has(macro.id)) {
      this.stopMacro(macro.id);
      return Promise.resolve("stopped");
    }
    return this.playMacro(macro);
  }

  /**
   * Start every member against one invocation time, so a slow source lookup for one member does
   * not delay the others. The macro counts as playing until its last member ends or fails.
   */
  playMacro(macro: AudioMacro): Promise<StartResult> {
    this.stopMacro(macro.id);
    const files = (macro.items ?? []).filter(isAudioFile);
    if (files.length === 0) return Promise.resolve("failed");

    const run: MacroRun = {
      macroId: macro.id,
      volume: macro.volume ?? 1,
      master: getVolume("sfx"),
      invokedAt: Date.now(),
      length: mixLength(files),
      members: files.map((file) => ({ file, howl: null, timer: null, done: false, pending: new PendingStart() })),
    };
    this.macros.set(macro.id, run);
    this.emitMacros();
    for (const member of run.members) void this.openMember(run, member);
    return settleGroup(run.members.map((member) => member.pending.promise));
  }

  stopMacro(id: number): void {
    const run = this.macros.get(id);
    if (!run) return;
    this.macros.delete(id);
    for (const member of run.members) this.releaseMember(member, "cancelled");
    this.emitMacros();
  }

  /** Member ratios are kept: each member plays at member × macro × sfx master. */
  setMacroVolume(id: number, volume: number): void {
    if (volume < 0 || volume > 1) return;
    const run = this.macros.get(id);
    if (!run) return;
    run.volume = volume;
    for (const member of run.members) member.howl?.volume(this.memberVolume(run, member));
  }

  setSfxFileVolume(id: number, volume: number): void {
    if (volume < 0 || volume > 1) return;
    const sound = this.files.get(id);
    if (!sound) return;
    sound.fileVolume = volume;
    sound.howl?.volume(volume * sound.master);
  }

  /** Applies to playback requests made after the change. */
  setMasterVolume(volume: number): void {
    if (volume < 0 || volume > 1) return;
    setVolume("sfx", volume);
  }

  /** Stop all, or the GM session ended: cancel and unload every file and macro, pending ones included. */
  reset(): void {
    [...this.macros.keys()].forEach((id) => this.stopMacro(id));
    [...this.files.keys()].forEach((id) => this.stopFile(id));
  }

  // State getters

  /** Position and length in seconds, from the sound itself; null until it is heard. */
  getFileProgress(id: number): { position: number; duration: number } | null {
    const howl = this.files.get(id)?.howl;
    if (!howl?.playing()) return null;
    const duration = howl.duration();
    return Number.isFinite(duration) && duration > 0 ? { position: howl.seek() as number, duration } : null;
  }

  /**
   * Seconds since the running macro was invoked, held at its mix length, so it advances through
   * delays and lookups. Null when it is not running or no member length is known.
   */
  getMacroProgress(id: number): { position: number; duration: number } | null {
    const run = this.macros.get(id);
    if (!run || run.length <= 0) return null;
    return { position: Math.min((Date.now() - run.invokedAt) / 1000, run.length), duration: run.length };
  }

  /** Files toggled on, including pending starts. */
  get playingSoundIds(): number[] {
    return [...this.files.keys()];
  }

  get playingMacroIds(): number[] {
    return [...this.macros.keys()];
  }

  get volume(): number {
    return getVolume("sfx");
  }

  // Internals

  private emitFiles(): void {
    emit(AudioEventTypes.SFX_FILE_CHANGE);
  }

  private emitMacros(): void {
    emit(AudioEventTypes.SFX_MACRO_CHANGE);
  }

  private ownsFile(sound: SfxSound): boolean {
    return this.files.get(sound.fileId) === sound;
  }

  private async openFile(sound: SfxSound, file: AudioFile): Promise<void> {
    const source = await resolveSource(file);
    if (!this.ownsFile(sound)) return;
    if (!source) {
      this.finishFile(sound, "failed");
      return;
    }

    const howl = new Howl({
      src: [source],
      volume: sound.fileVolume * sound.master,
      html5: !!file.url,
      onplay: () => {
        if (this.ownsFile(sound)) sound.pending.settle("started");
      },
      onend: () => this.finishFile(sound, "cancelled"),
      onloaderror: (_soundId, error) => {
        console.error(`Error loading sfx ${file.name || file.id}:`, error);
        this.finishFile(sound, "failed");
      },
      onplayerror: (_soundId, error) => {
        console.error(`Error playing sfx ${file.name || file.id}:`, error);
        this.finishFile(sound, "failed");
      },
    });
    sound.howl = howl;
    howl.play();
  }

  /** Release the sound on end or error and settle any pending start. */
  private finishFile(sound: SfxSound, result: StartResult): void {
    if (!this.ownsFile(sound)) return;
    this.files.delete(sound.fileId);
    if (sound.howl) releaseHowl(sound.howl);
    sound.howl = null;
    sound.pending.settle(result);
    this.emitFiles();
  }

  private memberVolume(run: MacroRun, member: MacroMember): number {
    return (member.file.volume ?? 1) * run.volume * run.master;
  }

  private ownsMember(run: MacroRun, member: MacroMember): boolean {
    return this.macros.get(run.macroId) === run && !member.done;
  }

  private async openMember(run: MacroRun, member: MacroMember): Promise<void> {
    const source = await resolveSource(member.file);
    if (!this.ownsMember(run, member)) return;
    if (!source) {
      console.warn(`Could not resolve audio source for ${member.file.name || member.file.id} in macro ${run.macroId}`);
      this.memberFinished(run, member, "failed");
      return;
    }

    const howl = new Howl({
      src: [source],
      volume: this.memberVolume(run, member),
      html5: !!member.file.url,
      onplay: () => {
        if (this.ownsMember(run, member)) member.pending.settle("started");
      },
      onend: () => this.memberFinished(run, member, "cancelled"),
      onloaderror: (_soundId, error) => {
        console.error(`Error loading ${member.file.name || member.file.id} in macro ${run.macroId}:`, error);
        this.memberFinished(run, member, "failed");
      },
      onplayerror: (_soundId, error) => {
        console.error(`Error playing ${member.file.name || member.file.id} in macro ${run.macroId}:`, error);
        this.memberFinished(run, member, "failed");
      },
    });
    member.howl = howl;

    const wait = (member.file.delay ?? 0) - (Date.now() - run.invokedAt);
    if (wait <= 0) {
      howl.play();
      return;
    }
    member.timer = setTimeout(() => {
      member.timer = null;
      if (this.ownsMember(run, member)) howl.play();
    }, wait);
  }

  /** One member ended or failed; the macro stops playing when it was the last one. */
  private memberFinished(run: MacroRun, member: MacroMember, result: StartResult): void {
    if (!this.ownsMember(run, member)) return;
    this.releaseMember(member, result);
    if (run.members.every((other) => other.done)) {
      this.macros.delete(run.macroId);
      this.emitMacros();
    }
  }

  private releaseMember(member: MacroMember, result: StartResult): void {
    member.done = true;
    if (member.timer !== null) clearTimeout(member.timer);
    member.timer = null;
    if (member.howl) releaseHowl(member.howl);
    member.howl = null;
    member.pending.settle(result);
  }
}

import { isFoundAction, scanActions, type SourceRange } from "shared/domain/notes/actionScanner.js";
import type { NoteActionForm, NoteEffect } from "shared/domain/notes/types.js";
import { SessionChangedError } from "src/api/campaignsApi.js";
import type { AudioCollection } from "src/pages/SoundManager/types/AudioItem.js";
import { describeEffect } from "./actionRunner.js";

type Named = { id: number; name: string };
export interface CueScope {
  selected: Named | null;
  campaigns: Named[] | undefined;
  hasArchived: boolean;
}

export interface CueReads {
  collections: (type: "playlist" | "ambience" | "macro") => Promise<AudioCollection[]>;
  sounds: () => Promise<Named[]>;
  encounters: (campaignId: number) => Promise<{ id: number }[]>;
}

interface Cue {
  line: number;
  label: string;
  form: NoteActionForm | "invalid";
  range: SourceRange;
}

type Kind = "fails" | "unchecked" | "silent";
type Finding = { kind: Kind; message: string };
export interface CueRow extends Cue {
  kind: Kind;
  messages: string[];
}

export function scanCues(text: string) {
  const { actions, problems } = scanActions(text);
  const cues = actions.filter(isFoundAction).map(({ range, form, action }) => ({
    range, form, ...action, reason: undefined,
  }));
  const invalid = problems.filter(({ range, reason }, index) => {
    // The scanner reports the same problem at both ends of a malformed pair.
    const previous = problems[index - 1];
    return !(previous?.reason === reason && text.startsWith("%%ttrpg[%%", previous.range.start)
      && text.startsWith("%%ttrpg]", range.start));
  }).map(({ range, reason }) => ({ range, reason, form: "invalid" as const, label: "Invalid marker", effects: [] }));

  let line = 1;
  let offset = 0;
  return [...cues, ...invalid].sort((a, b) => a.range.start - b.range.start).map(cue => {
    line += text.slice(offset, cue.range.start).match(/\r\n|\r|\n/g)?.length ?? 0;
    offset = cue.range.start;
    return { ...cue, line };
  });
}

// Share in-flight lists within this check only. An unavailable list is distinct from an empty one.
function oncePerKey<K, T extends { id: number }>(read: (key: K) => Promise<T[]>) {
  const lists = new Map<K, Promise<Map<number, T> | null>>();
  async function load(key: K) {
    try {
      return new Map((await read(key)).map(item => [item.id, item]));
    } catch (error) {
      if (error instanceof SessionChangedError) throw error;
      return null;
    }
  }
  return (key: K) => {
    const list = lists.get(key) ?? load(key);
    lists.set(key, list);
    return list;
  };
}

const fails = (message: string): Finding => ({ kind: "fails", message });
const unchecked = (message: string): Finding => ({ kind: "unchecked", message });
const unavailable = (effect: NoteEffect) => unchecked(`${describeEffect(effect)} could not be checked. The app did not answer`);

export async function checkCues(text: string, scope: CueScope, reads: CueReads, cues = scanCues(text)): Promise<CueRow[]> {
  const collections = oncePerKey(reads.collections);
  const sounds = oncePerKey((_: void) => reads.sounds());
  const encounters = oncePerKey(reads.encounters);

  async function fight(effect: Extract<NoteEffect, { type: "encounter" }>): Promise<Finding[]> {
    const { selected, campaigns, hasArchived } = scope;
    if (!campaigns) return [unchecked("Your campaigns could not be loaded")];
    if (!selected) return [unchecked("Select a campaign to check this fight")];
    const here = await encounters(selected.id);
    if (!here) return [unavailable(effect)];
    if (here.has(effect.id)) return [];

    const others = campaigns.filter(campaign => campaign.id !== selected.id);
    const lists = await Promise.all(others.map(campaign => encounters(campaign.id)));
    const owner = others.find((_, i) => lists[i]?.has(effect.id));
    if (owner) return [fails(`This fight belongs to ${owner.name}. You have ${selected.name} selected`)];
    const name = describeEffect(effect);
    if (lists.includes(null)) return [fails(`${name} is not in ${selected.name}. Your other campaigns could not all be read`)];
    return [fails(hasArchived ? `${name} was deleted or belongs to an archived campaign` : `${name} no longer exists`)];
  }

  async function check(effect: NoteEffect): Promise<Finding[]> {
    if (effect.type === "encounter") return fight(effect);
    const missing = () => fails(`${describeEffect(effect)} is no longer in the library`);
    if (effect.type === "sfx") {
      const files = await sounds();
      if (!files) return [unavailable(effect)];
      return files.has(effect.id) ? [] : [missing()];
    }
    const list = await collections(effect.type);
    if (!list) return [unavailable(effect)];
    const collection = list.get(effect.id);
    if (!collection) return [missing()];
    const { name, items = [] } = collection;
    const files = items.filter(item => item.type === "file");
    if (effect.type === "macro") return files.length ? [] : [fails(`${name} has no sounds`)];
    if (effect.type === "playlist") {
      if (!files.length) return [fails(`${name} has no tracks`)];
      if (effect.trackIndex === undefined || effect.trackIndex < files.length) return [];
      const tracks = files.length === 1 ? "1 track" : `${files.length} tracks`;
      return [fails(`${name} has ${tracks}, and this cue starts at track ${effect.trackIndex + 1}`)];
    }
    if (!effect.fileIds) {
      if (files.some(file => file.active)) return [];
      return [{ kind: "silent", message: `${name} starts, but ${files.length ? "every layer is off" : "it has no layers"}` }];
    }
    const absent = effect.fileIds.filter(id => !files.some(file => file.id === id));
    if (!absent.length) return [];
    const names = await sounds();
    return absent.map(id => {
      const file = names?.get(id);
      return fails(`${file ? `"${file.name}"` : `sound #${id}`} is no longer in ${name}`);
    });
  }

  const rows = await Promise.all(cues.map(async ({ effects, reason, ...cue }): Promise<CueRow | null> => {
    const findings = reason ? [fails(reason)] : (await Promise.all(effects.map(check))).flat();
    if (!findings.length) return null;
    const kinds = findings.map(finding => finding.kind);
    const kind = kinds.includes("fails") ? "fails" : kinds.includes("unchecked") ? "unchecked" : "silent";
    return { ...cue, kind, messages: findings.map(finding => finding.message) };
  }));
  return rows.filter(row => row !== null);
}

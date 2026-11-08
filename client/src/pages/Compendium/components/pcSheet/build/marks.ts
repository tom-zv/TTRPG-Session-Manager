import type { PcBuild, PcCatalogState, PcClassId, PcFeature, PcFeatureId, PcCustomNote, PcOrigin, PcOriginCustom, PcOriginRef } from "shared/DTO/pcSheets/types.js";
import { pcTotalLevel, recordedHitPoints } from "shared/domain/encounters/dnd5e/pcLevels.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { removeFeature } from "../features/buildChanges.js";
import type { StopKey } from "./buildStatus.js";

/**
 * Custom marks (design §5, D14): what a stop decided away from the standard. Some are stored notes
 * (`build.customNotes`), some are derived from the build; open decisions are never marks (§8, 4).
 */

/** The part of a build a custom entry stands for. */
export type CustomPart = "class" | "subclass" | "species" | "background";

/** What "Reset to standard" does for a mark (design §5). */
export type MarkBack =
  /** Pick a Compendium entry for the typed one (the picker of that kind). */
  | { kind: "link"; part: CustomPart; classId?: PcClassId }
  /** Open the standard chooser of the decision again, without changing anything until a standard answer is given. */
  | { kind: "reopen" }
  /** Acquire the set-aside plan line and remove the note, in one save. */
  | { kind: "clear" }
  /** Remove the note only: the set-aside decision is a choice, which is open again on its stop. */
  | { kind: "drop" }
  /** Replace the typed maximum with the sum of the records. `total` is that sum. */
  | { kind: "derive"; total: number }
  /** Hit points cannot be derived: some level has no record with hit points. */
  | { kind: "rewalk" }
  /** Acquire the class's counter again; the manual one goes in the same save. */
  | { kind: "follow"; line: string }
  /** Review the changed entry (the catalog drift flow). */
  | { kind: "review"; ref: PcOriginRef }
  /** The background's standard part again in place of its custom one, in one save (design §5, O6). */
  | { kind: "standard"; part: BackgroundPart };

/** A part of a Compendium background the player can customize: one switch each. */
export type BackgroundPart = "abilities" | "feat" | "proficiencies";

/** Whether the background's custom parts hold this part (proficiencies are skills and tools together). */
export const hasCustomPart = (custom: PcOriginCustom | undefined, part: BackgroundPart) =>
  part === "proficiencies" ? custom?.skills !== undefined || custom?.tools !== undefined : custom?.[part] !== undefined;

/** The custom parts without one part: what "Reset to standard" saves. */
export function withoutCustomPart(custom: PcOriginCustom | undefined, part: BackgroundPart): PcOriginCustom | undefined {
  const next = { ...custom };
  if (part === "proficiencies") {
    delete next.skills;
    delete next.tools;
  } else delete next[part];
  return Object.keys(next).length > 0 ? next : undefined;
}

/** The background with these custom parts, none leaving the key out. */
export function withCustomParts(origin: PcOrigin, custom: PcOriginCustom | undefined): PcOrigin {
  const next = { ...origin };
  delete next.custom;
  return custom ? { ...next, custom } : next;
}

export type CustomMark = {
  /** The decision key (design §3.8), or the origin it concerns for a derived mark. */
  decision: string;
  kind: "custom" | "customized" | "outsideList" | "ruleAside" | "typedValue" | "counter" | "moved";
  /** What the Custom choices list says. */
  label: string;
  /** The stop that holds the decision. */
  stop: StopKey;
  back: MarkBack;
};

/** A pool line of a class or subclass plan the build holds a hand-made counter for. */
export type DetachedCounter = { key: string; stop: StopKey; label: string };

export type MarkSource = {
  build: PcBuild;
  catalogStates?: Partial<Record<PcOriginRef, PcCatalogState>>;
  /** The Constitution modifier, for deriving hit points. */
  conModifier?: number;
};

export type MarkContext = {
  /** The class level of each recorded level, by stop key (`BuildStatus.classLevels`). */
  classLevels: Partial<Record<StopKey, number>>;
  /** Counters the plan would give but the build holds by hand (`openDecisions`). */
  detached?: readonly DetachedCounter[];
  /** Set-aside decisions that are an Ability Score Improvement line: they are answered by a feat, never by adding the line. */
  feats?: ReadonlySet<string>;
};

/** A custom origin is typed: no link, and not a link the viewer cannot see (a redacted one keeps its book). */
export const isCustomOrigin = (origin: PcOrigin | undefined): origin is PcOrigin =>
  origin !== undefined && origin.catalogId === undefined && origin.book === undefined;

/** The stop a decision key sits on, or `undefined` when its level is not held (the note is stale). */
function stopOfDecision(decision: string, held: ReadonlySet<number>, build: PcBuild): StopKey | undefined {
  const level = /^level:(\d+):/.exec(decision);
  if (level) return held.has(Number(level[1])) ? `level:${Number(level[1])}` : undefined;
  if (decision.startsWith("untracked:")) return "untracked";
  if (decision === "hp") {
    const records = (build.levels ?? []).filter(record => held.has(record.level));
    const last = records.at(-1);
    return last ? `level:${last.level}` : "origin";
  }
  return "origin";
}

const kindWord: Record<CustomPart, string> = { class: "class", subclass: "subclass", species: "species", background: "background" };
const stateWord = (state: PcCatalogState) => state === "removed" ? "was removed from the Compendium" : "changed in the Compendium";

/**
 * The marks of a build, in the order the Custom choices list shows them: typed origins, stored notes,
 * counters made manual, changed entries. A note whose decision no longer exists is left out (the next
 * save from Build drops it).
 */
export function customMarks(source: MarkSource, context: MarkContext): CustomMark[] {
  const { build } = source;
  const total = pcTotalLevel(build);
  const records = (build.levels ?? []).filter(record => record.level >= 1 && record.level <= total);
  const held = new Set(records.map(record => record.level));
  const marks: CustomMark[] = [];

  /** The stop where a class reaches the given class level. */
  const atClassLevel = (classId: PcClassId, level: number): StopKey => {
    const record = records.find(candidate => candidate.classId === classId && context.classLevels[`level:${candidate.level}`] === level);
    return record ? `level:${record.level}` : "untracked";
  };
  const keyOn = (stop: StopKey, rest: string) => stop === "untracked" ? `untracked:${rest}` : `${stop}:${rest}`;

  for (const entry of build.classes) {
    if (isCustomOrigin(entry.origin)) {
      const stop = atClassLevel(entry.id, 1);
      marks.push({
        decision: keyOn(stop, stop === "untracked" ? `class:${entry.id}` : "class"), kind: "custom", stop,
        label: `Class: ${entry.origin.name} (typed)`, back: { kind: "link", part: "class", classId: entry.id },
      });
    }
    if (isCustomOrigin(entry.subclass)) {
      // A typed subclass sits where the class says it arrives; the first level it could be taken is not known here.
      const stop = atClassLevel(entry.id, entry.level);
      marks.push({
        decision: keyOn(stop, stop === "untracked" ? `subclass:${entry.id}` : "subclass"), kind: "custom", stop,
        label: `Subclass: ${entry.subclass.name} (typed)`, back: { kind: "link", part: "subclass", classId: entry.id },
      });
    }
  }
  for (const part of ["species", "background"] as const) {
    const origin = build[part];
    if (!isCustomOrigin(origin)) continue;
    marks.push({
      decision: `origin:${part}`, kind: "custom", stop: "origin",
      label: `${kindWord[part][0].toUpperCase()}${kindWord[part].slice(1)}: ${origin.name} (typed)`, back: { kind: "link", part },
    });
  }
  // A Compendium background's customized parts, each its own way back; a typed background's parts are simply its own.
  const background = build.background;
  if (background && (background.catalogId !== undefined || background.book !== undefined)) {
    for (const part of ["abilities", "feat", "proficiencies"] as const) {
      if (!hasCustomPart(background.custom, part)) continue;
      marks.push({ decision: `origin:background:${part}`, kind: "customized", stop: "origin", label: customPartLabel(build, background, part), back: { kind: "standard", part } });
    }
  }

  for (const note of build.customNotes ?? []) {
    const stop = stopOfDecision(note.decision, held, build);
    if (stop === undefined) continue;
    marks.push({ decision: note.decision, kind: note.kind, label: note.label, stop, back: backOf(note, source, context.feats?.has(note.decision) ?? false) });
  }

  for (const counter of context.detached ?? []) {
    marks.push({
      decision: counter.key, kind: "counter", stop: counter.stop, label: `${counter.label}: a counter of your own`,
      back: { kind: "follow", line: counter.key },
    });
  }

  for (const [ref, state] of Object.entries(source.catalogStates ?? {}) as [PcOriginRef, PcCatalogState][]) {
    if (state === "current" || !/^(class|subclass):|^(species|background)$/.test(ref)) continue;
    const classId = ref.includes(":") ? ref.slice(ref.indexOf(":") + 1) as PcClassId : undefined;
    const name = ref === "species" || ref === "background" ? build[ref]?.name
      : ref.startsWith("class:") ? build.classes.find(entry => entry.id === classId)?.origin.name
        : build.classes.find(entry => entry.id === classId)?.subclass?.name;
    if (name === undefined) continue;
    const stop = classId === undefined ? "origin" : atClassLevel(classId, ref.startsWith("class:") ? 1 : build.classes.find(entry => entry.id === classId)?.level ?? 1);
    marks.push({ decision: ref, kind: "moved", stop, label: `${name}: changed in the Compendium (${stateWord(state)})`, back: { kind: "review", ref } });
  }
  return marks;
}

const ABILITY_WORDS = { str: "STR", dex: "DEX", con: "CON", int: "INT", wis: "WIS", cha: "CHA" } as const;

/** What a customized part of the background holds, in words. */
function customPartLabel(build: PcBuild, background: PcOrigin, part: BackgroundPart): string {
  const custom = background.custom ?? {};
  if (part === "abilities") {
    const placed = (custom.abilities ?? []).map(({ ability, amount }) => `${ABILITY_WORDS[ability]} +${amount}`).join(", ");
    return `${background.name}: increases to any ability${placed ? ` (${placed})` : ""}`;
  }
  if (part === "feat") {
    const feat = build.features.find(feature => feature.id === custom.feat);
    return `${background.name}: ${feat ? feat.name : "another feat"} in place of its feat`;
  }
  const chosen = [...(custom.skills ?? []).map(skill => skill.replace(/\b\w/g, letter => letter.toUpperCase())), ...custom.tools ?? []];
  return `${background.name}: other proficiencies${chosen.length > 0 ? ` (${chosen.join(", ")})` : ""}`;
}

function backOf(note: PcCustomNote, source: MarkSource, feat: boolean): MarkBack {
  if (note.kind === "typedValue") {
    const sum = source.conModifier === undefined ? undefined : recordedHitPoints(source.build, source.conModifier);
    return sum === undefined ? { kind: "rewalk" } : { kind: "derive", total: sum };
  }
  if (note.kind === "outsideList") return { kind: "reopen" };
  // A choice (`…:choice.<key>` or a typed `…:choice:<option>:<key>`) has no plan line to add: it is simply open again.
  return feat || /:choice[.:]/.test(note.decision) ? { kind: "drop" } : { kind: "clear" };
}

const OUTSIDE_PREFIX = "feature-outside-";

/**
 * The id of the feature an option picked outside a choice's list becomes (design §5). It is named after the
 * choice's decision key, so the `outsideList` note finds its feature without a field of its own: a standard
 * answer removes it, and no choice counts it as an answer. A key too long for an id is hashed.
 */
export function outsideFeatureId(decision: string): PcFeatureId {
  if (OUTSIDE_PREFIX.length + decision.length <= PC_LIMITS.localId) return `${OUTSIDE_PREFIX}${decision}` as PcFeatureId;
  let hash = 0x811c9dc5;
  for (const char of decision) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193) >>> 0;
  return `${OUTSIDE_PREFIX}${decision.slice(0, PC_LIMITS.localId - OUTSIDE_PREFIX.length - 9)}#${hash.toString(36)}` as PcFeatureId;
}

/** Whether a feature is an option picked outside a choice's list. One saved before such features were named is not recognised. */
export const isOutsideFeature = (feature: Pick<PcFeature, "id">) => feature.id.startsWith(OUTSIDE_PREFIX);

/**
 * The save that takes the standard answers to these decisions: their notes go, and so does each feature an
 * outside pick made for them (the standard answer replaces the outside one). A feature that cannot be
 * identified (picked before features were named after their decision) stays.
 */
export function withStandardAnswers(build: PcBuild, decisions: ReadonlySet<string>): PcBuild {
  if (decisions.size === 0) return build;
  const kept = withNotes(build, (build.customNotes ?? []).filter(note => !decisions.has(note.decision)));
  return [...decisions].reduce((result, decision) => removeFeature(result, outsideFeatureId(decision)), kept);
}

/** The build with one decision's note removed (the way back for a set-aside or an outside-the-list answer). */
export function withoutNote(build: PcBuild, decision: string): PcBuild {
  return withNotes(build, (build.customNotes ?? []).filter(note => note.decision !== decision));
}

/** The build with exactly these notes: none leaves the key out, as a build that never had one. */
export function withNotes(build: PcBuild, notes: readonly PcCustomNote[]): PcBuild {
  const others: PcBuild = { ...build };
  delete others.customNotes;
  return notes.length > 0 ? { ...others, customNotes: [...notes] } : others;
}

/** The build with a note stored for its decision, replacing the one it had. */
export function withNote(build: PcBuild, note: PcCustomNote): PcBuild {
  const rest = (build.customNotes ?? []).filter(entry => entry.decision !== note.decision);
  return { ...build, customNotes: [...rest, { ...note, label: note.label.slice(0, 200) }] };
}

/**
 * The notes that still describe a decision of this build. A note for a level that was removed is
 * dropped, so the next save from Build does not keep it.
 */
export function liveNotes(build: PcBuild): PcCustomNote[] {
  const total = pcTotalLevel(build);
  const held = new Set((build.levels ?? []).filter(record => record.level >= 1 && record.level <= total).map(record => record.level));
  return (build.customNotes ?? []).filter(note => stopOfDecision(note.decision, held, build) !== undefined);
}

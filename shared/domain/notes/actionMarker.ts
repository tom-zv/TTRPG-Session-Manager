import { isSupportedSystem } from "../encounters/coreEncounter.js";
import type { NoteAction, NoteActionForm, NoteEffect, NoteEffectType, ParseResult } from "./types.js";

export const MAX_EFFECTS_PER_ACTION = 10;
export const MAX_LABEL_LENGTH = 80;

const MAX_ID = 2_147_483_647;

/** Effect types an action may hold only once: a second one would replace the first at run time. */
const SINGLE_EFFECT_TYPES: readonly NoteEffectType[] = ["playlist", "ambience", "encounter"];

/** The first " :: " (a "::" with whitespace on both sides); a body may also start with ":: ". */
const LABEL_SEPARATOR = /(?:^|\s)::(?:\s|$)/;

const DIGITS = /^[0-9]+$/;
const LINE_BREAK = /[\r\n]/;

type OptionalLabel = { labelOptional: boolean };

/** A positive id: digits only, 1 to 2147483647. */
function parseId(text: string): number | null {
  if (!DIGITS.test(text)) return null;
  const value = Number(text);
  return value >= 1 && value <= MAX_ID ? value : null;
}

/** A 0-based playlist track index that can be represented without losing precision. */
function parseTrackIndex(text: string): number | null {
  if (!DIGITS.test(text)) return null;
  const value = Number(text);
  return Number.isSafeInteger(value) ? value : null;
}

function fail<T>(error: string): ParseResult<T> {
  return { ok: false, error };
}

export function parseEffect(text: string): ParseResult<NoteEffect> {
  const trimmed = text.trim();
  const colon = trimmed.indexOf(":");
  if (colon < 0) return fail(`Effect '${trimmed}' must look like type:id`);

  const type = trimmed.slice(0, colon);
  const target = trimmed.slice(colon + 1);
  const invalidId = (idText: string) => fail<NoteEffect>(`${type}: '${idText}' is not a valid id`);

  switch (type) {
    case "playlist": {
      const at = target.indexOf("@");
      const idText = at < 0 ? target : target.slice(0, at);
      const id = parseId(idText);
      if (id === null) return invalidId(idText);
      if (at < 0) return { ok: true, value: { type, id } };

      const indexText = target.slice(at + 1);
      const trackIndex = parseTrackIndex(indexText);
      if (trackIndex === null) return fail(`playlist: '${indexText}' is not a valid track index`);
      return { ok: true, value: { type, id, trackIndex } };
    }
    case "ambience": {
      const at = target.indexOf("@");
      const idText = at < 0 ? target : target.slice(0, at);
      const id = parseId(idText);
      if (id === null) return invalidId(idText);
      if (at < 0) return { ok: true, value: { type, id } };

      const fileIds: number[] = [];
      for (const fileText of target.slice(at + 1).split(",")) {
        const fileId = parseId(fileText);
        if (fileId === null) return fail(`ambience: '${fileText}' is not a valid file id`);
        if (fileIds.includes(fileId)) return fail(`ambience: file ${fileId} is listed twice`);
        fileIds.push(fileId);
      }
      return { ok: true, value: { type, id, fileIds } };
    }
    case "sfx":
    case "macro": {
      const id = parseId(target);
      if (id === null) return invalidId(target);
      return { ok: true, value: { type, id } };
    }
    case "encounter": {
      const slash = target.indexOf("/");
      if (slash < 0) return fail(`encounter: '${target}' must look like system/id`);
      const system = target.slice(0, slash);
      const idText = target.slice(slash + 1);
      if (!isSupportedSystem(system)) return fail(`encounter: unknown system '${system}'`);
      const id = parseId(idText);
      if (id === null) return invalidId(idText);
      return { ok: true, value: { type, system, id } };
    }
    default:
      return fail(`Unknown effect '${type}'`);
  }
}

export function formatEffect(effect: NoteEffect): string {
  switch (effect.type) {
    case "playlist":
      return effect.trackIndex === undefined
        ? `playlist:${effect.id}`
        : `playlist:${effect.id}@${effect.trackIndex}`;
    case "ambience":
      return effect.fileIds === undefined
        ? `ambience:${effect.id}`
        : `ambience:${effect.id}@${effect.fileIds.join(",")}`;
    case "encounter":
      return `encounter:${effect.system}/${effect.id}`;
    default:
      return `${effect.type}:${effect.id}`;
  }
}

function labelErrors(label: string, { labelOptional }: OptionalLabel): string[] {
  const trimmed = label.trim();
  const errors: string[] = [];
  if (trimmed === "" && !labelOptional) errors.push("Label must not be empty");
  if (trimmed.length > MAX_LABEL_LENGTH) {
    errors.push(`Label must be at most ${MAX_LABEL_LENGTH} characters`);
  }
  if (trimmed.includes("::")) errors.push("Label must not contain '::'");
  if (trimmed.includes("%%")) errors.push("Label must not contain '%%'");
  if (LINE_BREAK.test(label)) errors.push("Label must not contain a line break");
  return errors;
}

function effectListErrors(effects: NoteEffect[]): string[] {
  const errors: string[] = [];
  if (effects.length === 0) errors.push("An action needs at least one effect");
  if (effects.length > MAX_EFFECTS_PER_ACTION) {
    errors.push(`At most ${MAX_EFFECTS_PER_ACTION} effects per action`);
  }
  for (const type of SINGLE_EFFECT_TYPES) {
    if (effects.filter(effect => effect.type === type).length > 1) {
      errors.push(`At most one ${type} per action`);
    }
  }
  return errors;
}

/**
 * Parses what follows "%%ttrpg" or "%%ttrpg]" up to (not including) the closing "%%",
 * i.e. " Label :: playlist:3; ambience:5". With `labelOptional`, " :: sfx:41" is accepted
 * and yields label "".
 */
export function parseActionBody(body: string, options: OptionalLabel): ParseResult<NoteAction> {
  if (LINE_BREAK.test(body)) return fail("An action marker must not contain a line break");

  const separator = LABEL_SEPARATOR.exec(body);
  if (!separator) return fail("Missing ' :: ' between the label and the effects");

  const label = body.slice(0, separator.index).trim();
  const effectsText = body.slice(separator.index + separator[0].length);

  const labelError = labelErrors(label, options)[0];
  if (labelError) return fail(labelError);

  const effects: NoteEffect[] = [];
  if (effectsText.trim() !== "") {
    for (const piece of effectsText.split(";")) {
      if (piece.trim() === "") return fail("Empty effect");
      const parsed = parseEffect(piece);
      if (!parsed.ok) return parsed;
      effects.push(parsed.value);
    }
  }

  const listError = effectListErrors(effects)[0];
  if (listError) return fail(listError);

  return { ok: true, value: { label, effects } };
}

/** Error messages for an action built in code (the editor); [] when valid. */
export function validateAction(action: NoteAction, options: OptionalLabel): string[] {
  const errors = labelErrors(action.label, options);
  for (const effect of action.effects) {
    const parsed = parseEffect(formatEffect(effect));
    if (!parsed.ok) errors.push(parsed.error);
  }
  return [...errors, ...effectListErrors(action.effects)];
}

function formatEffects(effects: NoteEffect[]): string {
  return effects.map(formatEffect).join("; ");
}

/** "%%ttrpg Label :: playlist:3; ambience:5%%" */
export function formatActionMarker(action: NoteAction): string {
  return formatMarkerAs("block", action);
}

/** The marker of a form that is one marker: "%%ttrpg-side Label :: sfx:41%%", "%%ttrpg-shelf …%%" or the plain one. */
export function formatMarkerAs(form: NoteActionForm, action: NoteAction): string {
  const kind = form === "side" || form === "shelf" ? `-${form}` : "";
  return `%%ttrpg${kind} ${action.label.trim()} :: ${formatEffects(action.effects)}%%`;
}

/** "%%ttrpg[%%" */
export function formatLinkOpenMarker(): string {
  return "%%ttrpg[%%";
}

/** "%%ttrpg] Label :: sfx:41%%" or, for an empty label, "%%ttrpg] :: sfx:41%%" */
export function formatLinkCloseMarker(action: NoteAction): string {
  const label = action.label.trim();
  const head = label === "" ? "%%ttrpg]" : `%%ttrpg] ${label}`;
  return `${head} :: ${formatEffects(action.effects)}%%`;
}

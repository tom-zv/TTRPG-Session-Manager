import type { DnD5eEntityDetails, DnD5eEntitySize } from "./entity.js";
import {
  ENTITY_LIMITS,
  validateDnD5eEntityWrite,
  type CreateEntityRequest,
  type UpdateEntityRequest,
} from "./entityValidation.js";
import { isPlainObject } from "../settings.js";
import type { WriteIssue, WriteValidation } from "../../writeValidation.js";

/**
 * A player's on-ramp to their character (Compendium → Entities → My characters): the few fields
 * POST /api/dnd5e/entities/mine?campaignId= needs to create one in that campaign's party, run by the
 * player. From then on the player edits the whole sheet like a GM (PUT /entities/mine/:id, see
 * validateOwnCharacterUpdate) and its inventory.
 */
export interface PlayerCharacterInput {
  name: string;
  size: DnD5eEntitySize;
  ac: number;
  /** Maximum hit points. */
  hp: number;
  /** Walking speed in feet; other speeds on the sheet are kept. */
  speed: number;
  abilityScores: DnD5eEntityDetails["abilityScores"];
  imageUrl: string | null;
}

/** The answer to the create and to a player's update: the sheet as My characters reads it. */
export interface PlayerCharacterResponse {
  entity: DnD5eEntityDetails;
}

export const PLAYER_CHARACTER_SIZES = ["tiny", "small", "medium", "large", "huge", "gargantuan"] as const satisfies readonly DnD5eEntitySize[];
export const ABILITY_KEYS = ["str", "dex", "con", "int", "wis", "cha"] as const;

/** Inclusive bounds for the numbers a player types. */
export const PLAYER_CHARACTER_LIMITS = {
  ac: [0, 99],
  hp: [1, 9999],
  speed: [0, 999],
  abilityScore: [1, 30],
} as const;

export const DEFAULT_PLAYER_CHARACTER: PlayerCharacterInput = {
  name: "",
  size: "medium",
  ac: 10,
  hp: 10,
  speed: 30,
  abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
  imageUrl: null,
};

// Under the u flag a surrogate pair is one code point, so this matches only unpaired surrogates.
const unpairedSurrogate = /\p{Cs}/u;

/** Validates a create or update body. Unknown keys are ignored; text is trimmed; a blank image URL is null. */
export function validatePlayerCharacter(value: unknown): WriteValidation<PlayerCharacterInput> {
  if (!isPlainObject(value)) return { ok: false, issues: [{ path: "", message: "Character data must be an object." }] };
  const issues: WriteIssue[] = [];
  const fail = (path: string, message: string) => {
    issues.push({ path, message });
    return undefined;
  };
  const text = (raw: unknown, path: string, max: number): string | undefined => {
    if (typeof raw !== "string") return fail(path, "Must be text.");
    if (unpairedSurrogate.test(raw)) return fail(path, "Must be valid Unicode text.");
    const trimmed = raw.trim();
    if ([...trimmed].length > max) return fail(path, `Must have at most ${max} characters.`);
    return trimmed;
  };
  const integer = (raw: unknown, path: string, [min, max]: readonly [number, number]): number | undefined =>
    typeof raw === "number" && Number.isInteger(raw) && raw >= min && raw <= max
      ? raw
      : fail(path, `Must be a whole number from ${min} to ${max}.`);

  const name = text(value.name, "name", ENTITY_LIMITS.name);
  if (name === "") fail("name", "Must not be empty.");
  const size = PLAYER_CHARACTER_SIZES.find(candidate => candidate === value.size)
    ?? fail("size", `Must be one of ${PLAYER_CHARACTER_SIZES.join(", ")}.`);
  const ac = integer(value.ac, "ac", PLAYER_CHARACTER_LIMITS.ac);
  const hp = integer(value.hp, "hp", PLAYER_CHARACTER_LIMITS.hp);
  const speed = integer(value.speed, "speed", PLAYER_CHARACTER_LIMITS.speed);
  const rawScores = value.abilityScores;
  const abilityScores = isPlainObject(rawScores)
    ? Object.fromEntries(ABILITY_KEYS.map(key => [
      key,
      integer(rawScores[key], `abilityScores.${key}`, PLAYER_CHARACTER_LIMITS.abilityScore),
    ])) as Partial<PlayerCharacterInput["abilityScores"]>
    : fail("abilityScores", "Must be an object.");
  const imageUrl = value.imageUrl === null || value.imageUrl === undefined
    ? null
    : text(value.imageUrl, "imageUrl", ENTITY_LIMITS.imageUrl);

  if (issues.length > 0) return { ok: false, issues };
  return {
    ok: true,
    value: {
      name: name!,
      size: size!,
      ac: ac!,
      hp: hp!,
      speed: speed!,
      abilityScores: abilityScores as PlayerCharacterInput["abilityScores"],
      imageUrl: imageUrl || null,
    },
  };
}

/** A new player character's template: homebrew, unaligned, walking speed only. */
export function playerCharacterTemplate(input: PlayerCharacterInput): CreateEntityRequest {
  return {
    name: input.name,
    imageUrl: input.imageUrl ?? undefined,
    role: "pc",
    size: input.size,
    ac: input.ac,
    hp: input.hp,
    speeds: { walk: input.speed },
    alignment: "unaligned",
    abilityScores: { ...input.abilityScores },
  };
}

/**
 * The body of PUT /entities/mine/:id: an UpdateEntityRequest, as a GM's edit, except that the
 * character stays a player character and its behaviour settings stay the GM's.
 */
export function validateOwnCharacterUpdate(value: unknown): WriteValidation<UpdateEntityRequest> {
  const result = validateDnD5eEntityWrite(value, "update");
  if (!result.ok) return result;
  const issues: WriteIssue[] = [];
  if (result.value.role !== undefined && result.value.role !== "pc") {
    issues.push({ path: "role", message: "Your character stays a player character." });
  }
  if (result.value.settings !== undefined) {
    issues.push({ path: "settings", message: "Only the GM changes a character's settings." });
  }
  return issues.length > 0 ? { ok: false, issues } : result;
}

import type { EffectRef } from "../../../DTO/effects/library.js";
import { isCompendiumId } from "../../compendiumScope.js";

export function isEffectRef(value: unknown): value is EffectRef {
  if (!value || typeof value !== "object" || Object.keys(value).length !== 3) return false;
  const { kind, id, revision } = value as Record<string, unknown>;
  return (kind === "library" || kind === "spell") && isCompendiumId(id) && isCompendiumId(revision);
}

/** A slot level belongs to a spell. Whether that spell can use it is checked against the record. */
export const validCastLevel = ({ effect, castLevel }: { effect?: unknown; castLevel?: unknown }) => castLevel === undefined
  || isEffectRef(effect) && effect.kind === "spell" && Number.isInteger(castLevel) && Number(castLevel) >= 1 && Number(castLevel) <= 9;

import type { ArtificerSpellDetails } from "shared/DTO/pcSheets/artificer.js";

/** Keep only the server's snapshot fields when copying a printing into a new slot or onto a magic tool. */
export function spellDetails(spell: ArtificerSpellDetails): ArtificerSpellDetails {
  return { details: spell.details, ...("magic" in spell && spell.magic !== undefined && { magic: spell.magic }) };
}

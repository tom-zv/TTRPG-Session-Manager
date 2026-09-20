import {
  HOMEBREW_SPELL_SOURCE, validateSpellInput, type SpellInput,
} from "shared/domain/dnd5e/spell.js";
import { runCompendiumImport } from "./compendium-import.js";

await runCompendiumImport<SpellInput>({
  kind: "spell",
  usage: `Usage
  npm --prefix server run -s import:compendium-spell -- [--dry-run] [file|-]
  npm --prefix server run -s import:compendium-spell -- --example

Create one D&D 5e Compendium spell using the configured server database.
Pass a JSON file relative to the calling directory, or pipe JSON to stdin.
--dry-run validates without connecting to MySQL. An insert prints JSON with insertId and name.
Use import-compendium-spell.prompt.md beside this script to convert a spell block in a web chat.
The same name and source as an existing spell produces a conflict.`,
  example: {
    name: "Lantern Ward",
    source: HOMEBREW_SPELL_SOURCE,
    level: 1,
    school: "abjuration",
    ritual: false,
    concentration: true,
    castingTime: "1 action",
    castingUnit: "action",
    range: "30 feet",
    rangeFeet: 30,
    components: { v: true, s: true, m: false },
    materialConsumed: false,
    duration: "Up to 1 minute",
    description: "One creature you can see within range gains resistance to radiant damage for the duration.",
    higherLevels: "You can target one additional creature for each slot level above 1.",
    classes: ["cleric"],
    damageTypes: [],
    saves: [],
    conditions: [],
    aliases: [],
  },
  validate: input => validateSpellInput(input),
  async insert(input) {
    const { default: spellService } = await import("src/api/compendium/spells/spellService.js");
    // An import is shared and shown, as imported spells are; see shared/domain/compendiumScope.ts.
    const { spell } = await spellService.createSpell(input, { campaignIds: null, hidden: false }, { isGm: true, campaignId: null });
    return spell.id;
  },
});

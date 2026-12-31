import {
  HOMEBREW_SPELL_SOURCE, validateSpellInput, type SpellInput,
} from "shared/domain/dnd5e/spell.js";
import { runCompendiumImport } from "./compendium-import.js";

await runCompendiumImport<SpellInput>({
  kind: "spell",
  usage: `Players in every campaign can see the spell immediately on insert.
For private entries or entries intended for just one campaign, use the in-app Compendium editor.

Supply one D&D 5e JSON object. File paths are relative to the calling directory.
For piped stdin, pass - or omit the file.

Offline validation and example (no database connection)
  npm --prefix server run -s import:compendium-spell -- --example
  npm --prefix server run -s import:compendium-spell -- --dry-run [file|-]
--example prints a sample object. --dry-run prints normalized JSON without saving.
An existing spell with the same name and source causes a conflict.

Insert one spell into the configured server database
  npm --prefix server run -s import:compendium-spell -- [file|-]
A successful insert prints JSON with insertId and name. Open /compendium?spell=<insertId>.
See import-compendium-spell.prompt.md beside this script for conversion instructions.`,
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
    cast: {
      steps: [{ targets: { who: "creatures", count: { base: 1, perLevel: 1 } }, test: null, results: [{ on: "always", kind: "effect" }] }],
      effect: {
        duration: { kind: "minutes", count: 1, anchor: "source", boundary: "start" },
        reminders: [{ context: "damage", text: "Resistance to radiant damage." }],
      },
    },
  },
  validate: input => validateSpellInput(input),
  async insert(input) {
    const { default: spellService } = await import("src/api/compendium/spells/spellService.js");
    // An import is shared and shown, as imported spells are; see shared/domain/compendiumScope.ts.
    const { spell } = await spellService.createSpell(input, { campaignIds: null, hidden: false }, { isGm: true, campaignId: null });
    return spell.id;
  },
});

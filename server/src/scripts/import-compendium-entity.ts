import { SPELLCASTING_DISPLAYS, SPELL_FREQUENCIES } from "shared/domain/encounters/dnd5e/entity.js";
import {
  BUILT_IN_ENTITY_VOCABULARY,
  validateDnD5eEntityWrite,
  type CreateEntityRequest,
} from "shared/domain/encounters/dnd5e/entityValidation.js";
import { dnd5eEntityToWriteDb } from "src/api/compendium/entities/dnd5e/dnd5eEntityTransformer.js";
import { runCompendiumImport } from "./compendium-import.js";

const usage = `Players in every campaign can see the entity immediately on insert.
For private entries or entries intended for just one campaign, use the in-app Compendium editor.

Supply one D&D 5e JSON object. File paths are relative to the calling directory.
For piped stdin, pass - or omit the file.

Offline validation and example (no database connection)
  npm --prefix server run -s import:compendium-entity -- --example
  npm --prefix server run -s import:compendium-entity -- --dry-run [file|-]
--example prints a sample object. --dry-run prints normalized JSON without saving.
The dry run uses only built-in vocabulary. An insert checks stored terms, including GM additions.

Insert one homebrew entity using server/.env and DB_* environment variables
  npm --prefix server run -s import:compendium-entity -- [file|-]
A successful insert prints JSON with insertId and name. Open /compendium?entity=<insertId>.
Errors go to stderr with a nonzero exit code.
See import-compendium-entity.prompt.md beside this script for conversion instructions.

Converting a Homebrewery or other stat block
  1. Use --example as the shape for a single JSON object.
  2. Extract the creature's actual statistics and rules. Drop layout markup and use
     plain text for descriptions, keeping paragraphs and any mechanical qualifiers.
  3. Use integer AC, average HP, ability scores and speeds in feet. Keep the HP dice
     expression in hpFormula, CR as text (e.g. "1/4"), and passive Perception separate from senses.
  4. Put stats in their dedicated fields and actual features in traits. Omit descriptive subtitles.
     Put active abilities in actions with actionType "action", "bonus action", "reaction",
     "legendary", "lair", or the source's other section name.
  5. Run --dry-run and check the normalized result against the source before inserting.

Use role "creature" for monsters or "npc" for reusable NPCs. Omit unknown optional
fields. The validator supplies app defaults for missing basic statistics, so provide all
statistics present in the source. Damage modifiers have {damageType, conditionNote?},
and condition immunities have {conditionName, conditionNote?}.
For slot-based spells, set spellcasting[].levels to [{level, slots?, spells}] instead of
or alongside frequencyGroups. Each spell has {name, source?, note?}.
Spellcasting display sections: ${SPELLCASTING_DISPLAYS.join(", ")}.
Spell frequencies: ${SPELL_FREQUENCIES.join(", ")}.
See shared/domain/encounters/dnd5e/entity.ts and entityValidation.ts for the full write contract.`;

const example = {
  name: "Lantern Mireling",
  role: "creature",
  size: "small",
  creatureType: "fey",
  alignment: "neutral",
  ac: 13,
  hp: 22,
  hpFormula: "5d6 + 5",
  speeds: { walk: 25, swim: 30 },
  abilityScores: { str: 8, dex: 16, con: 12, int: 10, wis: 14, cha: 11 },
  cr: "1/2",
  saves: { dex: "+5" },
  skills: { perception: "+4", stealth: "+5" },
  passivePerception: 14,
  senses: ["darkvision 60 ft."],
  languages: ["Sylvan"],
  resistances: [{ damageType: "cold" }],
  conditionImmunities: [{ conditionName: "charmed" }],
  traits: [{ name: "Amphibious", description: "The mireling can breathe air and water." }],
  actions: [{
    name: "Reed Dagger",
    actionType: "action",
    description: "Melee Weapon Attack: +5 to hit, reach 5 ft., one target. Hit: 5 (1d4 + 3) piercing damage.",
  }],
  spellcasting: [{
    name: "Innate Spellcasting",
    ability: "wis",
    saveDc: 12,
    descriptions: [],
    frequencyGroups: [{ frequency: "will", spells: [{ name: "Dancing Lights" }] }],
  }],
} satisfies CreateEntityRequest;

await runCompendiumImport<CreateEntityRequest>({
  kind: "entity",
  usage,
  example,
  async validate(input, dryRun) {
    // A real insert checks the stored terms (GM-added ones included); --dry-run has no database.
    if (dryRun) return validateDnD5eEntityWrite(input, "create", BUILT_IN_ENTITY_VOCABULARY);
    const { default: entityService } = await import("src/api/compendium/entities/entityService.js");
    return validateDnD5eEntityWrite(input, "create", await entityService.entityVocabulary());
  },
  async insert(entity) {
    const { default: entityService } = await import("src/api/compendium/entities/entityService.js");
    // Like other imports: in every campaign and shown.
    const { insertId } = await entityService.insertEntity(
      "dnd5e", dnd5eEntityToWriteDb(entity), { campaignIds: null, hidden: false }, { isGm: true, campaignId: null }
    );
    return insertId;
  },
});

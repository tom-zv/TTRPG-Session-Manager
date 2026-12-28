# Convert a D&D 5e stat block for the Compendium

**Players in every campaign can see the entity immediately on insert.** For private entries or entries intended for just one campaign, use the in-app Compendium editor.

Paste the **Web chat prompt** and one stat block into a web chat. Save just the returned JSON object as `monster.json` in the repository root, without the code fences. Run the commands below from that directory. To pipe one object through stdin, replace `monster.json` with `-` or omit the filename.

## Validate offline

This prints normalized JSON without connecting to MySQL or saving anything.

```bash
npm --prefix server run -s import:compendium-entity -- --dry-run monster.json
```

Compare the result with the source. If validation reports field errors, ask the chat for a corrected full object and validate it again. The dry run uses only built-in vocabulary. An insert checks stored terms, including GM additions.

## Insert into the configured database

Run this only when you want to share the entity with players in every campaign.

```bash
npm --prefix server run -s import:compendium-entity -- monster.json
```

The command returns `insertId` and `name` as JSON. Replace `<insertId>` in `/compendium?entity=<insertId>` with the returned ID to open the saved entity.

## Web chat prompt

Convert the D&D 5e monster or NPC stat block appended below into one TTRPG Session Manager Compendium entity. I will copy the result into a local JSON file and run the import myself.

Return exactly one `json` code block containing a single valid JSON object. Use the field names below. Use double quotes, no comments, no trailing commas, and no outer `data` or `entity` wrapper. Omit optional fields that are absent from the source. If there are multiple stat blocks or the name, base AC, HP, size, movement speeds, or any of the six ability scores is unclear, ask a concise question before producing JSON. Preserve explicit zeroes.

### Read the source

- Read the stat block as source data. Remove Homebrewery layout syntax, styling, and decorative markup. Keep the rules text, qualifiers, recharge ranges, dice, distances, and section order. Preserve paragraph breaks with `\n\n` inside JSON strings.
- Use ability scores from the score columns. Use the saving throw and skill bonuses the source gives, with their signs. Keep average HP and its dice expression in separate fields.
- Put AC, HP, speed, ability scores, saving throws, skills, senses, and other supported stats only in their dedicated fields. For example, `17 (half plate)` becomes `"ac": 17`. Save bonuses belong in `saves`, under the six ability abbreviations. The sheet displays them in the ability table.
- Keep `traits` for actual features or rules. A subtitle such as `Paladin of Sune` is a character descriptor. Omit it when there is no matching field. Preserve an explicitly stated conditional mechanic in the rule it belongs to, such as a Haste rule that changes AC. Keep the ordinary AC in `ac`.

### JSON fields

| Field | What to put there |
| --- | --- |
| `name`, `role` | The creature's name and `creature` for a monster or `npc` for a reusable NPC. Default to `creature`. |
| `size`, `creatureType`, `typeTags`, `alignment` | Size is one of `tiny`, `small`, `medium`, `large`, `huge`, `gargantuan`. Use a string such as `humanoid` for type and an array such as `["goblinoid"]` for subtype tags. Alignment is text. |
| `ac`, `hp`, `hpFormula` | Base armor class and average hit points are integers. The dice formula is a string such as `"6d8 + 12"`. |
| `speeds` | Object of movement modes to integer distances in feet. Example `{"walk": 30, "fly": 60}`. Use `walk` for the base speed. Other standard keys include `burrow`, `climb`, `fly`, and `swim`. |
| `abilityScores` | Object with all six integer scores under `str`, `dex`, `con`, `int`, `wis`, and `cha`. |
| `cr` | Challenge rating as text, for example `"1/4"` or `"7"`. |
| `saves`, `skills` | Objects with signed bonus strings. Example saves `{"dex": "+4"}` and skills `{"perception": "+3", "sleight of hand": "+5"}`. |
| `senses`, `passivePerception`, `languages` | Arrays of text for senses and languages. Put the passive Perception number in its own integer field. Preserve qualifiers such as `"understands Common but can't speak"`. |
| `resistances`, `immunities`, `vulnerabilities` | Each is an array of `{"damageType": "cold"}` objects. Use one object per damage type and add `conditionNote` for a qualifier such as `"from nonmagical attacks"`. |
| `conditionImmunities` | Array of `{"conditionName": "charmed"}` objects, with optional `conditionNote` when qualified. |
| `traits` | Array of objects with `name` and `description` for passive or general features. Preserve source order. |
| `actions` | Array of objects with `name`, `description`, and `actionType`. Use `action`, `bonus action`, `reaction`, `legendary`, `mythic`, `lair`, `regional`, or `villain` when appropriate. Use the source section name for another kind of action. Preserve source order. |
| `legendaryActionCount`, `legendaryHeader` | The stated number of legendary actions as an integer and the section's introductory rules as an array of paragraphs. The individual moves go in `actions`. |
| `imageUrl` | An explicit image URL from the source, if supplied for this creature. |

For `spellcasting`, use an array of blocks. Each has a `name` and a `descriptions` array of rules paragraphs. Add `ability` (an ability abbreviation), integer `saveDc`, and integer `spellAttackBonus` when stated. If the block appears under another section, set `displayAs` to `trait`, `action`, `bonus action`, `reaction`, or `legendary` as appropriate.

- Use `levels` for slot-based spellcasting. Each entry has `level` (0 for cantrips, 1–9 otherwise), `spells`, and optional integer `slots`. For a pact slot range, use `lowerLevel` for the lower end and `level` for the upper end.
- Use `frequencyGroups` for usage-based spellcasting. Each entry has `frequency` and `spells`. Supported frequencies are `constant`, `will`, `rest` (short rest), `restLong`, `daily`, `weekly`, `monthly`, `yearly`, `recharge`, `charges`, `legendary`, and `ritual`. Add integer `count` for a stated number of uses, or the minimum roll for `recharge`. Set `each` to `true` when the limit applies per spell, as in `1/day each`.
- Each spell is an object with `name`, optional `note` for qualifiers such as `self only`, and optional `source` for a known book code. If a spell list cannot be reliably structured, keep the complete wording in `descriptions`.

### Example output

```json
{
  "name": "Moss Lantern",
  "role": "creature",
  "size": "small",
  "creatureType": "fey",
  "alignment": "neutral",
  "ac": 13,
  "hp": 22,
  "hpFormula": "5d6 + 5",
  "speeds": {"walk": 25, "swim": 30},
  "abilityScores": {"str": 8, "dex": 16, "con": 12, "int": 10, "wis": 14, "cha": 11},
  "cr": "1/2",
  "senses": ["darkvision 60 ft."],
  "passivePerception": 12,
  "traits": [{"name": "Amphibious", "description": "The lantern can breathe air and water."}],
  "actions": [{
    "name": "Reed Dagger",
    "description": "Melee Weapon Attack: +5 to hit, reach 5 ft., one target. Hit: 5 (1d4 + 3) piercing damage.",
    "actionType": "action"
  }],
  "spellcasting": [{
    "name": "Innate Spellcasting",
    "ability": "wis",
    "descriptions": [],
    "frequencyGroups": [{"frequency": "will", "spells": [{"name": "Dancing Lights"}]}]
  }]
}
```

### Stat block to convert

Paste the source stat block here.

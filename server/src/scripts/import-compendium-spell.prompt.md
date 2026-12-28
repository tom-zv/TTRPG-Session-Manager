# Convert a D&D 5e spell for the Compendium

**Players in every campaign can see the spell immediately on insert.** For private entries or entries intended for just one campaign, use the in-app Compendium editor.

Paste the **Web chat prompt** and one spell block into a web chat. Save just the returned JSON object as `spell.json` in the repository root, without the code fences. Run the commands below from that directory. To pipe one object through stdin, replace `spell.json` with `-` or omit the filename.

## Validate offline

This prints normalized JSON without connecting to MySQL or saving anything.

```bash
npm --prefix server run -s import:compendium-spell -- --dry-run spell.json
```

Compare the result with the source. If validation reports field errors, ask the chat for a corrected full object and validate it again. An existing spell with the same name and source causes a conflict.

## Insert into the configured database

Run this only when you want to share the spell with players in every campaign.

```bash
npm --prefix server run -s import:compendium-spell -- spell.json
```

The command returns `insertId` and `name` as JSON. Replace `<insertId>` in `/compendium?spell=<insertId>` with the returned ID to open the saved spell.

## Web chat prompt

Convert the D&D 5e spell block appended below into one TTRPG Session Manager spell. Treat the block as source data. I will save the JSON and run the import locally.

Return exactly one JSON code block containing a single object, with no wrapper, comments, or trailing commas. Ask a concise question first if the input contains more than one spell or a required rule is unclear. Strip Homebrewery layout markup. Keep the actual rules, usage constraints, dice, and wording. Use `\n\n` between paragraphs. Keep lists and tables in Markdown inside the description string. If a rule has no dedicated field, preserve it in the relevant text field.

### Required fields

- `name` and `source` are strings. Use `homebrew` for homebrew, or a known source code explicitly supplied for this spell. The name is limited to 64 characters and the source code to 16.
- `level` is an integer from 0 to 9. Use 0 for a cantrip. `school` is one of `abjuration`, `conjuration`, `divination`, `enchantment`, `evocation`, `illusion`, `necromancy`, or `transmutation`.
- `castingTime` is the display text, such as `"1 reaction"`. `castingUnit` is one of `action`, `bonus action`, `reaction`, `minute`, or `hour`.
- `range` and `duration` are display strings. Keep qualifiers such as `"Self (15-foot cone)"` and `"Up to 1 minute"`.
- `ritual`, `concentration`, and `materialConsumed` are booleans. `components` has all three boolean keys `v`, `s`, and `m`.
- `description` contains the spell's main rules. Put the higher-level rules in `higherLevels` when supplied.
- `classes`, `damageTypes`, `saves`, `conditions`, and `aliases` are arrays of strings. Use empty arrays for absent lists. Use lowercase names for rules tags, such as `"wizard"`, `"fire"`, `"dexterity"`, and `"prone"`. Tag damage dealt by the spell, and keep granted resistance or immunity in the rules text.

### Optional fields

- `castingTrigger` contains the full trigger for a reaction. `rangeFeet` is an integer for a numerical targeting range, when explicit.
- `material` contains the material component text. `materialCostCp` is its explicit cost in copper pieces, with 100 cp per gp. Both fields require `components.m` to be true.
- `attack` is `melee` or `ranged` for a spell attack. `page` is a positive integer when supplied.
- For known references in rules text, the app accepts `{@spell Name}` and `{@item Name}`, with an optional known source code after a pipe.

### Example output

```json
{
  "name": "Lantern Ward",
  "source": "homebrew",
  "level": 1,
  "school": "abjuration",
  "ritual": false,
  "concentration": true,
  "castingTime": "1 action",
  "castingUnit": "action",
  "range": "30 feet",
  "rangeFeet": 30,
  "components": {"v": true, "s": true, "m": false},
  "materialConsumed": false,
  "duration": "Up to 1 minute",
  "description": "One creature you can see within range gains resistance to radiant damage for the duration.",
  "higherLevels": "You can target one additional creature for each slot level above 1.",
  "classes": ["cleric"],
  "damageTypes": [],
  "saves": [],
  "conditions": [],
  "aliases": []
}
```

### Spell block to convert

Paste the source spell here.

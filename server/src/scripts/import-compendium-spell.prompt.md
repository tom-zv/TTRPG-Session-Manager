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
- `classes`, `damageTypes`, `saves`, `conditions`, and `aliases` are arrays of strings. Use empty arrays for absent lists. Use lowercase names for rules tags, such as `"wizard"`, `"fire"`, `"dexterity"`, and `"prone"`. Tag damage dealt by the spell, and keep granted resistance or immunity in the rules text. The app adds the damage types, saves, conditions and attack that `cast` states.
- `cast` says what casting does: `steps` in order, and optionally the `effect` that stays. Use `{"steps": []}` when a cast has nothing to roll or track. The types are in `shared/domain/dnd5e/spellCast.ts`, and everything here can be edited in the app later.

### `cast`

Each step has `targets`, `test` and `results`:

- `targets` is `{"who": "self"}`, or `{"who": "creatures", "count": {"base": 3, "perLevel": 1}}`. Use `"count": null` for everyone in an area.
- `test` is `null`, `{"kind": "attack", "reach": "melee" | "ranged"}`, `{"kind": "save", "ability": "dex"}` or `{"kind": "hp", "atMost": 100}`.
- A result has `on`: `always` without a test, `landed` for a hit or failed save, `resisted` for the opposite. Its `kind` is one of:
  - `damage` with `damageTypes` and `amount`, plus `"half": true` when a successful save halves it.
  - `heal` or `tempHp` with `amount`.
  - `effect`, which leaves the spell's `effect`.
- An `amount` has `dice` (`{"base": 8, "sides": 6, "perLevel": 1}`), `flat` (`{"base": 5}`), `"modifier": true` for the spellcasting modifier, or several of them. `perLevel` is what each higher slot level adds. Leave it out when nothing grows. `"orSides": 12` inside `dice` names a bigger die that the table rolls instead in some cases. Say in `note` when.
- A second attack or save is a second step. What happens once the spell has ended on a creature is a step with `"when": ["ends"]`.
- `note`, beside `steps`, is an optional short text (up to 300 characters) shown while the cast is filled in: what the table must know to resolve it that no step can say, such as "Constructs save with disadvantage."

The `effect` needs a `duration`: `{"kind": "manual"}`, or `{"kind": "minutes", "count": 10, "anchor": "source", "boundary": "start"}` (also `rounds`). It can have `conditions` (`[{"name": "paralyzed"}]`) and `reminders` (`[{"context": "active", "text": "..."}]`). Three optional fields say how it ends:

- `"endsWithoutTempHp": true` when the spell ends once the target has no temporary HP left.
- `"losesTempHp": true` when the temporary HP it gave go as it ends.
- `afterwards` is a short text (up to 300 characters) that the table reads when it ended: what to do that no step can say, such as "The summoned creature disappears. Take it off the board."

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
  "aliases": [],
  "cast": {
    "steps": [{"targets": {"who": "creatures", "count": {"base": 1, "perLevel": 1}}, "test": null, "results": [{"on": "always", "kind": "effect"}]}],
    "effect": {
      "duration": {"kind": "minutes", "count": 1, "anchor": "source", "boundary": "start"},
      "reminders": [{"context": "damage", "text": "Resistance to radiant damage."}]
    }
  }
}
```

### Spell block to convert

Paste the source spell here.

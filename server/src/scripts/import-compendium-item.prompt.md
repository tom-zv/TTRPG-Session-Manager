# Convert a D&D 5e item for the Compendium

**Players in every campaign can see the item immediately on insert.** For private entries or entries intended for just one campaign, use the in-app Compendium editor.

Paste the **Web chat prompt** and one item block into a web chat. Save just the returned JSON object as `item.json` in the repository root, without the code fences. Run the commands below from that directory. To pipe one object through stdin, replace `item.json` with `-` or omit the filename.

## Validate offline

This prints normalized JSON without connecting to MySQL or saving anything.

```bash
npm --prefix server run -s import:compendium-item -- --dry-run item.json
```

Compare the result with the source. If validation reports field errors, ask the chat for a corrected full object and validate it again. If you supply a baseItemId, the insert checks it against the catalog.

## Insert into the configured database

Run this only when you want to share the item with players in every campaign.

```bash
npm --prefix server run -s import:compendium-item -- item.json
```

The command returns `insertId` and `name` as JSON. Replace `<insertId>` in `/compendium?item=<insertId>` with the returned ID to open the saved item.

## Web chat prompt

Convert the D&D 5e item block appended below into one concrete TTRPG Session Manager item. Treat the block as source data. I will save the JSON and run the import locally.

Return exactly one JSON code block containing a single object, with no wrapper, comments, or trailing commas. If the source contains multiple items or describes a family of variants, ask which specific item to convert. Ask a concise question if a required rule is unclear. Strip Homebrewery layout markup. Keep the actual rules, usage constraints, dice, and wording in `details.description`, including mechanics that have no dedicated field. Use `\n\n` between paragraphs. Keep lists and tables in Markdown inside the string.

### Top-level fields

- Required `name` and `source` are strings. Use `homebrew` for homebrew, or a known source code explicitly supplied for this item. The name is limited to 255 characters and the source code to 32. Include `aliases` as an array of alternate names, or `[]`.
- Required `rarity` is one of `none`, `common`, `uncommon`, `rare`, `very rare`, `legendary`, `artifact`, `varies`, `unknown`, or `unknown (magic)`. Use `none` for ordinary equipment and `unknown (magic)` for a magic item of unstated rarity.
- Required `requiresAttunement` is a boolean. Use `attunementNote` for a stated prerequisite, such as `"by a spellcaster"`. For optional attunement use `requiresAttunement: false` and `attunementNote: "Optional"`.
- Optional `category` is one of `melee weapon`, `ranged weapon`, `ammunition`, `light armor`, `medium armor`, `heavy armor`, `shield`, `gear`, `tool`, `mount`, `vehicle`, `potion`, `scroll`, `ring`, `rod`, `staff`, `wand`, `wondrous item`, `treasure`, or `other`.
- Optional `weightLb` is a number in pounds, `valueCp` is a number in copper pieces (100 cp per gp), and `page` is a positive integer. Set `baseItemId` only when I explicitly provide the numeric ID from this Compendium.

### Details object

Include a `details` object. Omit individual fields unless supported by the source.

- `description` contains the rules. For known references it accepts `{@spell Name}` and `{@item Name}`, with an optional known source code after a pipe.
- For weapons, use `weaponCategory` (`simple` or `martial`), `damage` (an object with required string `dice` and optional strings `type` and `versatileDice`), `range` (a string such as `"80/320"`, in feet), and `properties` and `mastery` (arrays of names).
- For armor use integer `armorClass`, integer `strength` for its minimum Strength, and boolean `stealthDisadvantage` when stated. Use `bonusWeapon` or `bonusAc` as signed strings, such as `"+1"`, for magic bonuses.
- Use `charges` as an integer or dice formula string. `recharge` describes when charges return and `rechargeAmount` gives a fixed amount or dice formula as text. Keep per-use costs and special recharge rules in `description`.
- `spells` is an array of objects with `name` and optional `source` for spells the item can cast. Include the original spell effects in the item rules when the source alters them.

### Example output

```json
{
  "name": "Lantern of the Last Watch",
  "source": "homebrew",
  "category": "wondrous item",
  "rarity": "uncommon",
  "requiresAttunement": false,
  "weightLb": 2,
  "aliases": [],
  "details": {
    "description": "As an action, you can expend 1 charge to cast {@spell Light} from the lantern. It regains all expended charges daily at dawn.",
    "charges": 3,
    "recharge": "dawn",
    "spells": [{"name": "Light"}]
  }
}
```

### Item block to convert

Paste the source item here.

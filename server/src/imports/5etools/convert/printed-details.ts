import { PRINTED_DETAIL_LENGTH, type PrintedDetails } from "shared/domain/encounters/dnd5e/printedDetails.js";
import { fitsReferenceTag, formatReferenceTag, stripInlineTags } from "shared/domain/dnd5e/richText.js";
import { xpForCr } from "shared/domain/encounters/dnd5e/combat/budgetRules.js";
import type { FiveEToolsMonster } from "./types.js";
import { SIZE_NAMES } from "./constants.js";
import { proficiencyBonus } from "./copy.js";
import { fixedHitPoints } from "./core-normalizers.js";
import { FORM_RULES } from "./rule-traits.js";
import { asArray, asNumber, asString, fitField, isRecord, titleCase } from "./primitives.js";
import { render5eToolsText } from "./text-renderer.js";

// The stat block's lines as the book words them, where the stored number says less. They go into a
// field of plain words, so a reference to an item or a spell is its name. Gear and the summoning spell
// alone keep theirs, which the Compendium page links.

const words = (text: string) => render5eToolsText(text).trim();
const signed = (value: number) => value < 0 ? String(value) : `+${value}`;
const special = (value: unknown) => isRecord(value) ? asString(value.special) : undefined;

export function printedDetails(monster: FiveEToolsMonster, warnings: string[]): PrintedDetails | undefined {
  const lines: Array<[keyof PrintedDetails, string | undefined]> = [
    ["ac", acLine(monster.ac)],
    ["hp", hpLine(monster.hp)],
    ["speed", speedLine(monster.speed)],
    ["size", sizeLine(monster)],
    ["initiative", initiativeLine(monster)],
    ["abilities", special(monster.str) ? `see ${FORM_RULES}` : undefined],
    ["cr", crLine(monster.cr)],
    ["proficiencyBonus", proficiencyLine(monster)],
    ["gear", gearLine(monster.gear)],
    ["summonedBy", summonerLine(monster.summonedBySpell)],
  ];
  const printed = lines.flatMap(([stat, line]) => line ? [[stat, fitField(line, PRINTED_DETAIL_LENGTH, `printed ${stat}`, warnings)]] : []);
  return printed.length > 0 ? Object.fromEntries(printed) as PrintedDetails : undefined;
}

/** "17 (natural armor)", "11 (16 with barkskin)": `braces` puts an entry inside the previous one's parentheses. */
function acLine(value: unknown): string | undefined {
  const entries = asArray(value);
  if (entries.length < 2 && !isRecord(entries[0])) return undefined;
  let line = "";
  let open = false;
  entries.forEach((entry, index) => {
    const next = entries[index + 1];
    const nextInside = isRecord(next) && next.braces === true;
    if (!isRecord(entry) || asNumber(entry.ac) === undefined) {
      line += special(entry) !== undefined ? words(special(entry) ?? "") : String(entry);
    } else {
      const inside = entry.braces === true;
      if (inside && !open) {
        line += "(";
        open = true;
      }
      line += String(entry.ac);
      const from = asArray(entry.from).map(source => words(String(source))).join(", ");
      if (from) {
        line += `${inside || !open ? " (" : "; "}${from}`;
        open = true;
        if (inside) line += ")";
        else if (!nextInside) {
          line += ")";
          open = false;
        }
      }
      const condition = asString(entry.condition);
      if (condition) line += ` ${words(condition)}`;
      if (open && !nextInside) {
        line += ")";
        open = false;
      }
    }
    if (next !== undefined) line += nextInside ? (open ? "; " : " ") : ", ";
  });
  return line;
}

function hpLine(value: unknown): string | undefined {
  const rule = special(value);
  if (rule === undefined || fixedHitPoints(value) !== undefined) return undefined;
  // A form's hit points are temporary: its trait says so.
  return isRecord(value) && value.isTemporary === true ? `see ${FORM_RULES}` : words(rule);
}

function speedLine(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined;
  const alternate = isRecord(value.alternate) ? value.alternate : {};
  const choice = isRecord(value.choose) ? value.choose : undefined;
  const modes = Object.entries(value).filter(([mode]) => !["canHover", "alternate", "choose"].includes(mode));
  if (!choice && Object.keys(alternate).length === 0 && !modes.some(([, speed]) => isRecord(speed) && speed.condition)) return undefined;

  const speedOf = (mode: string, speed: unknown) => {
    const condition = isRecord(speed) ? asString(speed.condition) : undefined;
    const distance = isRecord(speed) ? asNumber(speed.number) : asNumber(speed);
    if (distance === undefined) return [];
    return [`${mode === "walk" ? "" : `${titleCase(mode)} `}${distance} ft.${condition ? ` ${words(condition)}` : ""}`];
  };
  const order = [...modes.map(([mode]) => mode), ...Object.keys(alternate).filter(mode => !Object.hasOwn(value, mode))];
  const line = order.flatMap(mode => [...speedOf(mode, value[mode]), ...asArray(alternate[mode]).flatMap(speed => speedOf(mode, speed))]).join(", ");
  if (!choice) return line;
  const from = asArray(choice.from).map(mode => titleCase(String(mode))).join(" or ");
  return `${line}; ${from} ${String(choice.amount)} ft.${choice.note ? ` ${words(String(choice.note))}` : ""}`;
}

/** The largest size first, as the books print a choice. A run down from it to Tiny is "or smaller". */
function sizeLine(monster: FiveEToolsMonster): string | undefined {
  const sizes = asArray(monster.size).map(size => titleCase(SIZE_NAMES[String(size).toUpperCase()] ?? String(size)));
  const note = asString(monster.sizeNote);
  if (note) return `${sizes.join(" or ")} ${words(note)}`;
  if (sizes.length < 2) return undefined;
  return sizes.length > 2 && sizes[0] === "Tiny" ? `${sizes.at(-1)} or smaller` : sizes.reverse().join(" or ");
}

/** The modifier and, in 2024 stat blocks, the passive score. Advantage is only recorded for older books, which print no score. */
function initiativeLine(monster: FiveEToolsMonster): string | undefined {
  if (special(monster.dex)) return `see ${FORM_RULES}`;
  const withScore = (bonus: number) => `${signed(bonus)} (${10 + bonus})`;
  const { initiative } = monster;
  if (typeof initiative === "number") return withScore(initiative);
  if (!isRecord(initiative)) return undefined;
  const bonus = Math.floor(((asNumber(monster.dex) ?? 10) - 10) / 2) + (asNumber(initiative.proficiency) ?? 0) * proficiencyBonus(monster.cr);
  return initiative.advantageMode === "adv" ? `${signed(bonus)} with advantage` : withScore(bonus);
}

const xpText = (xp: number) => `XP ${xp.toLocaleString("en-US")}`;

/** "16 (XP 15,000), or 17 (XP 18,000) in lair", or one rating worth more there: "10 (XP 5,900, or 7,200 in lair)". */
function crLine(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined;
  const cr = asString(value.cr) ?? "";
  const own = asNumber(value.xp);
  const xp = own ?? xpForCr(cr);
  const more = asNumber(value.xpLair) !== undefined ? { xp: Number(value.xpLair), where: "in lair" }
    : asNumber(value.xpMythic) !== undefined ? { xp: Number(value.xpMythic), where: "as a mythic encounter" } : undefined;
  const worth = [xp === null ? "" : xpText(xp), more && `or ${more.xp.toLocaleString("en-US")} ${more.where}`].filter(Boolean).join(", ");
  const rating = worth ? `${cr} (${worth})` : cr;
  const other = asString(value.lair) ?? asString(value.coven);
  if (!other) return rating;
  // A creature worth less than its rating has no printed value for the other one.
  const otherXp = own === undefined ? xpForCr(other) : null;
  return `${rating}, or ${other}${otherXp === null ? "" : ` (${xpText(otherXp)})`} ${value.lair ? "in lair" : "when part of a coven"}`;
}

/** The printed note, unless it only repeats the bonus the challenge rating gives. */
function proficiencyLine(monster: FiveEToolsMonster): string | undefined {
  const note = asString(monster.pbNote);
  if (!note) return undefined;
  return note === signed(proficiencyBonus(monster.cr)) ? undefined : words(note);
}

/** "{@item Chain Shirt|XPHB}, {@item Dagger|XPHB|Daggers} (10)": each item opens under its printed words. */
function gearLine(value: unknown): string | undefined {
  const line = asArray(value).flatMap(entry => {
    const [item = "", source = ""] = ((isRecord(entry) ? asString(entry.item) : asString(entry)) ?? "").split("|");
    const printed = isRecord(entry) ? asString(entry.displayName) : undefined;
    const quantity = isRecord(entry) ? asNumber(entry.quantity) ?? 1 : 1;
    const name = itemName(item.trim());
    const shown = words(printed || (name && quantity > 1 ? `${name}s` : name));
    if (!shown) return [];
    const linked = name && [name, source, shown].every(fitsReferenceTag) ? referenceTo("item", name, source, shown) : shown;
    return [quantity > 1 ? `${linked} (${quantity})` : linked];
  }).join(", ");
  // Cutting a tag short would leave its braces on the page.
  return (line.length > PRINTED_DETAIL_LENGTH ? stripInlineTags(line) : line) || undefined;
}

/** The spell a summoned creature belongs to. The stat block does not print it, its spell does. */
function summonerLine(value: unknown): string | undefined {
  const [name = "", source = ""] = (asString(value) ?? "").split("|").map(part => part.trim());
  return name && [name, source].every(fitsReferenceTag) ? referenceTo("spell", name, source) : undefined;
}

const referenceTo = (type: "item" | "spell", name: string, source: string, display = name) => formatReferenceTag({
  type, name, ...(source.trim() ? { source: source.trim().toUpperCase() } : {}), ...(display !== name ? { display } : {}),
});

const itemName = (name: string) => name.replace(/(^|[\s(-])([a-z]+)/g, (_match, before: string, word: string) =>
  before + (word === "of" ? word : word.charAt(0).toUpperCase() + word.slice(1)));

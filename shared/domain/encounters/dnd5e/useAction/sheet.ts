import type { PcFeature, PcHitDiceSpend, PcPoolView, PcSheet, PcSpellView } from "../../../../DTO/pcSheets/types.js";
import { castingTools } from "../artificer/casting.js";
import { classCasting } from "../pcClassRules.js";
import { pcSpellMarks } from "../pcSpellGrants.js";
import { sheetConcentration } from "../pcConcentration.js";
import { companionTurn } from "../pcOwnerTurn.js";
import { liveCompanion, withCompanionTurn } from "../pcRangerBeast.js";
import { previewPcSheetCommand } from "../pcResources.js";
import { setPoolSpent } from "../pcPoolCounts.js";
import { SECOND_WIND, SPELL_DEFINITIONS, type SpellDefinition } from "./definitions.js";
import { agathysChanges, damageFeatures, falseLifeChanges, healingFeatures, restorationChanges, secondWindFeatures, slotCastChanges, stabilizationChanges } from "./modifiers.js";
import { blastBonus, printedAgonizingBlast, tomeGrant } from "./invocations.js";
import { burstRoll, useRoll } from "./rolls.js";
import { featureCopyText, optionRecordText, refuse, refused, sameComponents, spellCopyText, spellRecordText, useFingerprint, type UseEvidence } from "./source.js";
import type { BoundUse, UseBinding, UseBranch, UseCoverage, UsePayment, UsePaymentOption, UseRefusal, UseResolution, UseSheetCommand, UseSource } from "./types.js";

type SpellSource = Extract<UseSource, { kind: "pcSpell" }>;
type FeatureSource = Extract<UseSource, { kind: "pcFeature" }>;
type Bound<T> = { ok: true; value: T } | { ok: false; refusal: UseRefusal };

const coverage = (byHand: readonly string[]): UseCoverage => byHand.length ? { status: "assisted", byHand: [...byHand] } : { status: "automated" };
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const EDITED = "Its text differs from the reviewed printing, so it is left to the table.";
const UNREAD = "The Compendium entry behind this is not available.";

/** Preview an earlier use with its counter and casting action available again. Nothing is written. */
function askSheet(sheet: PcSheet, command: UseSheetCommand, pool: PcPoolView, marked: boolean) {
  if (!marked) return previewPcSheetCommand(sheet, command);
  let play = { ...sheet.play, spent: { ...sheet.play.spent } };
  if (pool.spent && pool.capacity) setPoolSpent(play.spent, pool, Math.min(pool.spent, pool.capacity) - 1);
  const companion = command.kind === "cast" && liveCompanion(sheet);
  if (companion && companionTurn(play)) {
    const turn = { ...companionTurn(play) };
    delete turn.bonus;
    delete turn.action;
    delete turn.attacks;
    play = withCompanionTurn(play, companion, turn);
  }
  if (command.kind === "cast" && play.paladin?.turn) {
    const turn = { ...play.paladin.turn };
    // This is a rehearsal of a cast the player already made. A feature may have changed its timing.
    delete turn.action;
    delete turn["bonus action"];
    play.paladin = { ...play.paladin, turn, slotCast: false };
  }
  return previewPcSheetCommand({ ...sheet, play }, command);
}

function sheetIssue(result: ReturnType<typeof previewPcSheetCommand>): UseRefusal | null {
  if (result.ok) return null;
  return refuse("resource", result.issue.kind === "conflict" ? result.issue.message : result.issue.issues[0]?.message ?? "The sheet refuses this use.");
}

const expected = (sheet: PcSheet) => ({ build: sheet.revisions.build, play: sheet.revisions.play });

// ─── Spells ───────────────────────────────────────────────────────────────────

interface FoundSpell { spell: PcSpellView; definition: SpellDefinition; fingerprint: string; bonus: number; needsFocus: boolean }

const spareRange = (tiersAboveFirst: number) => 15 * 2 ** tiersAboveFirst;

// The same spell record can also come from a subclass, a feature or an older list.
// Only a normal level choice proves the timing and range we offer here.
function levelChoice(sheet: PcSheet, spell: PcSpellView, classes: string[], evidence?: UseEvidence) {
  const source = sheet.build.spellSources.find(row => row.id === spell.sourceId);
  const owner = sheet.build.classes.find(row => row.id === source?.classId);
  if (!source || source.featureId || !owner || owner.origin.book !== "XPHB" ||
      !classes.includes(owner.origin.name) || owner.origin.catalogId === undefined ||
      source.origin.catalogId !== owner.origin.catalogId || spell.binding || spell.freeUsePoolId || spell.toolHours) return false;
  const marks = pcSpellMarks(owner.origin).filter(row => row.id === spell.id);
  if (marks.length !== 1 || marks[0].line !== "level" || !marks[0].classLevel) return false;
  if (!evidence) return true;
  // The class rules saved at acquisition can themselves be a local edit.
  if (evidence.from === "record") {
    const record = "spell" in evidence && evidence.slotClass;
    if (!record || record.id !== owner.origin.catalogId || record.kind !== "class" || record.origin !== "imported" ||
        record.name !== owner.origin.name || record.source !== owner.origin.book) return false;
  } else if ((sheet.catalogStates?.[`class:${owner.id}`] ?? "current") !== "current") return false;
  const ability = owner.origin.name === "Wizard" ? "int" : ["Cleric", "Druid", "Ranger"].includes(owner.origin.name) ? "wis" : "cha";
  if (spell.level === 0 ? spell.availability !== "learned" : spell.availability === "alwaysPrepared" || spell.atWill || spell.withSlot === false) return false;
  return spell.castLevel === undefined &&
    !spell.druidGrant && spell.ability === ability && classCasting(owner).ability === ability && spell.dcOverride === undefined && source.dcOverride === undefined;
}

const FOCUS = "Cast on the sheet with your Artificer focus first, then use the already marked slot.";
function spellCoverage({ definition, needsFocus, spell }: FoundSpell, sheet: PcSheet, castLevel?: number) {
  const notes = [...definition.byHand ?? []];
  if (castLevel !== undefined && definition.slotByHand) notes.push(definition.slotByHand(castLevel));
  if (needsFocus) notes.push(FOCUS);
  if (definition.ordinaryClass && sheet.build.classes.some(row => row.origin.name === "Sorcerer")) {
    notes.push(definition.resolution.kind === "tempHp" ? "Resolve Metamagic on the sheet."
      : definition.resolution.kind === "heal" && definition.resolution.by === "pool" && definition.resolution.temporary
      ? "Use the sheet and Temporary HP for Metamagic."
      : definition.resolution.kind === "heal" ? "Use the sheet and Heal for Metamagic."
      : definition.resolution.kind === "threshold" ? definition.resolution.repeats ? "Use the sheet and Effect for Innate Sorcery or Metamagic."
        : "Use the sheet and the HP tools for Metamagic."
      : definition.resolution.kind === "restore" || definition.resolution.kind === "buff" ? "Use the sheet and Effect for Metamagic."
      : definition.key === "xphb/blindness-deafness"
      ? "Use the sheet and Effect for Innate Sorcery or Metamagic, including Twinned Spell."
      : definition.resolution.kind === "save" && !definition.resolution.damage ? "Use the sheet and Effect for Innate Sorcery or Metamagic."
      : "Use the sheet and Damage for Innate Sorcery or Metamagic.");
  }
  if (definition.school === "abjuration") {
    const features = new Set(sheet.build.features.map(feature => feature.source.name.trim()));
    if (features.has("Arcane Ward")) notes.push("A cast recharges a damaged Arcane Ward on the sheet. If you only marked the slot, update the ward there.");
    if (features.has("Abjuration Adept")) notes.push("Add Abjuration Adept's temporary HP by hand.");
  }
  // The 2014 feature adds a target to any spell for one creature, which one cast on yourself is not.
  // The later one needs a spell that gains targets with its slot.
  const { max, who } = definition.targeting;
  if (definition.school === "enchantment" && max && who !== "self" && sheet.build.features.some(({ source }) =>
    source.name.trim() === "Split Enchantment" && (source.book === "PHB" ? max.base === 1 : max.perLevel > 0))) {
    notes.push("For an extra target from Split Enchantment, cast on the sheet and use Effect.");
  }
  // PHB 2024 p. 123. It shares any spell cast on oneself, which leaves out the attacks and saves.
  const shared = /^(?:buff|heal|restore)$/.test(definition.resolution.kind) || definition.resolution.kind === "tempHp" && !!definition.resolution.lasting;
  if (who !== "other" && shared && sheet.build.features.some(feature => feature.source.name.trim() === "Share Spells")) {
    notes.push("Cast on yourself, this can also affect your beast within 30 feet through Share Spells. Give the beast its part by hand.");
  }
  if (definition.checksCast && (definition.resolution.kind === "save" || definition.resolution.kind === "attackSave")) for (const { source } of sheet.build.features) {
    const name = source.name.trim();
    if (/^(?:Magical Ambush|Elder Champion)$/i.test(name)) notes.push(`Mark saves by hand when ${name} gives Disadvantage.`);
  }
  const has = (name: string) => sheet.build.features.some(feature => feature.source.name.trim() === name);
  for (const [name, note] of Object.entries(definition.featureNotes ?? {})) if (has(name)) notes.push(note);
  // Spells whose damage features can add to after the roll, which the attack's own total leaves out.
  if (definition.resolution.kind === "attacks" && definition.resolution.each || definition.resolution.kind === "attackSave" ||
      definition.resolution.kind === "attack" && definition.ordinaryClass) {
    for (const name of ["Fire's Burn", "Frost's Chill", "Celestial Revelation"]) {
      if (has(name)) notes.push(`Add ${name}'s extra damage with Damage.`);
    }
    const melee = definition.resolution.kind !== "attackSave" && !!definition.resolution.melee;
    if (definition.level > 0 && definition.resolution.kind !== "attacks") {
      if (!melee && has("Spell Sniper")) notes.push("Check Spell Sniper for range, cover and close combat.");
      if (has("Psychic Spells")) notes.push("Use Damage for a change to Psychic damage.");
    }
  }
  if (definition.key === "xphb/hex" && has("Eldritch Hex")) {
    notes.push("Eldritch Hex also gives Disadvantage on saves with the chosen ability. Apply that at the table.");
  }
  if ((definition.key === "xphb/phantasmal-killer" || definition.key === "xphb/weird") && has("Improved Illusions")) {
    notes.push("Improved Illusions can drop V and add 60 feet to the range. Check both at the table.");
  }
  // It changes the damage type, which these do not already deal.
  if (definition.key === "xphb/finger-of-death" && has("Psychic Spells")) notes.push("Use Damage for a change to Psychic damage.");
  // It follows any Enchantment or Illusion cast with a slot, a benefit included.
  if ((definition.school === "enchantment" || definition.school === "illusion") && sheet.build.features.some(feature => feature.source.name.trim() === "Beguiling Magic")) {
    notes.push("Resolve Beguiling Magic with Effect.");
  }
  if (definition.key === "xphb/arms-of-hadar" || definition.key === "xphb/shatter" || definition.key === "xphb/blight") {
    if (sheet.build.features.some(feature => feature.source.name === "Psychic Spells")) notes.push("Use Damage for a change to Psychic damage.");
    if (spell.rights?.poolId || spell.freeUsePoolId) notes.push("Use the sheet and manual tools for a free cast.");
    if (sheet.build.features.some(feature => feature.source.name === "Psionic Sorcery")) notes.push("Use the sheet and manual tools for a cast with Sorcery Points.");
  }
  if (definition.resolution.kind === "stabilize") {
    notes.push(`Within ${spareRange(sheet.calculated.cantripMultiplier - 1)} feet, without Total Cover. The target stays Unconscious at 0 HP. Track recovery after 1d4 hours at the table.`);
  }
  if (definition.key === "xphb/guiding-bolt") {
    if (sheet.build.features.some(feature => feature.source.name === "Spell Sniper")) notes.push("Check Spell Sniper for range, cover and close combat.");
    if (spell.druidGrant === "circle") notes.push("Hold the Star Map for this grant.");
    if (spell.rights?.poolId || spell.freeUsePoolId) notes.push("Use the sheet and manual tools for a free cast.");
  }
  if (definition.level === 0 && definition.resolution.kind !== "stabilize" && definition.resolution.kind !== "buff") {
    if (tomeGrant(sheet, spell)) notes.push("The caster must be carrying the Book of Shadows.");
    const features = new Set(sheet.build.features.map(feature => feature.source.name));
    const { resolution } = definition;
    if (features.has("Psychic Spells")) notes.push("Use Damage for a change to Psychic damage.");
    if (features.has("Piercer") && definition.checks === "piercing") notes.push("Use Damage for Piercer’s extra critical die.");
    if (resolution.kind === "attack" || resolution.kind === "attacks") {
      if (features.has("Repelling Blast")) notes.push("Resolve any Repelling Blast push at the table.");
    }
    if (!definition.targeting.facts.includes("touch") && (features.has("Eldritch Spear") || features.has("Spell Sniper"))) notes.push("Check any range extension on the sheet.");
  }
  return coverage(notes);
}

function findSpell(sheet: PcSheet, source: SpellSource, evidence: UseEvidence): Bound<FoundSpell> {
  const spells = sheet.calculated.spells.filter(entry => entry.sourceId === source.sourceId && entry.id === source.spellId);
  if (spells.length !== 1) return spells.length ? refused("ambiguous", "The sheet has two spells under this entry.") : refused("missing", "This spell is no longer on the sheet.");
  const [spell] = spells;
  const named = SPELL_DEFINITIONS.filter(definition => sameName(definition.name, spell.name));
  const definition = named.find(entry => entry.book === spell.source);
  if (!definition) {
    return refused("unsupported", named.length ? "This printing has not been reviewed. Cast it from the sheet." : "This spell has not been reviewed. Cast it from the sheet.");
  }
  if ((definition.ordinaryClass || definition.resolution.kind === "stabilize" || definition.key === "xphb/arms-of-hadar" || definition.key === "xphb/shatter") &&
      sheet.calculated.spells.some(other => other !== spell && sameName(other.name, spell.name))) {
    return refused("ambiguous", "More than one grant names this spell. Cast it from its source on the sheet and resolve it manually.");
  }
  if (spell.spellId === undefined) return refused("unverified", UNREAD);
  const copy = spellCopyText(spell);
  if (copy !== undefined && copy !== definition.text || spell.level !== definition.level) return refused("edited", EDITED);
  if (evidence.from === "sheet") {
    // Ordinary linked list picks have no school metadata. Apply still requires the original record.
    if (copy === undefined) return refused("unverified", "This copy does not say which printing it came from. Add the spell from the Compendium again.");
  } else {
    const record = "spell" in evidence ? evidence.spell : null;
    if (!record || record.id !== spell.spellId) return refused("unverified", UNREAD);
    if (record.origin !== "imported" || spellRecordText(record) !== definition.text) return refused("edited", EDITED);
  }
  if (definition.ordinaryClass) {
    if (!levelChoice(sheet, spell, definition.ordinaryClass.classes, evidence)) {
      return refused("modified", definition.level === 0 ? "Only an ordinary class cantrip choice is supported. Resolve this grant on the sheet."
        : "Only an ordinary class level choice paid with a spell slot is supported. Resolve this grant on the sheet.");
    }
    const { components, consumed } = definition.ordinaryClass;
    if (!sameComponents(spell, evidence, components, consumed)) return refused("edited", EDITED);
  }
  if (definition.resolution.kind === "stabilize" && (!levelChoice(sheet, spell, ["Cleric", "Druid"]) || stabilizationChanges(sheet.build))) {
    return refused("modified", "Use the sheet and resolve this grant manually. Only an ordinary Cleric or Druid cantrip choice is supported.");
  }
  // These cantrips deal no damage. Arcane Ward requires a slot, so an ordinary cantrip does not trigger it.
  if (definition.resolution.kind === "stabilize" || definition.level === 0 && definition.resolution.kind === "buff") {
    return { ok: true, value: { spell, definition, fingerprint: definition.text, bonus: 0, needsFocus: false } };
  }
  const bonus = definition.level === 0 ? blastBonus(sheet, spell, evidence) : 0;
  if (typeof bonus !== "number") return { ok: false, refusal: bonus };
  const fingerprint = bonus ? useFingerprint(definition.text, bonus) : definition.text;
  // Payment previews defer the focus choice. A leveled cast made on the sheet can still use its prior mark.
  const needsFocus = !!castingTools(sheet, spell)?.artificer;
  if (needsFocus && !definition.level) return refused("modified", "Choose your Artificer focus on the sheet, then use Damage.");
  return { ok: true, value: { spell, definition, fingerprint, bonus, needsFocus } };
}

/** Answers that change what is bound: whether Agonizing Blast is added, and the Hit Dice picked. */
export interface BoundAnswers { agonizing?: boolean; dice?: PcHitDiceSpend[] }

const castCommand = (sheet: PcSheet, { sourceId, id }: PcSpellView, pool: PcPoolView): Extract<UseSheetCommand, { kind: "cast" }> =>
  ({ kind: "cast", sourceId, spellId: id, payment: { kind: "slot", poolId: pool.id }, expected: expected(sheet) });

/** A use already marked took its dice then, so the sheet only says how many there could have been. */
const hitDicePools = (sheet: PcSheet, marked: boolean) => sheet.calculated.pools.flatMap(({ id, kind, label, die, current, capacity }) =>
  kind === "hitDie" && die ? [{ poolId: id, label, die, left: marked ? capacity : current }] : []);

function spellResolution(definition: SpellDefinition, spell: PcSpellView, above: number, bonus: number, agonizing?: boolean,
  dice: ReturnType<typeof hitDicePools> = []): UseResolution | UseRefusal {
  const { resolution, targeting, level, slotVariants, slotReminder } = definition;
  const roll = ({ count, sides, perLevel }: { count: number; sides: number; perLevel: number }, flat = 0) => useRoll(count + perLevel * above, sides, flat);
  const missing = refuse("missing", "The sheet has no spellcasting ability for this spell.");
  // One modifier per roll, including on a critical hit or a shared area roll.
  const flat = (agonizing ?? bonus > 0) ? bonus : 0;
  const invocation = bonus ? { agonizing: bonus } : {};
  const variantKey = Object.entries(slotVariants ?? {}).filter(([from]) => Number(from) <= level + above).at(-1)?.[1];
  const slotted = { ...(variantKey && { variantKey }), ...(slotReminder && { reminder: slotReminder(above) }) };
  switch (resolution.kind) {
    case "tempHp":
      return { kind: "tempHp", roll: roll(resolution.dice, resolution.flat + resolution.flatPerLevel * above),
        ...(resolution.lasting && { lasting: { ...resolution.lasting, ...slotted } }) };
    case "heal":
      switch (resolution.by) {
        case "roll": return spell.abilityModifier === undefined ? missing : { kind: "heal", by: "roll", roll: roll(resolution.dice, spell.abilityModifier) };
        case "fixed": return { kind: "heal", by: "fixed", amount: resolution.base + resolution.perLevel * above };
        case "full": return resolution;
        case "pool": return resolution;
        case "hitDice": return spell.abilityModifier === undefined ? missing
          : { kind: "heal", by: "hitDice", most: resolution.most + above, modifier: spell.abilityModifier, pools: dice };
      }
      break;
    case "attacks": {
      if (spell.attack === undefined || !targeting.max) return missing;
      const { unit, damageType, dice: { count, sides }, each, melee } = resolution;
      return {
        kind: "attacks", unit, count: targeting.max.base + targeting.max.perLevel * above, bonus: spell.attack,
        ...(each && { each }), ...(melee && { melee }),
        damage: { damageType, roll: useRoll(count, sides), critical: useRoll(count * 2, sides) },
        ...(bonus !== 0 && { agonizing: { modifier: bonus, roll: useRoll(count, sides, bonus), critical: useRoll(count * 2, sides, bonus) } }),
      };
    }
    case "attack": {
      if (spell.attack === undefined) return missing;
      const { count, sides, perLevel } = resolution.dice;
      const dice = count + perLevel * above;
      if (resolution.burst && spell.abilityModifier === undefined) return missing;
      // A critical doubles the base dice alone, so both rolls take the same extra dice.
      const extra = resolution.burst ? Math.max(0, spell.abilityModifier!) : 0;
      const part = (base: number) => burstRoll(useRoll(base, sides, flat), sides, extra);
      return {
        kind: "attack", bonus: spell.attack, ...invocation, ...(resolution.melee && { melee: true }),
        ...(resolution.chosen && { chosen: true as const }), ...(resolution.onMiss && { onMiss: resolution.onMiss }),
        ...(resolution.drains && { drains: true as const }), ...(resolution.lasting && { lasting: resolution.lasting }),
        damage: [{ damageType: resolution.damageType, roll: part(dice), critical: part(dice * 2) }],
      };
    }
    case "save": {
      if (spell.dc === undefined) return missing;
      const { damage, lastingOnPass } = resolution;
      if (lastingOnPass && (targeting.max?.base !== 1 || targeting.max.perLevel)) {
        return refuse("unsupported", "A success leaves its own effect only for a spell with one target. Cast it from the sheet.");
      }
      const fixed = flat + (damage?.flat ?? 0);
      return {
        kind: "save", ability: resolution.ability, dc: spell.dc, ...invocation,
        ...(resolution.lasting && { lasting: { ...resolution.lasting, ...slotted } }), ...(lastingOnPass && { lastingOnPass }),
        ...(damage && { damage: {
          damageType: damage.damageType, roll: roll(damage.dice, fixed), onPass: damage.onPass,
          ...(damage.others && { others: damage.others.map(part => ({ damageType: part.damageType, roll: roll(part.dice) })) }),
          ...(damage.choice && { choice: true }),
          ...(damage.woundedSides && { woundedRoll: roll({ ...damage.dice, sides: damage.woundedSides }, fixed) }),
        } }),
      };
    }
    case "attackSave": {
      const part = (of: SpellDefinition["resolution"]) =>
        spellResolution({ ...definition, resolution: of, targeting: { ...targeting, max: { base: 1, perLevel: 0 } } }, spell, above, bonus, agonizing);
      const attack = part(resolution.attack), save = part(resolution.save);
      return "code" in attack || attack.kind !== "attacks" || "code" in save || save.kind !== "save" ? missing : { kind: "attackSave", attack, save };
    }
    case "threshold": {
      const { limit, repeats } = resolution;
      if (repeats && spell.dc === undefined) return missing;
      const bind = (branch: typeof resolution.atMost): UseBranch => branch.does === "damage"
        ? { does: "damage", damageType: branch.damageType, roll: roll(branch.dice) } : branch;
      return { kind: "threshold", limit, atMost: bind(resolution.atMost), above: bind(resolution.above),
        ...(repeats && { repeats: { kind: "save", ability: repeats, dc: spell.dc! } }) };
    }
    case "restore": return resolution;
    case "stabilize": return { kind: "stabilize", range: spareRange(above) };
    case "buff": return { kind: "buff", lasting: { ...resolution.lasting, ...slotted } };
  }
}

function spellChanges(sheet: PcSheet, definition: SpellDefinition): UseRefusal | null {
  const { key, checks, name, resolution } = definition;
  // Agreement on the board covers only what the board holds, so a class's own tracking would end unasked.
  const held = resolution.kind !== "heal" && resolution.lasting?.concentration ? sheetConcentration(sheet) : undefined;
  if (held) {
    return refuse("modified", `The sheet is concentrating on ${held}, which this would end. End it on the sheet first, or cast ${name} there and use Effect.`);
  }
  if (slotCastChanges(sheet.build, definition)) {
    return refuse("modified", "Another feature can change this cast. Cast it on the sheet and resolve the result manually.");
  }
  if (key === "xphb/false-life" && falseLifeChanges(sheet.build) || key === "xphb/armor-of-agathys" && agathysChanges(sheet.build)) {
    return refuse("modified", "Another feature can change this cast. Use the sheet and resolve temporary HP manually.");
  }
  if (resolution.kind === "restore" && restorationChanges(sheet.build)) {
    return refuse("modified", "A ward or other feature can change this cast. Use the sheet and Effect.");
  }
  if (!checks) return null;
  // The invocation only modifies a chosen cantrip. blastBonus already checked that choice.
  // Arcane Firearm changes only Artificer casts, which a checked cast never is.
  const build = { ...sheet.build, features: sheet.build.features.filter(feature => !printedAgonizingBlast(feature)
    && !(definition.checksCast && /^Arcane Firearm$/i.test(feature.source.name.trim()))) };
  const drains = resolution.kind === "attack" && !!resolution.drains;
  const changes = checks === "healing" ? healingFeatures(build, name)
    : [...new Set([...[checks].flat().flatMap(type => damageFeatures(build, type, definition)), ...drains ? healingFeatures(build, name) : []])];
  // An attack spell has no save for the features that only change one.
  const attackRiders = key === "xphb/steel-wind-strike" ? /^(?:Overchannel|Spell Overload)$/i
    : drains ? /^(?:Overchannel|Spell Overload|Necromancy Spellbook|Undead Vitality|Necromancy Adept)$/i
    : key === "xphb/witch-bolt" || key === "xphb/melfs-acid-arrow" ? /^(?:Empowered Evocation|Overchannel|Elemental Affinity|Elemental Adept|Spell Overload|Spellfire Adept|Furious Storm)$/i
    : definition.choice
    ? /^(?:Enhanced Bond|Empowered Evocation|Overchannel|Elemental Affinity|Elemental Adept|Spell Overload|Spellfire Adept|Furious Storm)$/i
    : undefined;
  const fiery = definition.choice && [checks].flat().includes("fire");
  const riders = key === "xphb/ice-knife" ? /^(?:Piercer|Overchannel|Spell Overload|Elemental Affinity|Elemental Adept|Careful Spell)$/i
    : key === "xphb/guiding-bolt" ? /^(?:Guided Precision|Radiant Soul)$/i
    : key === "xphb/cone-of-cold" ? /^(?:Arcane Firearm|Evocation Adept|Sculpt Spells|Empowered Evocation|Overchannel|Elemental Affinity|Elemental Adept|Careful Spell)$/i
    : attackRiders && (resolution.kind === "attack" || resolution.kind === "attacks") ? attackRiders
    : definition.checksCast && checks !== "healing" ? /^(?:Enhanced Bond|Radiant Soul|Evocation Adept|Sculpt Spells|Empowered Evocation|Overchannel|Elemental Affinity|Elemental Adept|Careful Spell|Spell Overload|Spellfire Adept|Furious Storm)$/i
    : key === "xphb/blight" ? /^(?:Overchannel|Careful Spell)$/i
    : key === "xphb/circle-of-death" ? /^Careful Spell$/i
    : key === "xphb/shatter" ? /^(?:Arcane Firearm|Evocation Adept|Sculpt Spells|Empowered Evocation|Overchannel)$/i : undefined;
  if (riders) for (const feature of build.features) {
    const soul = fiery && /^Radiant Soul$/i.test(feature.source.name);
    if ((riders.test(feature.source.name) || soul) && !changes.includes(feature.name)) changes.push(feature.name);
  }
  if (!changes.length) return null;
  return refuse("modified", `${changes.join(", ")} can change or add to this ${checks === "healing" ? "healing" : drains ? "damage or healing" : "damage"}. `
    + `Cast ${name} from the sheet and use ${checks === "healing" ? "Heal" : drains ? "Damage and Heal" : "Damage"}.`);
}

/** A reviewed cantrip still needs the sheet's permission and casting time, even with no counter. */
function cantripCommand(sheet: PcSheet, spell: PcSpellView): UseSheetCommand | UseRefusal {
  const command: UseSheetCommand = {
    kind: "cast", sourceId: spell.sourceId, spellId: spell.id, payment: { kind: "atWill" }, expected: expected(sheet),
  };
  const result = previewPcSheetCommand(sheet, command);
  if (!result.ok || result.cast?.castLevel !== 0) return sheetIssue(result) ?? refuse("resource", "This grant needs another casting method.");
  return command;
}

function bindSpell(sheet: PcSheet, source: SpellSource, payment: UsePayment, evidence: UseEvidence, { agonizing, dice }: BoundAnswers): UseBinding {
  const found = findSpell(sheet, source, evidence);
  if (!found.ok) return found;
  const { spell, definition, fingerprint } = found.value;
  const changes = spellChanges(sheet, definition);
  if (changes) return { ok: false, refusal: changes };
  let castLevel: number;
  let change: BoundUse["sheet"];
  if (definition.level === 0) {
    if (payment.kind !== "none") return refused("resource", "This cantrip does not use a slot.");
    const command = cantripCommand(sheet, spell);
    if ("code" in command) return { ok: false, refusal: command };
    castLevel = 0;
    change = { kind: "command", command };
  } else {
    const pool = payment.kind === "slot" ? sheet.calculated.pools.find(entry => entry.id === payment.poolId) : undefined;
    if (payment.kind !== "slot" || !pool) return refused("resource", "Choose the spell slot this cast uses.");
    if (found.value.needsFocus && !payment.marked) return refused("modified", FOCUS);
    const command = castCommand(sheet, spell, pool);
    const result = askSheet(sheet, command, pool, payment.marked);
    if (!result.ok || !result.cast) return { ok: false, refusal: sheetIssue(result) ?? refuse("resource", "The sheet refuses this cast.") };
    castLevel = result.cast.castLevel;
    // The dice are judged with the other answers, so a pick that no longer fits keeps the rest of the draft.
    const spends = definition.resolution.kind === "heal" && definition.resolution.by === "hitDice" && dice?.length;
    change = payment.marked ? { kind: "alreadyMarked", poolId: pool.id } : { kind: "command", command: spends ? { ...command, hitDice: dice } : command };
  }
  const above = definition.level === 0 ? sheet.calculated.cantripMultiplier - 1 : castLevel - definition.level;
  const resolution = spellResolution(definition, spell, above, found.value.bonus, agonizing, hitDicePools(sheet, payment.kind === "slot" && payment.marked));
  if ("code" in resolution) return { ok: false, refusal: resolution };
  const { who, max, facts } = definition.targeting;
  return { ok: true, use: {
    definition: { key: definition.key, revision: definition.revision }, source: { kind: "pcSpell", sourceId: spell.sourceId, spellId: spell.id },
    fingerprint, name: spell.name, coverage: spellCoverage(found.value, sheet, castLevel), applies: definition.applies, checkedBy: evidence.from,
    actorTemplateId: sheet.entity.templateId, timing: definition.timing, castLevel,
    targeting: { who, max: max && max.base + max.perLevel * above, facts },
    resolution, payment, sheet: change,
  } };
}

/** Slots whose level and rules fit, spent ones included. */
function slotOptions(sheet: PcSheet, { spell, needsFocus }: FoundSpell): UsePaymentOption[] {
  return sheet.calculated.pools.filter(pool => pool.slotLevel !== undefined).flatMap(pool => {
    const command = castCommand(sheet, spell, pool);
    const now = askSheet(sheet, command, pool, false);
    const result = now.ok ? now : askSheet(sheet, command, pool, true);
    if (!result.ok || !result.cast) return [];
    return [{
      payment: { kind: "slot", poolId: pool.id, marked: false }, label: pool.label, castLevel: result.cast.castLevel,
      current: pool.current, capacity: pool.capacity, available: now.ok && !needsFocus,
    } satisfies UsePaymentOption];
  });
}

// ─── Second Wind ──────────────────────────────────────────────────────────────

interface FoundWind { feature: PcFeature; level: number; pool: PcPoolView; fingerprint: string }

function findWind(sheet: PcSheet, source: FeatureSource, evidence: UseEvidence): Bound<FoundWind> {
  const { build } = sheet;
  const feature = build.features.find(entry => entry.id === source.featureId);
  if (!feature) return refused("missing", "This feature is no longer on the sheet.");
  if (!sameName(feature.source.name, SECOND_WIND.name)) return refused("unsupported", "This feature has not been reviewed. Use it from the sheet.");
  if (feature.source.book !== SECOND_WIND.book) return refused("unsupported", "This printing has not been reviewed. Use it from the sheet.");
  const { catalogId } = feature.source;
  if (catalogId === undefined) return refused("unverified", UNREAD);
  if (feature.sourceParagraphs || featureCopyText(feature) !== SECOND_WIND.text) return refused("edited", EDITED);
  if (evidence.from === "sheet") {
    const option = sheet.featureCatalog?.[catalogId];
    if (!option) return refused("unverified", UNREAD);
    const state = sheet.catalogStates?.[`feature:${feature.id}`] ?? "current";
    if (option.origin !== "imported" || state !== "current") return refused("edited", EDITED);
  } else {
    const record = "option" in evidence ? evidence.option : null;
    if (!record || record.id !== catalogId) return refused("unverified", UNREAD);
    if (record.origin !== "imported" || optionRecordText(record) !== SECOND_WIND.text) return refused("edited", EDITED);
  }

  const owner = build.classes.find(entry => entry.id === feature.classId);
  if (!owner || owner.origin.catalogId === undefined || owner.origin.book !== SECOND_WIND.book || !sameName(owner.origin.name, SECOND_WIND.className)) {
    return refused("unverified", "This feature is not linked to the Fighter class its healing follows.");
  }
  if (build.features.some(entry => entry !== feature && entry.classId === owner.id && entry.source.catalogId === catalogId)) {
    return refused("ambiguous", "The class holds this feature twice.");
  }
  const counters = build.pools.filter(pool => pool.resourceKey === SECOND_WIND.resourceKey && pool.scaling?.classId === owner.id
    && pool.source.catalogId === owner.origin.catalogId);
  const pool = counters.length === 1 ? sheet.calculated.pools.find(entry => entry.id === counters[0].id) : undefined;
  if (!pool) return refused(counters.length > 1 ? "ambiguous" : "resource", "The Fighter's own Second Wind counter is missing or was made manual.");
  return { ok: true, value: { feature, level: owner.level, pool, fingerprint: SECOND_WIND.text } };
}

const windCommand = (sheet: PcSheet, pool: PcPoolView): UseSheetCommand =>
  ({ kind: "spendPool", poolId: pool.id, amount: 1, expected: expected(sheet) });
const windByHand = (sheet: PcSheet, feature: PcFeature) => secondWindFeatures(sheet.build, feature).map(name => `${name}: resolve it at the table.`);

function bindWind(sheet: PcSheet, source: FeatureSource, payment: UsePayment, evidence: UseEvidence): UseBinding {
  const found = findWind(sheet, source, evidence);
  if (!found.ok) return found;
  const { feature, level, pool, fingerprint } = found.value;
  if (payment.kind !== "pool" || payment.poolId !== pool.id) return refused("resource", `Choose a use of ${pool.label}.`);
  const command = windCommand(sheet, pool);
  const issue = sheetIssue(askSheet(sheet, command, pool, payment.marked));
  if (issue) return { ok: false, refusal: issue };
  return { ok: true, use: {
    definition: { key: SECOND_WIND.key, revision: SECOND_WIND.revision }, source: { kind: "pcFeature", featureId: feature.id },
    fingerprint, name: feature.name, coverage: coverage(windByHand(sheet, feature)), applies: SECOND_WIND.applies, checkedBy: evidence.from,
    actorTemplateId: sheet.entity.templateId, timing: SECOND_WIND.timing, targeting: { who: "self", max: 1, facts: [] },
    resolution: { kind: "heal", by: "roll", roll: useRoll(1, SECOND_WIND.sides, level) },
    payment, sheet: payment.marked ? { kind: "alreadyMarked", poolId: pool.id } : { kind: "command", command },
  } };
}

// ─── Both ─────────────────────────────────────────────────────────────────────

/** Bind one grant and the payment chosen for it. Nothing is substituted: another copy, slot or printing is refused. */
export function bindPcUse(
  sheet: PcSheet, source: SpellSource | FeatureSource, payment: UsePayment, evidence: UseEvidence, answers: BoundAnswers = {},
): UseBinding {
  return source.kind === "pcSpell" ? bindSpell(sheet, source, payment, evidence, answers) : bindWind(sheet, source, payment, evidence);
}

type Offer = Pick<BoundUse, "coverage" | "applies" | "definition" | "fingerprint" | "timing"> & { payments: UsePaymentOption[] };

/** What a grant offers before anything is chosen, or why it is left to the table. */
export function pcUseOffer(sheet: PcSheet, source: SpellSource | FeatureSource, evidence: UseEvidence): Offer | UseRefusal {
  if (source.kind === "pcSpell") {
    const found = findSpell(sheet, source, evidence);
    if (!found.ok) return found.refusal;
    const { spell, definition, fingerprint } = found.value;
    const changes = spellChanges(sheet, definition);
    if (changes) return changes;
    const payments = definition.level === 0 ? [] : slotOptions(sheet, found.value);
    if (definition.level === 0) {
      const command = cantripCommand(sheet, spell);
      if ("code" in command) return command;
    } else if (!payments.length) return refuse("resource", "No spell slot fits this spell right now.");
    return {
      definition: { key: definition.key, revision: definition.revision }, fingerprint, timing: definition.timing,
      coverage: spellCoverage(found.value, sheet), applies: definition.applies, payments,
    };
  }
  const found = findWind(sheet, source, evidence);
  if (!found.ok) return found.refusal;
  const { feature, pool, fingerprint } = found.value;
  const available = askSheet(sheet, windCommand(sheet, pool), pool, false).ok;
  return {
    definition: { key: SECOND_WIND.key, revision: SECOND_WIND.revision }, fingerprint, timing: SECOND_WIND.timing,
    coverage: coverage(windByHand(sheet, feature)), applies: SECOND_WIND.applies,
    payments: [{ payment: { kind: "pool", poolId: pool.id, marked: false }, label: pool.label, current: pool.current, capacity: pool.capacity, available }],
  };
}

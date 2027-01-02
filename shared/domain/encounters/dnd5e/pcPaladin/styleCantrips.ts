import type { PaladinChoice } from "shared/DTO/pcSheets/paladin.js";
import type { PcBuild, PcFeature, PcFeatureChoiceSelection, PcPlayState, PcSpell } from "shared/DTO/pcSheets/types.js";
import { grantedSpell, spellLine } from "../pcAcquire/casting.js";
import { resolveAcquirePlan } from "../pcAcquire/plan.js";
import { pcTotalLevel } from "../pcLevels.js";
import { pcSpellKey, pcSpellMark, pcSpellMarks } from "../pcSpellGrants.js";
import { currentPaladinState } from "./state.js";
import { CANTRIP_STYLES, cantripLevel, cantripList, PALADIN_TRAITS, paladinOf, type CantripStyle } from "./traits.js";
import { refuse, type PaladinPlan, type PaladinUse } from "./use.js";

/** XPHB Blessed Warrior checks a Paladin level. AU Arcane Warrior checks any level. Neither banks exchanges. */
export function paladinAfterLevel(before: PcBuild | null, build: PcBuild, play: PcPlayState): PcPlayState {
  if (!before || pcTotalLevel(build) <= pcTotalLevel(before)) return play;
  const current = paladinOf(build);
  const previous = paladinOf(before);
  if (!current || previous?.entry.id !== current.entry.id) return play;
  const state = { ...currentPaladinState(play, current) };
  const levels: NonNullable<typeof state.styleLevels> = {};
  for (const rule of CANTRIP_STYLES) {
    const style = current.traits[rule];
    const level = cantripLevel(build, current.entry, rule);
    if (style && style.id === previous.traits[rule]?.id && level > cantripLevel(before, previous.entry, rule)) levels[rule] = level;
  }
  if (Object.keys(levels).length) state.styleLevels = levels;
  else if (state.styleLevels) delete state.styleLevels;
  if (state.forging?.inscribed && current.traits.runeforging) {
    state.forging = { ...state.forging, replaceAt: pcTotalLevel(build) };
  } else if (!state.styleLevels && !play.paladin?.styleLevels) return play;
  return { ...play, paladin: state };
}

/** Keep the identity of the granted position. Its selection and ownership mark must follow the new spell together. */
function withCantrip(build: PcBuild, style: PcFeature, old: PcSpell, spell: PcSpell, selection: PcFeatureChoiceSelection, mark: string) {
  const prior = pcSpellMarks(style.source).find(row => row.id === old.id);
  if (!prior?.choice || !old.spellId) return build;
  const source = { ...style.source, applied: style.source.applied?.map(link => link === prior.mark ? mark : link) };
  const choices = style.choices.map(choice => pcSpellKey(choice.key) !== prior.choice ? choice : {
    ...choice, selections: choice.selections.map(pick => pick.spellId === old.spellId ? selection : pick),
  });
  return {
    ...build,
    features: build.features.map(feature => feature === style ? { ...feature, source, choices } : feature),
    spellSources: build.spellSources.map(row => row.featureId === style.id
      ? { ...row, spells: row.spells.map(held => held === old ? spell : held) } : row),
  };
}

/** Whether a style's cantrips hold this one: by identity, or by an equal name in another printing. */
const holdsCantrip = (spells: readonly PcSpell[], spellId: number, name: string) =>
  spells.some(row => row.spellId === spellId || row.name.toLowerCase() === name.toLowerCase());

/**
 * A later correction of the style or of this position takes precedence over the original exchange, and so does one of
 * another position that now holds the cantrip the exchange gave up.
 */
export function restoreStyleCantrips(build: PcBuild, play: PcPlayState | null): PcBuild {
  const history = play?.paladin?.styleUndo;
  if (!history?.length) return build;
  let next = build;
  for (const prior of [...history].reverse()) {
    const paladin = paladinOf(next);
    const style = paladin?.traits[prior.rule];
    if (!paladin || !style || style.id !== prior.featureId || cantripLevel(next, paladin.entry, prior.rule) >= prior.level) continue;
    const held = next.spellSources.find(row => row.featureId === style.id)?.spells ?? [];
    const old = held.find(spell => spell.id === prior.spell.id && spell.spellId === prior.replacement);
    if (old && prior.spell.spellId !== undefined && !holdsCantrip(held.filter(spell => spell !== old), prior.spell.spellId, prior.spell.name)) next = withCantrip(next, style, old, prior.spell, prior.pick, prior.mark);
  }
  return next;
}

export function replaceStyleCantrip(context: PaladinUse, action: Extract<PaladinChoice, { kind: CantripStyle }>): PaladinPlan {
  const { sheet: { build, play }, state, paladin, catalog } = context;
  const rule = action.kind;
  const title = PALADIN_TRAITS[rule].name;
  const style = paladin.traits[rule];
  const level = state.styleLevels?.[rule];
  if (!style || level !== cantripLevel(build, paladin.entry, rule)) {
    return refuse(`Gain a ${rule === "arcane" ? "" : "Paladin "}level with ${title} to change one cantrip.`);
  }
  const source = build.spellSources.find(row => row.featureId === style.id);
  const old = source?.spells.find(spell => spell.id === action.outgoing && spell.level === 0);
  const prior = old && pcSpellMarks(style.source).find(row => row.id === old.id);
  const choice = style.choices.find(row => pcSpellKey(row.key) === prior?.choice);
  const pick = choice?.selections.find(row => row.spellId === old?.spellId);
  if (!source || !old?.spellId || !prior || !choice || !pick) return refuse(`Choose a cantrip granted by ${title}.`);
  const option = style.source.catalogId && catalog?.options?.get(style.source.catalogId);
  const spell = catalog?.spell;
  if (!option || option.metadata.paladin !== rule || !spell || spell.spellId !== action.spellId || spell.level !== 0
    || holdsCantrip(source.spells, action.spellId, spell.name)) {
    return refuse(`Choose a different ${cantripList(rule)} cantrip.`);
  }
  const replacement = { label: spell.name, spellId: action.spellId, key: `new-spell-${action.spellId}` };
  const selections = style.choices.map(answer => answer === choice
    ? { ...choice, selections: choice.selections.map(held => held === pick ? replacement : held) } : answer);
  const plan = resolveAcquirePlan(option, {
    build, classId: paladin.entry.id, featureId: style.id, characterLevel: pcTotalLevel(build), selections, answered: true,
  });
  const line = plan.lines.find(row => row.apply?.kind === "spell" && row.apply.spell.spellId === action.spellId);
  if (line?.apply?.kind !== "spell") return refuse("This option no longer grants that cantrip.");
  const offer = line.apply.spell;
  const mark = pcSpellMark(old.id, spellLine(line.key, offer), offer.level, "characterLevel", choice.key);
  const copy = grantedSpell({ ...spell, id: old.id }, offer, source, paladin.entry);
  const updated = withCantrip(build, style, old, copy, replacement, mark);
  state.styleUndo = [...state.styleUndo ?? [], {
    rule, level, featureId: style.id, spell: old, pick, mark: prior.mark, replacement: action.spellId,
  }];
  state.styleLevels = { ...state.styleLevels };
  delete state.styleLevels[rule];
  if (!Object.keys(state.styleLevels).length) delete state.styleLevels;
  return { change: { build: updated, play: { ...play, paladin: state } } };
}

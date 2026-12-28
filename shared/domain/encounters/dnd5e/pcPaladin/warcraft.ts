import type { WarcraftAction } from "shared/DTO/pcSheets/paladin.js";
import type { PcSheet, PcSpellView } from "shared/DTO/pcSheets/types.js";
import type { PcCommandOptions, PcCommandResult } from "../pcResources.js";
import { castPaladinSpell, paladinSpells } from "./casting.js";
import { breakPeace } from "./capstone.js";
import { healingSelf, receivesLight, type HealingContext } from "./healing.js";
import { healTargets } from "./healingSpells.js";
import { currentPaladinState, incapacitated, paladinConditions } from "./state.js";
import { sustain } from "./strike.js";
import { paladinOf } from "./traits.js";
import { refuse, use, type PaladinPlan, type PaladinUse } from "./use.js";

export const WARCRAFT_SPELLS = { Consecration: 2, "Guided Prayer": 3, "Divine Shield": 4 } as const;
type WarcraftSpell = keyof typeof WARCRAFT_SPELLS;
const names = Object.keys(WARCRAFT_SPELLS) as WarcraftSpell[];

export function warcraftSpell(spell: PcSpellView) {
  if (spell.paladinCastOnly || !spell.prepared || !spell.eligible || spell.source?.toLowerCase() !== "wow" || spell.spellId === undefined) return;
  return names.find(name => name.toLowerCase() === spell.name.trim().toLowerCase() && WARCRAFT_SPELLS[name] === spell.level);
}

const shield = "Immune to all damage including the triggering hit. Ignore Speed reductions and forced movement until the start of your next turn.";
const prayer = "Advantage on your next attack before the end of your next turn.";
const consecration = "15 ft. · Deal 1d8 radiant to chosen creatures starting their turn here. Difficult Terrain for Fiends and Undead.";

function guided(context: HealingContext, spell: PcSpellView, rolled: number, light?: number, near = false) {
  const { sheet, state } = context;
  const bonus = sheet.calculated.abilities[spell.ability ?? "cha"].modifier;
  const healing = healTargets(context, [{ target: healingSelf(sheet), rolled, light }], { count: 8, sides: 4, bonus }, 0, near);
  if ("ok" in healing) return healing;
  const lines = [`8d4 = ${rolled} · Spellcasting modifier ${bonus >= 0 ? "+" : ""}${bonus}`, ...healing.lines, prayer];
  sustain(state, "Guided Prayer", { rounds: 2, revision: sheet.revisions.play + 1, detail: lines.join(" · ") });
  return { lines, currentHp: healing.currentHp };
}

export function warcraftIssue(sheet: PcSheet, name: WarcraftSpell) {
  if (incapacitated(paladinConditions(sheet)) || sheet.vitals.currentHp < 1) return "You cannot cast while Incapacitated or at 0 HP.";
  if (name === "Guided Prayer" && sheet.vitals.currentHp * 2 > sheet.vitals.maxHp) return "You must be Bloodied. Enter the triggering damage first.";
  if (name === "Divine Shield" && sheet.play.paladin?.spells?.some(row => row.name === name)) return "Divine Shield is already preventing damage.";
}

export function warcraftAction(context: PaladinUse, action: WarcraftAction): PaladinPlan {
  const { state, sheet, paladin } = context;
  if (action.kind === "consecration") {
    if (!state.spells?.some(row => row.name === "Consecration" && row.focus) || incapacitated(paladinConditions(sheet))) {
      return refuse("Cast and maintain Consecration first.");
    }
    if (!action.start || action.target.feet > 15 || action.covered) return refuse("Choose a creature starting its turn within 15 ft. and outside Total Cover.");
    if (action.rolled < 1 || action.rolled > 8) return refuse("Roll 1d8 for Consecration.");
    if (paladin.traits.emissary) breakPeace(state, action.target.name);
    return use(context, { rule: "casting", title: "Consecration", lines: [`${action.target.name} · ${action.rolled} radiant damage`] });
  }

  const name = action.kind === "consecrate" ? "Consecration" : action.kind === "divineShield" ? "Divine Shield" : "Guided Prayer";
  const issue = warcraftIssue(sheet, name);
  if (issue) return refuse(issue);
  const paid = castPaladinSpell(context, action.cast, spell => warcraftSpell(spell) === name);
  if ("ok" in paid) return paid;
  const input = { rule: "casting", title: name, cast: paid.cast, play: paid.play } as const;
  if (action.kind === "consecrate") {
    if (action.swift && (!state.effects?.elder || !paladin.traits.elder)) return refuse("Swift Spells requires an active Elder Champion.");
    sustain(state, name, { focus: true, rounds: 10, detail: consecration });
    return use(context, { ...input, timing: action.swift ? "bonus action" : "action", lines: [consecration, "Concentration · 1 minute"] });
  }
  if (sheet.context.authority.kind !== "persistent") return refuse("Use the spell reaction on the encounter board.", "liveAuthority");
  if (action.kind === "divineShield") {
    if (action.incoming < 1) return refuse("Enter the damage that triggered Divine Shield before applying it to your HP.");
    sustain(state, name, { rounds: 1, detail: shield, revision: sheet.revisions.play + 1 });
    return use(context, { ...input, timing: "reaction", lines: [`Prevented ${action.incoming} damage`, shield] });
  }
  if (!action.triggered) return refuse("Confirm you just became Bloodied or took damage while Bloodied.");
  const result = guided(context, paid.spell, action.rolled, action.light, action.near);
  return "ok" in result ? result : use(context, { ...input, ...result, timing: "reaction" });
}

type CastPlan = Pick<Extract<PcCommandResult, { ok: true }>, "cast" | "change">;

/** The board already checked the named reaction, paid for it and owns HP. Roll once after validation,
 * record the exact result on the active spell and let the private cast history handle Undo and Redo. */
export function boardWarcraftReaction(sheet: PcSheet, result: CastPlan, options: PcCommandOptions, preview: boolean) {
  const { cast } = result;
  if (!cast || sheet.context.authority.kind !== "live" || options.paladinPrintingAvailable === false) return;
  const spell = sheet.calculated.spells.find(row => row.id === cast.spellId && row.sourceId === cast.sourceId);
  const name = spell && warcraftSpell(spell);
  if (!spell || !name || name === "Consecration") return;
  const paladin = paladinOf(sheet.build);
  if (!paladin?.traits.casting || !paladinSpells(sheet, paladin).includes(spell)) return;
  const issue = warcraftIssue(sheet, name);
  if (issue) return refuse(issue);
  if (preview) return;
  if (!options.paladinBoardTurn) return refuse("Use this reaction on the encounter board.", "liveAuthority");
  const play = result.change.play ?? sheet.play;
  const state = { ...currentPaladinState(play, paladin) };
  if (name === "Divine Shield") sustain(state, name, { rounds: 1, detail: shield, revision: sheet.revisions.play + 1 });
  else {
    const roll = options.rollDie;
    if (!roll) return refuse("The encounter cannot roll this spell right now.");
    const rolled = Array.from({ length: 8 }, () => roll(4)).reduce((a, b) => a + b, 0);
    const light = receivesLight(sheet, paladin, healingSelf(sheet)) ? roll(6) : undefined;
    const healed = guided({ sheet, state, paladin }, spell, rolled, light);
    if ("ok" in healed) return healed;
  }
  result.change.play = { ...play, paladin: state };
}

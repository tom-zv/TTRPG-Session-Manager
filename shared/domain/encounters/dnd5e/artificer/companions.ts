import type { ArtificerAction, ArtificerCompanion, CannonMode } from "shared/DTO/pcSheets/artificer.js";
import type { PcSheet, PcSpell } from "shared/DTO/pcSheets/types.js";
import { requireAction, type ActionPlan, type Workshop } from "./draft.js";
import { artificerCasting, artificerOf, artificerState, modsFit, planName, signed, type Artificer } from "./rules.js";

export const ALLY_NAMES = {
  companion: "Reanimated Companion", defender: "Steel Defender", cannon: "Eldritch Cannon", homunculus: "Homunculus Servant",
};

export const companionMax = (ally: ArtificerCompanion, level: number) => ally.kind === "cannon" ? 5 * level : 5 + 5 * (ally.spellLevel ?? level);
const cannonDice = (level: number) => level >= 9 ? 3 : 2;

/** The companion's own checks and saves include Steel Bond or Magic Bond. The Swipe uses the creator's spell attack. */
export function allyStats(ally: ArtificerCompanion, owner: Artificer, { int, attack, dc, proficiency }: ReturnType<typeof artificerCasting>) {
  const { kind, modifications = [], spellLevel = 2 } = ally;
  const name = ALLY_NAMES[kind];
  const max = companionMax(ally, owner.level);
  const walk = modifications.includes("Gaunt") ? 45 : 30;
  const bond = kind === "homunculus" ? spellLevel : kind === "defender" ? proficiency : 0;
  const scores = kind === "homunculus" ? [4, 15, 12, 10, 10, 7] : kind === "defender" ? [14, 12, 14, 4, 10, 6]
    : kind === "companion" ? [11, 10, 16, 4, 10, 6] : [];
  const checks = scores.map(score => Math.floor((score - 10) / 2) + bond);
  const dice = kind === "homunculus" ? spellLevel : kind === "cannon" ? 0 : owner.level;
  const base = { name, max, checks, scores, dice, burst: undefined, reaction: undefined, attack: undefined, die: kind === "homunculus" ? 4 : 8, con: kind === "companion" ? 3 : kind === "defender" ? 2 : 1 };
  const attackRoll = signed(attack);
  switch (kind) {
    case "defender": return {
      ...base, ac: 12 + int, type: "Medium Construct", speed: "40 ft.",
      attack: `Rend ${attackRoll} · 5 ft. · 1d8 ${signed(2 + int)} Force`,
      reaction: `Deflect Attack · Disadvantage when a visible attacker within 5 ft. targets someone else.${owner.has("Improved Defender") ? ` Deal 1d4 ${signed(int)} Force to that attacker.` : ""}`,
      senses: "Darkvision 60 ft. · Passive 10 · Immune to Poison, Charmed, Exhaustion and Poisoned.",
    };
    case "homunculus": return {
      ...base, ac: 13, type: "Tiny Construct", speed: "20 ft. · Fly 30 ft.",
      attack: `Force Strike ${attackRoll} · 5 ft. or 30 ft. · 1d6 +${spellLevel} Force`,
      reaction: "Channel Magic · Deliver a touch spell while within 120 ft. of you.",
      senses: "Darkvision 60 ft. · Passive 10 · Telepathy 1 mile with you · Immune to Poison, Exhaustion and Poisoned. Evasion on Dexterity saves for half while able to act.",
    };
    case "companion": {
      const bloated = modifications.includes("Bloated");
      const gaunt = modifications.includes("Gaunt");
      const moist = modifications.includes("Moist");
      const improved = owner.has("Improved Reanimation");
      const burst = `Death Burst · 10 ft. · Dex DC ${dc} for half of ${improved ? 4 : 2}d4${bloated ? " " + signed(int) : ""} Necrotic.${improved ? " Ignore Necrotic resistance." : ""}`;
      return {
        ...base, ac: 10 + int, type: `${bloated ? "Large" : "Medium"} Undead`, burst,
        speed: `${walk} ft.${gaunt ? " · Climb 45 ft. including ceilings" : ""}${moist ? ` · Swim ${walk} ft. · Squeeze to 1 in.` : ""}`,
        attack: `Dreadful Swipe ${attackRoll} · 5 ft. · 1d${modifications.includes("Ferocity") ? 6 : 4} ${signed(int)} Necrotic${improved ? " ignoring resistance" : ""}. Blocks Opportunity Attacks until its next turn.${bloated ? " Push Large or smaller up to 10 ft." : ""}`,
        senses: "Blindsight 60 ft. · Passive 10 · Resists Necrotic and Poison. Immune to Lightning, Charmed, Exhaustion and Poisoned.",
      };
    }
    case "cannon": return {
      ...base, ac: 18, type: `${ally.size} object`, speed: ally.carried ? "Carried" : "15 ft. on activation",
      senses: `Immune to Poison and Psychic.${owner.has("Fortified Position") ? " Half Cover for allies and you within 10 ft." : ""}`,
    };
  }
}

export function cannonEffect(mode: CannonMode, level: number, casting: ReturnType<typeof artificerCasting>) {
  const dice = cannonDice(level);
  switch (mode) {
    case "Force Ballista": return `120 ft. · ${signed(casting.attack)} to hit · ${dice}d8 Force · push a creature up to 5 ft.`;
    case "Flamethrower": return `15 ft. cone · Dex DC ${casting.dc} for half of ${dice}d8 Fire. Ignites unattended flammable objects.`;
    case "Protector": return `Within 10 ft. · ${dice - 1}d8 +${casting.bonus} temporary HP for the cannon and chosen creatures`;
  }
}

export const servantSpell = (spell: PcSpell) => spell.level === 2 && spell.spellId !== undefined && spell.source === "EFA"
  && planName(spell.name) === "homunculus servant";

/** A successful cast (including a ritual) is the only payment. Recasting replaces the previous servant. */
export function withHomunculus(sheet: PcSheet, plan: ActionPlan): ActionPlan {
  if ("ok" in plan || !plan.cast) return plan;
  const { sourceId, spellId, castLevel } = plan.cast;
  const owner = artificerOf(sheet.build);
  const source = owner && sheet.build.spellSources.find(row => row.id === sourceId && row.classId === owner.id);
  if (!owner || !source?.spells.some(spell => spell.id === spellId && servantSpell(spell))) return plan;
  const state = artificerState(sheet, owner);
  const kept = (state.companions ?? []).filter(row => row.kind !== "homunculus");
  const ally: ArtificerCompanion = { kind: "homunculus", spellLevel: castLevel, hp: 5 + 5 * castLevel };
  const play = { ...plan.change.play ?? sheet.play, artificer: {
    ...state, companions: [...kept, ally],
  } };
  return { ...plan, change: { ...plan.change, play } };
}

function create(draft: Workshop, action: Extract<ArtificerAction, { type: "createCompanion" }>) {
  const { owner, state } = draft;
  const { kind, modifications = [], slot, secondSlot, twin } = action;
  const held = state.companions ?? [];
  const count = held.filter(ally => ally.kind === kind).length;
  requireAction(owner.has(ALLY_NAMES[kind]), "This companion needs its own subclass feature.");
  requireAction(kind === "cannon" || (!twin && !secondSlot), "Only Fortified Position allows a second cannon.");
  let allies: ArtificerCompanion[];
  if (kind === "defender") {
    requireAction(!slot, "Create a defender with Smith’s Tools, or revive a fallen one with a slot.");
    if (count || state.builtDefender) draft.requireLongRest(state.builtDefender);
    state.builtDefender = true;
    allies = [{ kind, hp: 5 + 5 * owner.level }];
  } else {
    const limit = kind === "cannon" && owner.has("Fortified Position") ? 2 : 1;
    requireAction(count + (twin ? 2 : 1) <= limit, "Dismiss an existing companion first.");
    requireAction(!secondSlot || (twin && slot), "Choose both slots for a paid pair.");
    if (slot) {
      draft.slot(slot);
      if (twin) draft.slot(secondSlot);
    } else draft.use(kind === "cannon" ? "eldritch-cannon" : "reanimated-companion");

    if (kind === "companion") {
      requireAction(modsFit(modifications, owner.level), "Choose the available number of different modifications at your Artificer level.");
      allies = [{ kind, hp: 5 + 5 * owner.level, modifications }];
    } else {
      requireAction(action.size && (!twin || action.secondSize), "Choose a size for each cannon.");
      allies = [{ kind, hp: 5 * owner.level, size: action.size, carried: action.carried }];
      if (twin) allies.push({ kind, hp: 5 * owner.level, size: action.secondSize, carried: action.secondCarried });
    }
  }
  state.companions = [...held.filter(ally => kind !== "defender" || ally.kind !== kind), ...allies];
}

function operate(draft: Workshop, action: Extract<ArtificerAction, { type: "companion" }>) {
  const { owner, state, casting } = draft;
  const { index, operation, amount } = action;
  const allies = [...state.companions ?? []];
  requireAction(allies[index], "Select a companion that is still here.");
  const ally = { ...allies[index] };
  const stats = allyStats(ally, owner, casting);
  const defender = ally.kind === "defender";
  const cannon = ally.kind === "cannon";
  requireAction(ally.hp > 0 || (defender && operation === "revive"), "A fallen Steel Defender needs revival or replacement.");
  const heal = (value: number) => {
    requireAction(ally.hp < stats.max, "This companion already has full HP.");
    ally.hp = Math.min(stats.max, ally.hp + Math.max(0, value));
  };
  let removed = false;
  switch (operation) {
    case "damage":
      requireAction(amount, "Enter the damage after resistance and immunity.");
      ally.hp = Math.max(0, ally.hp - amount);
      removed = !ally.hp && !defender;
      break;
    case "heal": case "lightning":
      requireAction(amount && (operation !== "lightning" || ally.kind === "companion"), "Only a Reanimated Companion absorbs Lightning.");
      heal(amount);
      break;
    case "hitDie":
      requireAction(state.rest === "short" && (ally.hitDiceSpent ?? 0) < stats.dice && amount && amount <= stats.die,
        "Use a remaining Hit Die at a Short Rest and enter its roll.");
      heal(Math.max(1, amount + stats.con));
      ally.hitDiceSpent = (ally.hitDiceSpent ?? 0) + 1;
      break;
    case "repair": case "repairOther": case "repairServant": {
      requireAction(defender && (ally.repairs ?? 0) < 3 && amount && amount >= 2 && amount <= 16,
        "Repair needs a remaining use and a 2d8 roll.");
      const repaired = Math.max(0, amount + casting.int);
      if (operation === "repair") heal(repaired);
      if (operation === "repairServant") {
        const at = allies.findIndex(row => row.kind === "homunculus" && row.hp < companionMax(row, owner.level));
        requireAction(allies[at], "Choose an injured Homunculus Servant on this sheet.");
        allies[at] = { ...allies[at], hp: Math.min(companionMax(allies[at], owner.level), allies[at].hp + repaired) };
      }
      ally.repairs = (ally.repairs ?? 0) + 1;
      break;
    }
    case "revive":
      requireAction(defender && !ally.hp && action.withinHour, "Touch a defender that died within the last hour.");
      draft.slot(action.slot);
      ally.hp = stats.max;
      break;
    case "detonate":
      requireAction(cannon && owner.has("Explosive Cannon"), "Detonation requires Explosive Cannon.");
      removed = true;
      break;
    case "transfer":
      requireAction(ally.kind === "companion" && owner.has("Refined Reanimation"), "Life Transfer requires Refined Reanimation.");
      removed = true;
      draft.heal(ally.hp);
      break;
    case "dismiss":
      requireAction(cannon || ally.kind === "companion", "Only a cannon or reanimated companion can be dismissed.");
      removed = true;
      break;
  }
  if (removed) allies.splice(index, 1);
  else allies[index] = ally;
  state.companions = allies;
}

export function companionAction(draft: Workshop, action: Extract<ArtificerAction, { type: "createCompanion" | "companion" }>) {
  if (action.type === "createCompanion") create(draft, action);
  else operate(draft, action);
}

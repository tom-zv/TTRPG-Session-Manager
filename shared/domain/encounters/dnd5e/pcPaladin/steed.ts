import type { PaladinAction, PaladinSteed } from "shared/DTO/pcSheets/paladin.js";
import type { PcConditionId, PcSheet } from "shared/DTO/pcSheets/types.js";
import { PC_LIMITS } from "../pcSheet.js";
import { castPaladinSpell, paladinMagic, revisedSpell } from "./casting.js";
import { deathKnight } from "./traits.js";
import { validHealingTarget } from "./healing.js";
import { incapacitated, paladinConditions, steedMaximum } from "./state.js";
import { refuse, use, type PaladinPlan, type PaladinUse } from "./use.js";

type Action = Extract<PaladinAction, {
  kind: "summon" | "mount" | "steedHp" | "steedCounter" | "steedFall" | "riderDied" | "bond" | "steedAction" | "touch" | "step" | "glare" | "ghostlyStride";
}>;

export const steedTypes = {
  Celestial: { damage: "radiant", ability: "Healing Touch" },
  Fey: { damage: "psychic", ability: "Fey Step" },
  Undead: { damage: "necrotic", ability: "Ghostly Stride" },
  Fiend: { damage: "necrotic", ability: "Fell Glare" },
} as const;

export const automaticFall = (sheet: PcSheet) => paladinConditions(sheet).some(({ name }) =>
  /^(paralyzed|petrified|stunned|unconscious)$/i.test(name.trim()));

function fallingOff(context: PaladinUse, steed: PaladinSteed, total: number): PaladinPlan {
  if (!steed.riding) return refuse("You are no longer mounted.");
  const { sheet } = context;
  const fails = automaticFall(sheet);
  const lines = [fails ? "Dexterity save automatically failed" : `Dexterity ${total} vs DC 10`];
  let play = sheet.play;
  if (!fails && total >= 10) {
    lines.push(`Stay mounted on ${steed.form}.`);
  } else {
    steed.riding = false;
    lines.push("Fall into an unoccupied space within 5 ft. of the mount.");
    if (sheet.calculated.defenses.conditionImmune.some(row => !row.note && /^prone$/i.test(row.value.trim()))) {
      lines.push("Immune to Prone");
    } else if (paladinConditions(sheet).some(row => /^prone$/i.test(row.name.trim()))) {
      lines.push("Already Prone");
    } else if (sheet.context.authority.kind === "live") {
      lines.push("Apply Prone on the encounter board.");
    } else {
      if (!sheet.context.capabilities.commands.includes("setConditions")) return refuse("Cannot edit conditions.", "capability");
      if (play.conditions.length >= PC_LIMITS.entries) return refuse("Remove an expired condition before adding Prone.");
      let index = sheet.revisions.play + 1;
      while (play.conditions.some(row => row.id === `fall-${index}`)) index++;
      const prone = { id: `fall-${index}` as PcConditionId, name: "Prone", source: "Fell from steed" };
      play = { ...play, conditions: [...play.conditions, prone] };
      lines.push("Landed Prone");
    }
  }
  return use(context, { rule: "steed", title: "Falling off", lines, play });
}

export function steedAction(context: PaladinUse, action: Action): PaladinPlan {
  const { sheet, state, paladin } = context;
  const magic = paladinMagic(sheet, paladin);
  const rule = "steed";
  if (action.kind === "summon") {
    if (action.type === "Undead" && !deathKnight(paladin.entry)) return refuse("Only a Death Knight can call an Undead steed.");
    if (action.swift && (!state.effects?.elder || !paladin.traits.elder)) return refuse("Swift Spells needs an active Elder Champion.");
    if (!action.unoccupied || action.feet > 30) return refuse("Choose an unoccupied space within 30 ft.");
    const result = castPaladinSpell(context, action.cast, spell => revisedSpell(spell, "Find Steed", 2));
    if ("ok" in result) return result;
    const rank = result.cast.castLevel;
    const steed: PaladinSteed = { form: action.form.trim(), type: action.type, rank, hp: steedMaximum(rank), riding: false, used: false, diceSpent: 0 };
    const lines = [`${steed.form} · Large ${steed.type} · AC ${10 + rank} · ${steed.hp} HP`];
    if (state.steed) lines.push(`${state.steed.form} was replaced. Its gear stays behind.`);
    state.steed = steed;
    return use(context, { rule, title: "Find Steed", timing: action.swift ? "bonus action" : "action", lines, cast: result.cast, play: result.play });
  }
  if (!state.steed || !paladin.traits.steed) return refuse("Summon your steed first.");
  const steed = { ...state.steed };
  state.steed = steed;
  const { type, form, rank, hp } = steed;
  const ownerDown = incapacitated(paladinConditions(sheet));
  const max = steedMaximum(rank);
  const done = (title: string, ...lines: string[]) => use(context, { rule, title, lines });
  const gone = () => {
    delete state.steed;
    return done("Steed gone", `${form} disappears and leaves its gear behind.`);
  };
  const heal = (amount: number, title: string) => {
    if (hp >= max) return refuse("The steed is at full HP.");
    steed.hp = Math.min(hp + amount, max);
    return done(title, `${form} · +${steed.hp - hp} HP · ${steed.hp} / ${max} HP`);
  };
  switch (action.kind) {
    case "mount": {
      if (action.riding === steed.riding) return refuse("The rider's position has changed.");
      if (action.riding && (action.feet > 5 || ["large", "huge", "gargantuan"].includes(sheet.calculated.size))) {
        return refuse("Mount from within 5 ft. as a creature smaller than Large.");
      }
      if (ownerDown) return refuse("You cannot mount or dismount while Incapacitated.");
      steed.riding = action.riding;
      return done(steed.riding ? "Mount" : "Dismount", `Use ${Math.floor((sheet.calculated.speeds.walk ?? 0) / 2)} ft. of movement.`);
    }
    case "riderDied": return gone();
    case "steedFall": return fallingOff(context, steed, action.total);
    case "steedCounter": {
      // A correction only updates this mount's counter. Keep the rider's pending hit, actions and spell payment.
      const spend = action.change === "spend";
      if (action.counter === "hitDie") {
        const next = steed.diceSpent + (spend ? 1 : -1);
        if (next < 0 || next > rank) return refuse("No steed Hit Die to adjust.", "resource");
        steed.diceSpent = next;
      } else {
        if (steed.used === spend) return refuse("That use is already recorded.", "resource");
        steed.used = spend;
      }
      return { change: { play: { ...sheet.play, paladin: state } } };
    }
    case "steedHp": {
      if (action.change === "die") {
        if (steed.diceSpent >= rank || action.amount > 10) return refuse("Use a remaining d10 and enter its roll.");
        steed.diceSpent++;
        return heal(action.amount + 2, "Steed Hit Die");
      }
      if (action.change === "heal") return heal(action.amount, "Heal steed");
      if (action.amount >= hp) return gone();
      steed.hp -= action.amount;
      return done("Steed damage", `${form} · −${action.amount} HP · ${steed.hp} / ${max} HP`);
    }
    case "bond":
      if (action.feet > 5 || action.rank < 1) return refuse("Life Bond requires healing from a level 1+ spell within 5 ft.");
      return heal(action.restored, "Life Bond");
    case "steedAction": {
      if (steed.acted && state.turn) return refuse(`The steed already used ${steed.acted} this turn.`);
      if (state.turn) steed.acted = action.action;
      if (action.action !== "Slam") return done(action.action, `${form} · ${action.action}`);
      if (steed.riding && !ownerDown) return refuse("A controlled mount can only Dash, Disengage or Dodge.");
      if (action.feet > 5) return refuse("Choose a creature within the steed's 5 ft. reach.");
      return done("Otherworldly Slam", `Melee attack ${magic.attack >= 0 ? "+" : ""}${magic.attack} · 1d8 + ${rank} ${steedTypes[type].damage}`);
    }
  }
  if (steed.used) return refuse("The steed's bonus action returns on a Long Rest.", "resource");
  steed.used = true;
  const ability = steedTypes[type].ability;
  switch (action.kind) {
    case "ghostlyStride": {
      if (type !== "Undead" || !deathKnight(paladin.entry)) return refuse("An Undead steed is required.");
      const lines = [`${form}${steed.riding ? " and rider" : ""} · Pass through creatures and objects as difficult terrain this turn.`];
      if (!action.inside) return done(ability, ...lines);
      const { mount, rider } = action.inside;
      if (steed.riding !== (rider !== undefined)) return refuse("Include Force damage for a mounted rider.");
      steed.hp = Math.max(0, hp - mount);
      lines.push(`${form} · ${mount} force · ${steed.hp} / ${max} HP`);
      if (!steed.hp) {
        delete state.steed;
        lines.push(`${form} disappears and leaves its gear behind.`);
      }
      if (!rider) return done(ability, ...lines);
      if (sheet.context.authority.kind === "live") return done(ability, ...lines, `Rider · Resolve ${rider} force on the encounter board.`);
      const { defenses } = sheet.calculated;
      const force = (kind: "resist" | "immune" | "vulnerable") =>
        defenses[kind].some(row => !row.note && row.value.toLowerCase() === "force");
      const amount = force("immune") ? 0 : Math.floor(rider / (force("resist") ? 2 : 1)) * (force("vulnerable") ? 2 : 1);
      const damage = context.planDamage(sheet, amount);
      if ("ok" in damage) return damage;
      lines.push(`Rider · ${amount} force`);
      return use(context, { rule, title: ability, lines, ...damage.change });
    }
    case "step":
      if (type !== "Fey" || !action.unoccupied || action.feet > 60) return refuse("A Fey steed needs an unoccupied destination within 60 ft.");
      return done(ability, `Teleport ${form}${steed.riding ? " and rider" : ""} up to 60 ft.`);
    case "glare":
      if (type !== "Fiend" || !action.visible || action.target.feet > 60) return refuse("Choose a creature the Fiend can see within 60 ft.");
      return done(ability, `${action.target.name} · Wisdom DC ${magic.dc} or Frightened through the end of your next turn`);
    case "touch": {
      const { target } = action;
      if (type !== "Celestial" || action.feet > 5 || "feet" in target && target.feet > 5) return refuse("Choose a creature within 5 ft. of the Celestial.");
      const amount = action.rolled + rank;
      if (target.kind === "steed") return heal(amount, ability);
      const issue = validHealingTarget(sheet, target);
      if (issue) return issue;
      const currentHp = target.kind === "self" ? Math.min(sheet.vitals.maxHp, sheet.vitals.currentHp + amount) : undefined;
      const name = target.kind === "other" ? target.name : "You";
      const lines = [`${name} · +${currentHp === undefined ? amount : currentHp - sheet.vitals.currentHp} HP`];
      if (target.kind !== "self") lines.push(target.kind === "board" ? "Apply this on the board." : "Apply this to the recipient.");
      return use(context, { rule, title: ability, lines, currentHp });
    }
  }
}

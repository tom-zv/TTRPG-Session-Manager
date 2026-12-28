import type { ChannelAction, GroupChannel, PaladinGroup, PaladinTarget } from "shared/DTO/pcSheets/paladin.js";
import { attackWeapons } from "./armory.js";
import { paladinMagic } from "./casting.js";
import { validHealingTarget } from "./healing.js";
import { incapacitated, paladinConditions } from "./state.js";
import { PALADIN_TRAITS } from "./traits.js";
import { refuse, use, type PaladinPlan, type PaladinUse } from "./use.js";

interface GroupRule {
  range: number;
  rounds?: number;
  save?: "Wisdom" | "Strength";
  confirm: string;
  result: string;
  repeat?: string;
}

/** The same targeting rules drive the form, validation, and the active effects list. */
export const groupRule: Record<GroupChannel, GroupRule> = {
  abjure: {
    range: 60, rounds: 10, save: "Wisdom", confirm: "I present a Holy Symbol or weapon and can see these creatures",
    result: "Frightened until damaged. Each turn choose just one of movement, an action or a Bonus Action.",
  },
  wrath: {
    range: 15, rounds: 10, save: "Strength", confirm: "I can see each creature",
    result: "Restrained by vines.", repeat: "Repeat the save at the end of each turn.",
  },
  challenge: {
    range: 30, save: "Wisdom", confirm: "I can see each creature",
    result: "Cannot willingly move beyond 30 ft. Ends if moved farther away, or if you die or become Incapacitated.",
  },
  presence: {
    range: 30, rounds: 10, save: "Wisdom", confirm: "I can see each creature",
    result: "Frightened of you.", repeat: "Repeat the save at the end of each turn.",
  },
  will: {
    range: 30, rounds: 10, confirm: "I can see each chosen creature",
    result: "Advantage on Intelligence, Wisdom and Charisma saves.",
  },
  extraplanar: {
    range: 30, rounds: 10, save: "Wisdom", confirm: "I present my Holy Symbol and included every Aberration, Celestial, Elemental, Fey and Fiend that can hear me in range",
    result: "Turned until damaged. Flee, avoid ending within 30 ft. and use an action only to Dash, escape restraint or Dodge if unable to move.",
  },
  control: {
    range: 30, rounds: 14400, save: "Wisdom", confirm: "I can see this Undead",
    result: "Obeys your commands for 24 hours or until you use Control Undead again.",
  },
  dreadful: {
    range: 30, rounds: 10, save: "Wisdom", confirm: "Each chosen creature can see me",
    result: "Frightened of you.", repeat: "Repeat the save only when ending a turn more than 30 ft. from you.",
  },
};

export function groupLimit(rule: GroupChannel, bonus: number) {
  if (rule === "abjure" || rule === "will") return bonus;
  if (rule === "control") return 1;
}

const key = (name: string) => name.trim().toLowerCase();
export function distinctTargets(targets: PaladinTarget[], range: number) {
  const unique = new Set(targets.map(target => key(target.name)));
  return !unique.has("") && unique.size === targets.length && targets.every(target => target.feet <= range);
}

function group(context: PaladinUse, action: Extract<ChannelAction, { kind: "group" }>): PaladinPlan {
  const { state, sheet, paladin } = context;
  const { rule, targets, confirmed, cr } = action;
  const { range, save, rounds, confirm, result } = groupRule[rule];
  const { dc, bonus } = paladinMagic(sheet, paladin);
  const max = groupLimit(rule, bonus);
  const self = rule === "will";
  if ((!self && !targets.length) || !distinctTargets(targets, range)) return refuse(`Choose distinct creatures within ${range} ft.`);
  if (max !== undefined && targets.length > max) return refuse(`Choose at most ${max}.`);
  if (self && targets.some(row => key(row.name) === "you")) return refuse("You are already included.");
  if (targets.length && !confirmed) return refuse(confirm + ".");
  if (rule === "control") {
    if (cr === undefined || cr >= paladin.entry.level) return refuse(`Choose an Undead below CR ${paladin.entry.level}.`);
  } else if (cr !== undefined) return refuse("Only Control Undead uses CR.");
  const names = targets.map(row => row.name.trim());
  if (self) names.unshift("You");
  const active: PaladinGroup = { rule, rounds, revision: context.sheet.revisions.play + 1, dc: save ? dc : undefined, targets: names.map(name => ({ name, pending: !!save })) };
  // A second use of Control Undead immediately releases the prior target, even if the new target saves.
  const kept = state.groups?.filter(row => rule !== "control" || row.rule !== rule) ?? [];
  state.groups = [...kept, active];
  const lines = [names.join(" · "), ...(save ? [`${save} save · DC ${dc}`] : []), result];
  return use(context, { rule, cost: { pool: rule }, lines });
}

function resolve(context: PaladinUse, action: Extract<ChannelAction, { kind: "resolve" }>): PaladinPlan {
  const { state, sheet } = context;
  const groups = [...state.groups ?? []];
  const group = groups[action.group];
  const target = group?.targets.find(entry => entry.name === action.target);
  if (!target) return refuse("That target is no longer affected.");
  if (action.result !== "end" && !target.pending && !groupRule[group.rule].repeat) return refuse("There is no pending save.");
  const targets = action.result === "failed" ? group.targets.map(entry => entry === target ? { ...entry, pending: false } : entry)
    : group.targets.filter(entry => entry !== target);
  if (targets.length) groups[action.group] = { ...group, targets };
  else groups.splice(action.group, 1);
  state.groups = groups;
  state.last = {
    rule: group.rule, title: PALADIN_TRAITS[group.rule].name,
    lines: [`${target.name} · ${action.result === "failed" ? groupRule[group.rule].result : action.result === "saved" ? "Saved" : "Effect ended"}`],
  };
  return { change: { play: { ...sheet.play, paladin: state } } };
}

function tide(context: PaladinUse, action: Extract<ChannelAction, { kind: "tide" }>): PaladinPlan {
  const { sheet, paladin } = context;
  const { self, targets, rolled, confirmed } = action;
  if ((!self && !targets.length) || !distinctTargets(targets, 30) || !confirmed) {
    return refuse("Choose creatures at half HP or less who can hear you within 30 ft.");
  }
  const hp = Math.max(1, rolled + paladinMagic(sheet, paladin).cha);
  const lines = targets.map(row => `${row.name} · +${hp} HP`);
  let currentHp;
  if (self) {
    const issue = validHealingTarget(sheet, self);
    if (issue) return issue;
    if (self.kind === "other" || sheet.vitals.currentHp * 2 > sheet.vitals.maxHp ||
      paladinConditions(sheet).some(condition => key(condition.name) === "deafened")) return refuse("You must be Bloodied and able to hear yourself.");
    const total = Math.min(hp, sheet.vitals.maxHp - sheet.vitals.currentHp);
    if (self.kind === "self") currentHp = sheet.vitals.currentHp + total;
    lines.unshift(`You · +${total} HP${self.kind === "board" ? " on the encounter board" : ""}`);
  }
  return use(context, { rule: "tide", cost: { pool: "tide" }, lines, currentHp });
}

export function channelAction(context: PaladinUse, action: ChannelAction): PaladinPlan {
  const { state, paladin, sheet } = context;
  switch (action.kind) {
    case "group": return group(context, action);
    case "resolve": return resolve(context, action);
    case "tide": return tide(context, action);
    case "vow": case "transfer": {
      const { name, feet } = action.target;
      const prior = state.effects?.vow;
      const transfer = action.kind === "transfer";
      if (feet > 30) return refuse("Choose a different target within 30 ft.");
      if (transfer) {
        if (!prior?.targets?.length || !action.dropped || key(prior.targets[0]) === key(name)) return refuse("Transfer only when the previous target drops to 0 HP.");
      } else if (!action.visible) return refuse("You must see the target when you make your vow.");
      const rounds = transfer && prior ? prior.rounds : 10;
      return use(context, {
        rule: "vow", timing: transfer ? "other" : "action", ...(transfer ? {} : { cost: { pool: "vow" } }),
        effect: { rounds, ...(transfer && prior?.countedRound !== undefined && { countedRound: prior.countedRound }),
          targets: [name], detail: "Advantage on attacks against this creature" },
        lines: [`${name} · Advantage on attacks for ${rounds} rounds`, transfer ? "Vow transferred · no action or Channel required" : "Part of the Attack action"],
      });
    }
    case "sacredWeapon": {
      if (!action.held) return refuse("Choose a Melee weapon you hold as you take the Attack action.");
      const selected = action.weaponId && attackWeapons(sheet, paladin).find(row => row.id === action.weaponId && !row.ranged && !row.unarmed);
      if (action.weaponId && (!selected || selected.name !== action.weapon)) return refuse("Choose a currently available Melee weapon.");
      const { bonus } = paladinMagic(sheet, paladin);
      const detail = `+${bonus} to hit, choose normal or radiant damage on each hit, bright light 20 ft. and dim 20 ft. farther. Ends if no longer carried.`;
      return use(context, { rule: action.kind, timing: "action", cost: { pool: action.kind },
        effect: { rounds: 100, targets: [action.weapon], ...(selected && { weaponId: selected.id }), detail }, lines: [`${action.weapon} · 10 minutes`, detail] });
    }
    case "guided": {
      if (!action.undecided || incapacitated(paladinConditions(sheet))) return refuse("Choose after rolling but before learning whether you hit.");
      return use(context, { rule: action.kind, cost: { pool: action.kind }, lines: [`Attack · ${action.attack} + 10 = ${action.attack + 10}`] });
    }
    case "athlete": case "peace": {
      const athlete = action.kind === "athlete";
      const detail = athlete ? "Athletics (Strength) and Acrobatics (Dexterity) with Advantage. Jumps +10 ft. using movement."
        : "+5 to Charisma (Persuasion) checks";
      return use(context, { rule: action.kind, cost: { pool: action.kind },
        effect: { rounds: athlete ? 600 : 100, detail }, lines: [detail, athlete ? "1 hour" : "10 minutes"] });
    }
  }
}

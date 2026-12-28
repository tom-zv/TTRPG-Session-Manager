import type { PcMonkPlay } from "shared/DTO/pcSheets/monk.js";
import { pcWeaponHas } from "../pcWeaponRules.js";
import { dice, option, type MonkKit, type MonkOption, type MonkUse } from "./kit.js";

const comboKey = (target: string) => "combo-" + target.trim().toLowerCase();
export const comboBonus = (state: PcMonkPlay, target: string | undefined) =>
  target ? state.effects.find(effect => effect.key === comboKey(target))?.amount ?? 0 : 0;

export function recordMelee(use: MonkUse) {
  if (!use.target) return;
  const hits = comboBonus(use.state, use.target) + 1;
  use.effect(comboKey(use.target), `Combo · ${use.target} · +${hits} to next unarmed hit`, "turn", {
    amount: hits, target: use.target,
  }, "fists");
}

function cleanHits(kit: MonkKit) {
  const { sheet, add } = kit;
  const light = sheet.inventory.items.flatMap(row => {
    if (!row.equipped || !pcWeaponHas(row, "light")) return [];
    const attack = sheet.calculated.suggestedAttacks.find(entry => entry.rowId === row.rowId);
    const damage = attack?.damage[0];
    if (!damage?.dice) return [];
    const bonus = (damage.flat ?? 0) + (damage.ability ? sheet.calculated.abilities[damage.ability].modifier : 0);
    const melee = row.rules?.category === "melee weapon";
    return [option(row.rowId, row.name, `Deal ${damage.type || "weapon"} damage. Count 1s as 2s. For a ranged attack, leave the target empty.`, {
      roll: { ...dice(damage.dice.sides, damage.dice.count, bonus), twos: true },
      ...(melee ? { target: "optional" as const, use: recordMelee } : {}),
    })];
  });
  add("fists", "Turn", "Clean Hits", "On a hit with a Light weapon", light);
  add("fists", "Turn", "Combo Strikes", "After a melee hit rolled elsewhere", [
    option("hit", "Record a melee hit", "Include other melee hits here. Unarmed damage and Clean Hits already count a named target.", {
      target: "required", use: recordMelee,
    }),
  ]);
}

/** A creature can have its own pending Cocoon while another creature's is still waiting for a hit. */
const mistKey = (target?: string) => target ? "mist-other-" + target.toLowerCase() : "mist-self";
const pendingKey = (target?: string) => target ? "cocoon-other-" + target.toLowerCase() : "cocoon-self";

export function offerCocoon(use: MonkUse, faces: number, self: boolean) {
  const target = self ? undefined : use.target;
  if (!self && !target) {
    use.say("Wrap the creature with Enveloping Mist using one healing die.");
    return;
  }
  use.effect(pendingKey(target), `Roll d${faces} for ${target ?? "your"} Life Cocoon`, "untilRest", { target, amount: faces }, "mist");
  use.say("Roll for Life Cocoon under Recovery.");
}

function mist(kit: MonkKit) {
  const { add, state } = kit;
  const wrap = (use: MonkUse, target?: string) => {
    use.end(pendingKey(target));
    use.effect(mistKey(target), `Life Cocoon · ${target ?? "myself"} · ${use.roll}`, "untilRest", {
      target, amount: use.roll, locked: true,
    }, "mist");
  };
  const pending = state.effects.filter(row => row.key.startsWith("cocoon-"));
  const active = state.effects.filter(row => row.key.startsWith("mist-"));
  const choices: MonkOption[] = pending.map(row => option(row.key, row.target ?? "Myself", "Roll another die of the kind used for healing.",
    { roll: dice(row.amount!, 1, 0, "Life Cocoon"), use: use => wrap(use, row.target) }));
  for (const sides of [4, 6, 8, 10, 12, 20]) {
    choices.push(option("d" + sides, "Another healing feature · d" + sides, "Enter the healed creature, or leave blank for yourself.", {
      target: "optional", roll: dice(sides, 1, 0, "Life Cocoon"), use: use => wrap(use, use.target),
    }));
  }
  add("mist", "Recovery", "Enveloping Mist", "After restoring HP with a spell or feature", choices, "wrap");
  add("mist", "Defense", "Life Cocoon", "Reaction to an attack hitting the healed creature", active.map(row =>
    option(row.key, row.target ?? "Myself", `Reduce the hit by ${row.amount} before the creature’s next turn, then end the mist.`, {
      incoming: true, use: use => { use.say(`${Math.max(0, use.incoming - row.amount!)} damage remains.`); use.end(row.key); },
    })));
  add("mist", "Recovery", "Life Cocoon expires", "Start of the healed creature’s turn", active.map(row =>
    option(row.key, row.target ?? "Myself", `Grant ${row.amount} temporary HP, then end the mist.`, {
      temporaryHp: row.target ? undefined : row.amount,
      use: use => { if (!row.target) use.temporary(row.amount!); use.end(row.key); },
    })), "mistEnds");
}

function stagger(kit: MonkKit) {
  const { dex, wis, add, effect } = kit;
  const deferred = effect("delayed")?.amount ?? 0;
  const reduction = Math.max(1, dex);
  const track = (use: MonkUse, amount: number) => {
    if (amount <= 0) use.end("delayed");
    else use.effect("delayed", `Delayed Reaction · ${amount}d6 due at end of turn`, "special", { amount, locked: true }, "sway");
  };
  add("sway", "Defense", "Defer Damage", "When you take damage", [
    option("defer", "Apply reduced damage", `Reduce incoming damage by ${reduction} and add one delayed d6. Enter the damage here only once.`, {
      incoming: true,
      use: use => {
        if (!use.incoming) return;
        const amount = Math.max(0, use.incoming - reduction);
        use.say(`Take ${amount} now.`);
        use.lose(amount);
        track(use, deferred + 1);
      },
    }),
  ]);
  if (!deferred) return;
  add("sway", "Turn", "Purify", "Bonus action", [
    option("purify", `Remove ${Math.min(deferred, Math.max(0, wis))}d6`, "Remove delayed dice up to your Wisdom modifier.", {
      blocked: wis < 1 ? "Your Wisdom modifier is not positive." : undefined,
      use: use => track(use, deferred - wis),
    }),
  ], "purify");
  const count = Math.min(deferred, 100);
  add("sway", "Defense", "Delayed Reaction", "At the end of your turn", [
    option("resolve", "Take Force damage", "Roll all remaining delayed dice and clear them.", {
      roll: dice(6, count, 0, "Force"), use: use => { use.lose(use.roll); track(use, deferred - count); },
    }),
  ], "delayed");
}

export function addWarcraft(kit: MonkKit) {
  kit.add("elusive", "Defense", "Elusive Brawler", "Reaction when you take damage", [
    option("dodge", "Reactive Dodge", "Take the Dodge action.", { use: use => use.effect("dodge", "Dodge", "start") }),
  ]);
  if (kit.has("mist")) mist(kit);
  if (kit.has("sway")) stagger(kit);
  if (kit.has("fists")) cleanHits(kit);
}

import type { PcInventoryRow } from "shared/DTO/pcSheets/types.js";
import { pcAttackRow } from "../pcAttackCount.js";
import { pcDrawnWeapon, pcItemWielder } from "../pcItemEffects.js";
import { pcWeaponHas } from "../pcWeaponRules.js";
import { kenseiRows, sharpenable } from "./kensei.js";
import { dice, halfDamage, option, signed, usedThisTurn, type MonkKit, type MonkPick } from "./kit.js";

const choose = (rows: PcInventoryRow[]): MonkPick | undefined => rows.length ? {
  label: "Weapon", values: rows.map(row => ({ key: row.rowId, label: row.name })),
} : undefined;

export function addKensei(kit: MonkKit) {
  const { add, has, kensei, effect, die, sheet } = kit;
  if (!has("kenseiWeapons")) return;
  const melee = kensei.filter(row => row.rules?.category === "melee weapon");
  add("parry", "Defense", "Agile Parry", "After an unarmed strike in your Attack action", [
    option("parry", "Guard with a melee weapon", "AC +2 until your next turn while holding the weapon and able to act.", {
      pick: choose(melee), blocked: !melee.length ? "Hold a melee Kensei weapon." : kit.incapacitated ? "Incapacitated." : undefined,
      use: use => {
        const held = melee.find(row => row.rowId === use.choices[0])!;
        use.effect("parry", `Agile Parry · ${held.name} · AC +2`, "start", { rowId: held.rowId });
      },
    }),
  ]);
  const ranged = kensei.filter(row => row.rules?.category === "ranged weapon" || pcWeaponHas(row, "thrown"));
  add("shot", "Subclass", "Kensei’s Shot", "Bonus action", [
    option("shot", "Enhance ranged attacks", "Add 1d4 of the weapon’s damage type on each ranged Kensei hit this turn.", {
      use: use => use.effect("shot", "Kensei’s Shot · +1d4 on ranged hits", "turn"),
    }),
  ]);
  if (effect("shot")) add("shot", "Turn", "Kensei’s Shot damage", "On each ranged hit this turn", [
    option("damage", "Extra weapon damage", "Include a thrown Kensei weapon if used for a ranged attack.", {
      pick: choose(ranged), blocked: !ranged.length ? "Equip a ranged or thrown Kensei weapon." : undefined, roll: dice(4),
    }),
  ], "shotDamage");
  add("blade", "Turn", "Deft Strike", "On a Kensei weapon hit · once on your turn", [
    option("extra", "Extra weapon damage", "Kensei attacks count as magical against resistance and immunity.", {
      focus: 1, roll: dice(die), pick: choose(kensei),
      blocked: !kensei.length ? "Hold a Kensei weapon." : effect("deft") ? usedThisTurn : undefined,
      use: use => use.effect("deft", "Deft Strike used", "start", { locked: true }),
    }),
  ]);
  const { build, inventory: { items } } = sheet;
  const offered = kenseiRows(kit, items, false).filter(row => {
    // A stowed weapon whose attack follows it is judged as it is once drawn, as that attack is.
    const attack = build.attacks.find(entry => pcAttackRow(entry, [row]));
    const drawn = attack && pcDrawnWeapon(build, items, attack, pcItemWielder(build, sheet.entity.alignment));
    return sharpenable(row, drawn?.modifiers ?? sheet.calculated.itemModifiers);
  });
  add("sharpen", "Subclass", "Sharpen the Blade", "Bonus action", [1, 2, 3].map(amount =>
    option(String(amount), `+${amount} to attack and damage`, "Touch one Kensei weapon for a 1 minute bonus. Sharpening again ends the previous bonus.", {
      focus: amount, pick: choose(offered),
      blocked: !offered.length ? "Choose a Kensei weapon with no existing magic attack and damage bonus." : undefined,
      use: use => {
        const weapon = offered.find(row => row.rowId === use.choices[0])!;
        use.effect("sharpen", `${weapon.name} · +${amount} to attack and damage`, "minute", { rowId: weapon.rowId, amount });
      },
    })));
  const attacks = kit.weapons.flatMap(row => {
    const attack = sheet.calculated.suggestedAttacks.find(attack => attack.rowId === row.rowId);
    if (!attack || typeof attack.rollValue !== "number") return [];
    return [option(row.rowId, row.name, "Reroll the missed attack with this Monk weapon.", {
      roll: dice(20, 1, attack.rollValue, "Attack"), blocked: effect("accuracy") ? usedThisTurn : undefined,
      use: use => use.effect("accuracy", "Unerring Accuracy used", "start", { locked: true }),
    })];
  });
  add("accuracy", "Turn", "Unerring Accuracy", "On a miss · once on your turn", attacks.length ? attacks
    : [option("none", "Reroll", "Any Monk weapon qualifies.", { blocked: "Equip a Monk weapon." })]);
}

export function addSunSoul(kit: MonkKit) {
  const { add, has, dc, die, dex, level, proficiency, wis, effect } = kit;
  if (!has("bolt")) return;
  const arcDc = kit.sheet.calculated.spells.find(spell => spell.binding?.kind === "resource"
    && spell.binding.classId === kit.entry.id && spell.eligible && spell.rights?.poolId === kit.focus?.id
    && spell.name.toLowerCase() === "burning hands")?.dc ?? dc;
  add("bolt", "Subclass", "Radiant Sun Bolt", "Attack", [
    option("bolt", "Fire one bolt", `Ranged spell attack ${signed(dex + proficiency)} within 30 ft. Replaces one attack.`, {
      roll: dice(die, 1, dex, "Radiant"), target: "optional",
    }),
  ]);
  add("bolt", "Turn", "Two more Sun Bolts", "Bonus action after a Sun Bolt in your Attack action", [
    option("pair", "Fire two more", "Make two separate attacks. Roll each with Radiant Sun Bolt.", {
      focus: 1, use: use => use.effect("pair", "Two additional Radiant Sun Bolts", "turn"),
    }),
  ], "extraBolts");
  add("arc", "Subclass", "Searing Arc Strike", "Bonus action immediately after Attack",
    Array.from({ length: Math.max(0, Math.floor(level / 2) - 1) }, (_, i) => {
      const rank = i + 1;
      return option(String(rank), `Burning Hands · level ${rank}`, `15 ft Cone. Dexterity DC ${arcDc}. Fire, half on success. No spell slot.`, {
        focus: rank + 1, castsSpell: true, roll: dice(6, 2 + rank), use: halfDamage,
      });
    }));
  add("sunburst", "Subclass", "Searing Sunburst", "Action", [0, 1, 2, 3].map(focus => {
    const count = (1 + focus) * 2;
    return option(String(focus), `${count}d6 Radiant`, `20 ft radius within 150 ft. Constitution DC ${dc} negates. Opaque Total Cover protects.`, {
      focus, roll: dice(6, count),
    });
  }));
  const dark = !!effect("sunOff");
  add("sunShield", "Subclass", "Sun Shield", "Bonus action", [
    option(dark ? "restore" : "extinguish", dark ? "Restore light" : "Extinguish light",
      "While lit, shed Bright Light for 30 ft, Dim Light for another 30 ft and retaliate on a melee hit.", {
        use: use => dark ? use.end("sunOff") : use.effect("sunOff", "Sun Shield extinguished", "special", { locked: true }),
      }),
  ], "sunLight");
  if (!dark) add("sunShield", "Defense", "Sun Shield", "Reaction when hit in melee", [
    option("retaliate", "Damage the attacker", `Deal ${5 + wis} Radiant damage.`, { target: "optional" }),
  ]);
}

export function addLongDeath({ add, has, dc, level, wis, sheet }: MonkKit) {
  if (!has("deathTouch") && !has("reaping") && !has("masteryDeath") && !has("longDeath")) return;
  const temporary = Math.max(1, level + wis);
  add("deathTouch", "Subclass", "Touch of Death", "When you reduce a creature within 5 ft to 0 HP", [
    option("gain", "Gain temporary HP", `Gain ${temporary} temporary HP.`, { temporaryHp: temporary, use: use => use.temporary(temporary) }),
  ]);
  add("reaping", "Subclass", "Hour of Reaping", "Action", [
    option("frighten", "Frighten nearby creatures", `Each creature within 30 ft that sees you makes a Wisdom save, DC ${dc}. On failure, Frightened through your next turn.`, {
      use: use => use.effect("reaping", "Hour of Reaping · Frightened on failure", "next"),
    }),
  ]);
  // SCAG p131. Apply the replacement before dropping to 0 would end Superior Defense.
  const threshold = sheet.vitals.currentHp + sheet.vitals.tempHp;
  add("masteryDeath", "Defense", "Mastery of Death", "When reduced to 0 HP · no action", [
    sheet.context.authority.kind !== "persistent"
      ? option("board", "Review the hit on the board", "Choose Mastery of Death in Damage before applying a hit that would reduce you to 0 HP.", {
        blocked: "The combat board handles this hit and its 1 Focus cost together.",
      })
      : sheet.vitals.currentHp
      ? option("prevent", "Take the hit and stay at 1 HP", `Enter damage after reductions (at least ${threshold}). Includes temporary HP. Record the hit only once.`, {
        focus: 1, incoming: threshold, use: use => use.setOneHp(),
      })
      : option("survive", "Already recorded 0 HP", "If this hit just reduced you to 0, stay at 1 HP instead.", {
        focus: 1, use: use => use.setOneHp(),
      }),
  ]);
  add("longDeath", "Subclass", "Touch of the Long Death", "Action", Array.from({ length: 10 }, (_, i) =>
    option(String(i + 1), `${(i + 1) * 2}d10 Necrotic`, `Touch a creature within 5 ft. Constitution DC ${dc}, half on success.`, {
      focus: i + 1, roll: dice(10, 2 * (i + 1)), target: "optional", use: halfDamage,
    })));
}

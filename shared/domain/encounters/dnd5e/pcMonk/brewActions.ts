import { activeBrew, ageBrew, brewLabel } from "./brewing.js";
import { dice, option, pick, type MonkKit, type MonkOption } from "./kit.js";

/** The two styles share only Tipsy Sway. One follows Patient Defense and the other follows Flurry. */
export function addTipsySway(kit: MonkKit) {
  const { has, add, conditions, effect, dc } = kit;
  const prone = conditions.find(row => row.name.trim().toLowerCase() === "prone");
  add(has("leap") ? "leap" : "oldLeap", "Turn", "Leap to Your Feet", "While Prone", [
    option("stand", "Stand for 5 ft", "Spend 5 ft of movement to stand.", {
      blocked: !prone ? "You aren’t Prone." : undefined, use: use => use.clearCondition(prone!.id),
    }),
  ]);
  add(has("redirect") ? "redirect" : "oldRedirect", "Defense", "Redirect Attack", "Reaction to a melee miss", [
    option("redirect", "Redirect the attack", `After ${has("redirect") ? "an enemy" : "a creature"} misses you, the attack hits another creature you can see within 5 ft of you. It can’t be the attacker.`, {
      focus: 1, target: "optional",
    }),
  ]);
  add("luck", "Subclass", "Drunkard’s Luck", "When rolling with Disadvantage", [
    option("cancel", "Cancel Disadvantage", "Cancel it for this roll.", {
      focus: 2, pick: pick("Roll", ["Ability check", "Attack", "Saving throw"]),
    }),
  ]);
  if (effect("frenzy")) {
    const key = (target: string) => "frenzy-" + target.toLowerCase();
    add("frenzy", "Turn", "Intoxicated Frenzy", "During the extra movement from Patient Defense", [
      option("strike", "Strike a creature", `Within 5 ft. Once per creature this turn. On a hit, Dexterity DC ${dc} or Prone.`, {
        target: "required", checkTarget: target => effect(key(target)) && "Already targeted this turn.",
        use: use => use.once(key(use.target!), `Frenzy · ${use.target}`),
      }),
    ]);
  }
}

export function addBrewActions(kit: MonkKit) {
  const { has, add, sheet, state, proficiency, die, wis } = kit;
  if (!has("brew")) return;
  const bottle = state.bottle;
  const drink = activeBrew(state);
  const flavors = drink?.flavors ?? [];
  const choices: MonkOption[] = [];
  if (bottle) {
    const { flavors, hours, vessel, grant } = bottle;
    const spirit = flavors.includes("Heavenly Spirit");
    const luck = flavors.includes("Drunkard's Luck");
    choices.push(option("drink", "Drink " + flavors.join(" + "),
      `Drink the whole ${vessel} in 1 minute. Only you benefit for ${hours} hour${hours === 1 ? "" : "s"}.${drink ? " Replaces the previous brew." : ""}${luck ? " Gain Heroic Inspiration." : ""}`, {
        counter: "mystic-brew",
        ...(spirit ? { pick: pick("Resistance", ["Cold", "Necrotic", "Psychic", "Radiant"], 2) } : {}),
        use: use => {
          delete use.state.bottle;
          const dip = sheet.build.pools.find(row => row.resourceKey === "refreshing-dip" && row.scaling?.classId === kit.entry.id);
          if (dip) delete use.play.spent[dip.id];
          if (luck) use.play.inspired = true;
          use.effect("drink", brewLabel(flavors, hours, use.choices), "special",
            { flavors, amount: hours, resistances: use.choices }, grant);
        },
      }));
    choices.push(option("discard", "Discard this pint", "Pour it out. Brew again at the next rest.", {
      use: use => { delete use.state.bottle; },
    }));
  }
  add("brew", "Subclass", "Mystic Brew", "Drink the stored pint", choices.length ? choices : [
    option("none", "No pint stored", "Choose a brew with Brewer’s Supplies and a bottle or flask on your next rest.", {
      blocked: "Brew at the end of a short or long rest.",
    }),
  ]);
  if (!drink?.amount) return;
  const hours = drink.amount;
  add("brew", "Effects", "Time since drinking", "When time passes outside a rest",
    Array.from({ length: hours }, (_, i) => option(String(i + 1), `${i + 1} hour${i === 0 ? "" : "s"}`,
      `Advance game time for this drink. ${hours - i - 1} hours will remain.`, { use: use => ageBrew(use.state, i + 1) })), "ageDrink");
  if (flavors.includes("Cinnamon Dragon")) add("brew", "Subclass", "Cinnamon Dragon", "Magic action", [
    option("breathe", "Exhale toxic flames", `30 ft Cone. Dexterity DC ${8 + proficiency + wis}. Failure deals Fire damage and Poisons through the creature’s next turn. Success deals half and no Poison.`,
      { roll: dice(die, 4), use: use => use.say(`On a success, take ${Math.floor(use.roll / 2)} Fire.`) }),
  ], "cinnamon");
  if (flavors.includes("Refreshing Dip")) add("brew", "Recovery", "Refreshing Dip", "When you regain HP", [
    option("heal", "Regain additional HP", "Roll one die from this drink’s pool.", {
      counter: "refreshing-dip", roll: dice(die, 1, 0, "Healing"), use: use => use.heal(use.roll),
    }),
  ], "dip");
  if (flavors.includes("Blue Lightning")) add("wizened", "Turn", "Blue Lightning", "As part of a reaction", [
    option("strike", "Extra Unarmed Strike", "The reaction must be neither an Opportunity Attack nor a spell. This strike uses no additional reaction.", {
      target: "optional",
    }),
  ], "lightning");
  if (flavors.includes("Drunkard's Luck")) add("wizened", "Subclass", "Drunkard’s Luck", "On a check or save without Heroic Inspiration", [
    option("inspire", "Gain Heroic Inspiration", "Gain it for the roll.", {
      blocked: sheet.play.inspired ? "You already have Heroic Inspiration." : undefined,
      pick: pick("Roll", ["Ability check", "Saving throw"]), use: use => { use.play.inspired = true; },
    }),
  ], "drinksLuck");
}

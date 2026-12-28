import type { PcDruidCall } from "shared/DTO/pcSheets/druid.js";
import { calledHp, druidCalls } from "./calls.js";

export interface CalledAttack {
  name: string;
  reach: string;
  damage: string;
  type: string;
  effect?: string;
  extra?: { when: string; damage: string; type: string };
}

interface CalledCreature {
  name: string;
  type: "Beast" | "Fey" | "Elemental" | "Plant";
  size: string;
  speed: string;
  ac: number;
  max: number;
  perception: number;
  senses?: string;
  speaks?: string;
  scores: [number, number, number, number, number, number];
  tough?: number;
  defenses?: string;
  trait?: string;
  bonus?: string;
  attacks: CalledAttack[];
  advantage?: string;
}

/** The slot level sets the statistics. Only the Druid's actual spell modifier and DC are used on attacks and riders. */
export function calledCreature(call: PcDruidCall): CalledCreature | undefined {
  const { kind, choice, rank, dc } = call;
  const max = calledHp(call);
  if (!max) return;
  const form = druidCalls[kind].choices[choice];
  const ac = rank + 11;
  const senses = "Darkvision 60 ft.";
  switch (kind) {
    case "beast": return {
      name: `Bestial Spirit · ${form}`, type: "Beast", size: "Small", speed: `30 ft. · ${["fly 60", "climb 30", "swim 30"][choice]} ft.`,
      ac, max, perception: 12, senses, scores: [18, 11, 16, 4, 14, 5],
      trait: !choice ? "Flyby · flying away never provokes Opportunity Attacks."
        : choice === 2 ? "Water Breathing · can breathe only underwater." : undefined,
      advantage: choice ? "Pack Tactics · an ally within 5 ft. of the target isn’t Incapacitated" : undefined,
      attacks: [{ name: "Rend", reach: "5 ft.", type: "Piercing", damage: `1d8+${4 + rank}` }],
    };
    case "fey": return {
      name: `Fey Spirit · ${form}`, type: "Fey", size: "Small", speed: "30 ft. · fly 30 ft.",
      ac: ac + 1, max, perception: 10, senses, speaks: "Sylvan", scores: [13, 16, 14, 14, 11, 16], defenses: "Immune to Charmed.",
      bonus: `Fey Step · teleport to a visible empty space within 30 ft. ${[
        "Gain Advantage on your spirit’s next attack this turn.",
        `One visible creature within 10 ft. saves WIS ${dc} or is Charmed by you and the spirit for up to 1 minute. Damage ends the effect.`,
        "Fill a 10 ft. cube within 5 ft. with magical Darkness through the end of the spirit’s next turn.",
      ][choice]}`,
      advantage: choice === 0 ? "First attack this turn after Fey Step" : undefined,
      attacks: [{ name: "Fey Blade", reach: "5 ft.", type: "Force", damage: `2d6+${3 + rank}` }],
    };
    case "insect": {
      const attacks: CalledAttack[] = [{
        name: "Poison Jab", reach: "10 ft.", type: "Piercing", damage: `1d6+${3 + rank}`,
        extra: { when: "On every hit", damage: "1d4", type: "Poison" },
      }];
      if (choice === 1) attacks.push({ name: "Web Bolt", reach: "range 60 ft.", type: "Bludgeoning",
        damage: `1d10+${3 + rank}`, effect: "On a hit the target has Speed 0 until the start of the insect’s next turn." });
      return {
        name: `Giant ${form}`, type: "Beast", size: "Large", speed: `40 ft. · climb 40 ft.${choice === 2 ? " · fly 40 ft." : ""}`,
        ac, max, perception: 12, senses, scores: [17, 13, 15, 4, 14, 3], attacks,
        trait: "Spider Climb · climb even ceilings without a check.",
        bonus: choice === 0 ? `Venomous Spew · one visible creature within 10 ft. saves CON ${dc} or is Poisoned until the insect’s next turn starts.` : undefined,
      };
    }
    case "elemental": {
      const resistance = ["Lightning and Thunder", "Piercing and Slashing", "", "Acid"][choice];
      return {
        name: `Elemental Spirit · ${form}`, type: "Elemental", size: "Medium",
        speed: `40 ft.${[" · fly 40 ft. (hover)", " · burrow 40 ft.", "", " · swim 40 ft."][choice]}`,
        ac, max, perception: 10, senses, speaks: "Primordial", scores: [18, 15, 17, 4, 10, 16],
        defenses: `${resistance && `Resists ${resistance}. `}Immune to ${choice === 2 ? "Fire, " : ""}Poison, Exhaustion, Paralyzed, Petrified and Poisoned.`,
        trait: choice === 1 ? undefined : "Amorphous Form · spaces as narrow as 1 inch cost no extra movement.",
        attacks: [{ name: "Slam", reach: "5 ft.", type: ["Lightning", "Bludgeoning", "Fire", "Cold"][choice], damage: `1d10+${4 + rank}` }],
      };
    }
    case "plant": return {
      name: `Plant Spirit · ${form}`, type: "Plant", size: "Large", speed: `40 ft.${choice === 2 ? " · climb 40 ft." : ""}`,
      ac: ac + (choice === 1 ? 2 : 0), max, perception: 11, scores: [17, 13, 14, 10, 13, 10],
      defenses: `Vulnerable to ${choice === 1 ? "Fire" : "Slashing"}.`,
      trait: choice === 1 ? "Siege Monster · double damage to objects and structures." : undefined,
      bonus: choice === 2 ? "Twist Away · Dash or Disengage." : undefined,
      attacks: [choice ? { name: "Slam", reach: "5 ft.", type: "Bludgeoning", damage: `1d10+${3 + rank}` }
        : { name: "Spore Spray", reach: "5 ft. or range 30 ft.", type: "Poison", damage: `1d4+${rank}`,
          effect: "Poisoned through the end of its next turn. If already Poisoned, deal extra damage instead.",
          extra: { when: "Already Poisoned", damage: "3d4", type: "Poison" } }],
    };
    case "dinosaur": {
      const attacks: CalledAttack[] = [{ name: "Slam", reach: "10 ft.", type: "Bludgeoning", damage: `1d10+${5 + rank}` }];
      if (choice === 1) attacks.push({ name: "Gore", reach: "5 ft.", type: "Piercing", damage: `1d10+${5 + rank}`,
        effect: "After 20+ ft. straight toward a Huge or smaller creature, deal extra damage and knock it Prone.",
        extra: { when: "Charge", damage: "1d10", type: "Piercing" } });
      if (choice === 2) attacks.push({ name: "Bite", reach: "10 ft.", type: "Piercing", damage: `2d10+${5 + rank}`,
        effect: `A Large or smaller creature is Grappled (escape DC ${dc}) and Restrained until it escapes.` });
      return {
        name: `Dinosaur Spirit · ${form}`, type: "Beast", size: "Huge", speed: "40 ft.",
        ac: ac + (choice === 0 ? 2 : 0), max, perception: 11, scores: [21, 11, 15, 4, 12, 9], tough: Math.floor(rank / 2),
        trait: choice === 0 ? "Siege Monster · double damage to objects and structures." : undefined,
        attacks,
      };
    }
  }
}

import type { PcSpellId, PcSpellSourceId } from "./types.js";
import type { PcSpellFacts } from "./wizard.js";

/** Imported identities for Azeroth-specific interactions. */
export const WARCRAFT_RULES = ["druid", "azerothDruid", "azerothClass", "clearcasting", "frost", "streak"] as const;
export type WarcraftRule = typeof WARCRAFT_RULES[number];
export type WarcraftFaction = "kirin" | "cenarion" | "earthen";
export type WarcraftCourse = { faction: WarcraftFaction; subject: "language" | "tool" | "skill"; name: string };
export type WarcraftTraining = WarcraftCourse & { days: number };
export type RestorationSpell = "lesser" | "greater";
export type KirinService = "research" | "scriptorium" | "apprentices";
/** A consumed scroll or item has no spell row on this sheet. Keep only facts for the immediate follow-up. */
export interface MageSpell {
  name: string;
  source?: string;
  magic?: Pick<PcSpellFacts, "attack" | "damage">;
}

export type MageCast = { at: number; rank: number; replaced?: string } & (
  | { sourceId: PcSpellSourceId; spellId: PcSpellId; printing?: number; external?: never }
  | { external: MageSpell; sourceId?: never; spellId?: never; printing?: never }
);

export type MageElement = "force" | "fire" | "cold";
export type MageDefenses = { immune?: true; resistant?: true; vulnerable?: true };
export type MageAction =
  | (MageDefenses & { kind: "damage"; element: MageElement; at?: number; amount: number; ones?: number;
      target?: string; restrained?: true; burning?: number })
  | (MageDefenses & { kind: "tick"; target: string })
  | { kind: "extinguish"; target: string };
export type MageBurn = { target: string; dice: number };
export interface MageDamage {
  element: MageElement;
  target?: string;
  spell?: string;
  amount: number;
  ones?: number;
  frostbite?: number[];
  burning?: number[];
  defenses: MageDefenses;
  ignored?: true;
  total: number;
}
export interface MagePowers {
  burning?: MageBurn[];
  damage?: MageDamage;
}

export interface WarcraftRenown {
  /** Explicit campaign setting for characters using the ordinary revised classes. */
  optedIn?: true;
  /** Earned or lost Renown. The class and Bastion bonuses are calculated independently. */
  kirin?: number;
  cenarion?: number;
  earthen?: number;
  dalaran?: true;
  /** Lifetime requests never reset on rest, loss of a tier or taking a class again. */
  favors?: number;
  recentFavors?: string[];
  courses?: WarcraftTraining[];
  mount?: true;
  charm?: number;
  earthenCharm?: number;
  lastRestoration?: RestorationSpell;
}
type Payment = { payment: "paid" | "purse" };
export type WarcraftAction =
  | { kind: "mage"; action: MageAction }
  | { kind: "enable" | "disable" | "establish" | "move" }
  | { kind: "score"; faction: WarcraftFaction; score: number }
  | { kind: "enroll"; course: WarcraftCourse }
  | { kind: "train"; index: number; days: number; fullDays: true }
  | { kind: "service"; service: KirinService }
  | (Payment & { kind: "item"; item: string; price: number })
  | (Payment & { kind: "spell"; rank: number; name: string; price: number })
  | (Payment & { kind: "mount" })
  | { kind: "summonElemental" | "endEarthenCharm" }
  | { kind: "restoration"; spell: RestorationSpell; conditionId?: string; exhaustion?: true };

/** Imported identities for Azeroth-specific interactions. */
export const WARCRAFT_RULES = ["druid", "azerothDruid", "azerothClass", "clearcasting", "frost", "streak"] as const;
export type WarcraftRule = typeof WARCRAFT_RULES[number];
export type WarcraftFaction = "kirin" | "cenarion" | "earthen";
export type WarcraftCourse = { faction: WarcraftFaction; subject: "language" | "tool" | "skill"; name: string };
export type WarcraftTraining = WarcraftCourse & { days: number };
export type RestorationSpell = "lesser" | "greater";
export type KirinService = "research" | "scriptorium" | "apprentices";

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
}
type Payment = { payment: "paid" | "purse" };
export type WarcraftAction =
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

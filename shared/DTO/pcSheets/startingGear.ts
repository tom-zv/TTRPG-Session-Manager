/** A decision names the saved owner and its catalog revision. Prices and linked item ids are resolved under the character lock. */
export interface PcStartingPackage {
  optionId: number;
  revision: number;
  choice: "equipment" | "gold" | "manual";
  answers: { key: string; value: string }[];
}

export interface PcStartingChoices {
  firstClass?: PcStartingPackage;
  background?: PcStartingPackage;
  /** The player's d100 result, with 00 represented as 100. */
  trinket?: { roll: number } | { manual: true };
}

/** Once per character. Changing, clearing, undoing or refreshing an origin never resets a receipt. */
export interface PcStartingReceipts {
  firstClass?: PcStartingPackage["choice"];
  background?: PcStartingPackage["choice"];
  trinket?: number | "manual";
}

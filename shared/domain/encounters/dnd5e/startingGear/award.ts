import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcStartingChoices, PcStartingReceipts } from "shared/DTO/pcSheets/startingGear.js";
import type { PcCoin, PcConflictReason, PcInventoryRow, PcSheet } from "shared/DTO/pcSheets/types.js";
import { INVENTORY_LIMITS } from "../inventory.js";
import type { PcCommandOptions } from "../pcResources.js";
import { PC_LIMITS } from "../pcSheet.js";
import { addCoins, canTakeTrinket, emptyBundle, startingBundle, startingOwner, startingParts } from "./packages.js";
import { trinketName } from "./trinkets.js";

export interface StartingCatalog {
  options: ReadonlyMap<number, PcCatalogOptionDetail>;
  items: { id: number; name: string; source: string }[];
}

const failed = (message: string, reason: PcConflictReason = "eligibility") =>
  ({ ok: false, issue: { kind: "conflict", reason, message } } as const);

export function startingAward(sheet: PcSheet, choices: PcStartingChoices, options: StartingCatalog["options"]) {
  const receipts: PcStartingReceipts = { ...sheet.play.startingGear };
  const bundle = emptyBundle();
  if (!choices.firstClass && !choices.background && !choices.trinket) return failed("Choose a starting package or trinket.");
  for (const part of startingParts) {
    const pick = choices[part];
    if (!pick) continue;
    if (receipts[part]) return failed("This starting package was already handled.");
    const owner = startingOwner(sheet, part, options.get(pick.optionId));
    if (!owner || owner.option.id !== pick.optionId || (owner.option.revision ?? 0) !== pick.revision) {
      return failed("The saved origin or its equipment has changed. Review the available packages.");
    }
    const award = startingBundle(owner, pick.choice, pick.answers);
    if (award.blocked) return failed(award.blocked);
    if (award.questions.length !== pick.answers.length || award.questions.some(question => !question.selected)) {
      return failed("Complete the equipment choices for this package.");
    }
    if (pick.choice !== "manual" && !award.items.length && !Object.keys(award.coins).length) {
      return failed("Record this package manually in Gear.");
    }
    receipts[part] = pick.choice;
    bundle.items.push(...award.items);
    addCoins(bundle.coins, award.coins);
  }
  if (choices.trinket) {
    if (!canTakeTrinket(sheet)) return failed("You can record a starting trinket only once.");
    if ("manual" in choices.trinket) receipts.trinket = "manual";
    else {
      const name = trinketName(choices.trinket.roll);
      if (!name) return failed("Enter a d100 result for the trinket.");
      receipts.trinket = choices.trinket.roll;
      bundle.items.push({ name, quantity: 1 });
    }
  }
  return { ok: true, bundle, receipts } as const;
}

export function planStartingGear(sheet: PcSheet, choices: PcStartingChoices, { startingGear, newRowId }: PcCommandOptions) {
  if (!startingGear) return failed("Starting equipment needs the current campaign catalog.");
  const award = startingAward(sheet, choices, startingGear.options);
  if (!award.ok) return award;
  const { bundle, receipts } = award;
  const coins = { ...sheet.play.coins };
  addCoins(coins, bundle.coins);
  for (const key of Object.keys(coins) as PcCoin[]) {
    if (!Number.isSafeInteger(coins[key]) || coins[key] > PC_LIMITS.amount) return failed("Your purse cannot hold the extra coins.", "stock");
  }
  const play = { ...sheet.play, coins, startingGear: receipts };
  if (!bundle.items.length) return { change: { play } };
  const items: PcInventoryRow[] = [...sheet.inventory.items];
  if (items.length + bundle.items.length > INVENTORY_LIMITS.items) return failed("Make room in Gear for this package.", "stock");
  for (const { name, quantity, link } of bundle.items) {
    const rowId = newRowId?.();
    if (!rowId || items.some(item => item.rowId === rowId)) return failed("Cannot add that item to Gear.", "stock");
    if (name.length > INVENTORY_LIMITS.name) return failed("This equipment label is too long. Enter it manually in Gear.");
    const item = link && startingGear.items.find(row =>
      row.source.toLowerCase() === link.source.toLowerCase() && row.name.toLowerCase() === link.name.toLowerCase());
    items.push({ rowId, name, quantity, ...(item && { itemId: item.id }) });
  }
  return { change: { items, play } };
}

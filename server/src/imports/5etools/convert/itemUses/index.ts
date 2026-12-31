import type { ItemUse } from "shared/domain/dnd5e/itemUse.js";
import { gear } from "./gear.js";
import { poisons } from "./poisons.js";
import { potions } from "./potions.js";
import { summoners } from "./summons.js";
import { weapons } from "./weapons.js";
import { wondrous } from "./wondrous.js";
import type { ItemUses } from "./shared.js";

/**
 * What the books let whoever carries an item do with it, reviewed per record, in the format every use has. An item that
 * casts a spell has that spell instead. Notes and reminders are our own short words for what the steps cannot say.
 */
const USES: ItemUses = { ...gear, ...poisons, ...potions, ...summoners, ...weapons, ...wondrous };

/** The uses of one record. An item made from a family has none of its own. */
export const itemUsesOf = (key: string): ItemUse[] | undefined => Object.hasOwn(USES, key) ? structuredClone(USES[key]) : undefined;

/** Every reviewed record, for the test that each still exists. */
export const ITEM_USE_KEYS: readonly string[] = Object.keys(USES);

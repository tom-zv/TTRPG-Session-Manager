import type { ArtificerState } from "shared/DTO/pcSheets/artificer.js";
import type { PcBuild, PcConflictReason, PcInventoryRow, PcPlayState, PcPoolId, PcPoolView, PcSheet } from "shared/DTO/pcSheets/types.js";
import { INVENTORY_LIMITS } from "../inventory.js";
import type { PcCommandOptions, PcCommandResult } from "../pcResources.js";
import { artificerCasting, artificerPool, artificerState, type Artificer } from "./rules.js";
import { workshopGear } from "./benefits.js";
import { trimGear } from "./resources.js";
import { setSpentCount } from "../pcPoolCounts.js";

export type ActionPlan = Omit<Extract<PcCommandResult, { ok: true }>, "ok" | "revisions"> | Extract<PcCommandResult, { ok: false }>;

export class ArtificerConflict extends Error {
  constructor(message: string, readonly reason: PcConflictReason) {
    super(message);
  }
}

export function requireAction(condition: unknown, message: string, reason: PcConflictReason = "eligibility"): asserts condition {
  if (!condition) throw new ArtificerConflict(message, reason);
}

/** Work only on copies. Multiple payments, e.g. a pair of cannons, succeed or fail as one command. */
export class Workshop {
  readonly state: ArtificerState;
  readonly play: PcPlayState;
  readonly casting: ReturnType<typeof artificerCasting>;
  readonly persistent: boolean;
  items: PcInventoryRow[];
  build?: PcBuild;
  currentHp?: number;
  constructor(readonly sheet: PcSheet, readonly owner: Artificer, readonly options: PcCommandOptions, private readonly liveReaction = false) {
    this.state = { ...artificerState(sheet, owner) };
    this.play = { ...sheet.play, spent: { ...sheet.play.spent }, artificer: this.state };
    this.items = sheet.inventory.items;
    this.casting = artificerCasting(sheet, owner);
    this.persistent = sheet.context.authority.kind === "persistent";
    trimGear(this.state, this.items);
  }

  finish(): ActionPlan {
    trimGear(this.state, this.items);
    return { change: {
      play: this.items !== this.sheet.inventory.items ? workshopGear(this.play, this.items) : this.play,
      ...(this.build && { build: this.build }),
      ...(this.liveReaction && { artificerVitals: { reaction: true as const, currentHp: this.currentHp } }),
      ...(this.items !== this.sheet.inventory.items && { items: this.items }),
      ...(this.persistent && this.currentHp !== undefined && { currentHp: this.currentHp }),
    } };
  }

  row(id: string) {
    const row = this.items.find(item => item.rowId === id);
    requireAction(row, "Choose a carried item.", "stock");
    return row;
  }

  add(item: Omit<PcInventoryRow, "rowId" | "quantity">) {
    const rowId = this.options.newRowId?.();
    requireAction(rowId && !this.items.some(row => row.rowId === rowId), "A new carried copy needs a unique identity.", "stock");
    requireAction(this.items.length < INVENTORY_LIMITS.items && item.name.length <= INVENTORY_LIMITS.name, "Make room in Gear first.", "stock");
    this.items = [...this.items, { ...item, rowId, quantity: 1 }];
    return rowId;
  }

  remove(rowId: string) {
    this.items = this.items.filter(row => row.rowId !== rowId);
  }

  pool(key: string) {
    const pool = artificerPool(this.sheet, this.owner, key);
    requireAction(pool, "This feature's counter is unavailable. Check its Build entry.", "resource");
    return pool;
  }

  count(pool: PcPoolView) {
    return this.play.spent[pool.id] ?? 0;
  }

  setSpent(pool: PcPoolView, used: number) {
    requireAction(used >= 0 && used <= pool.capacity, `No uses of ${pool.label} remain for that action.`, "resource");
    setSpentCount(this.play.spent, pool.id, used);
  }

  use(key: string) {
    const pool = this.pool(key);
    this.setSpent(pool, this.count(pool) + 1);
  }

  slot(id: PcPoolId | undefined, restore = false) {
    const pool = this.sheet.calculated.pools.find(pool => pool.id === id);
    requireAction(pool?.slotLevel && (pool.kind === "slot" || pool.kind === "pact") && !pool.slotFor, "Choose an unrestricted spell slot.", "resource");
    if (restore) requireAction(this.count(pool) > 0 && pool.slotLevel <= 3, "Choose an expended slot of level 1–3.", "resource");
    this.setSpent(pool, this.count(pool) + (restore ? -1 : 1));
    return pool.slotLevel;
  }

  /** Only a sheet out of a fight, or the inventor's own live reaction, writes this. The board holds every other HP. */
  heal(amount: number, replace = false) {
    const hp = replace ? amount : this.sheet.vitals.currentHp + Math.max(0, amount);
    this.currentHp = Math.min(this.sheet.vitals.fullHp, hp);
  }

  requireLongRest(used?: boolean) {
    requireAction(this.state.rest === "long" && !used, "This choice needs a completed Long Rest.");
  }
}

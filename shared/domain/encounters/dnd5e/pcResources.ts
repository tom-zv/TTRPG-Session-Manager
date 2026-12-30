import { spellTiming } from "./pcPlayEntries.js";
import { beastCast, type BeastBoard } from "./pcBeastTurn.js";
import { companionTurn } from "./pcOwnerTurn.js";
import { markCopy } from "./pcRangerMark.js";
import { tirelessHp } from "./pcRanger.js";
import { payHaunt, planWinterCast } from "./pcWinterWalker.js";
import { planStartingGear, type StartingCatalog } from "./startingGear/award.js";
import type { CauldronPotion } from "shared/DTO/pcSheets/bubblingCauldron.js";
import { canConsumeVial, planCauldron, withCauldron } from "./bubblingCauldron.js";
import type { ArtificerOptions } from "shared/DTO/pcSheets/artificer.js";
import { withCastingTools } from "./artificer/casting.js";
import { withHomunculus } from "./artificer/companions.js";
import { settleArtificerField } from "./artificer/benefits.js";
import { planArtificer } from "./artificer/actions.js";
import { needsAtlas } from "./artificer/spellcraft.js";
import { restArtificer } from "./artificer/resources.js";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type {
  PcBuild, PcCastingPayment, PcCoin, PcCommandIssue, PcConflictReason, PcFeatureChoice, PcInventoryRow, PcInventoryRowId,
  PcItemCopyState, PcItemRules, PcPlayState, PcPoolId, PcPoolView, PcRest, PcRestKind,
  PcRevisions, PcSheet, PcSheetCommand, PcSheetCommandKind, PcSpellId, PcSpellSource, PcSpellSourceId, PcSpellView,
} from "shared/DTO/pcSheets/types.js";
import type { WizardBeast } from "shared/DTO/pcSheets/wizard.js";
import type { MageSpell } from "shared/DTO/pcSheets/warcraft.js";
import type { StoneChange } from "./pcWizard/stone.js";
import { wizardBook, type WizardBookPick } from "./pcWizard/book.js";
import { arcaneRecoveryBudget } from "./pcWizard/items.js";
import { splitWizardBoard, requiresWizardBoard, wizardBoardCommand, type WizardBoardUpdate } from "./pcWizard/live.js";
import { wizardClass } from "./pcWizard/features.js";
import { activeWizardForm, afterWizardShape } from "./pcWizard/shape.js";
import { expireVolumeTriggers, reconcileWizardInventory, wizardVolume } from "./pcWizard/volumePowers.js";
import { absorbWizardDamage } from "./pcWizard/pools.js";
import { wizardPreparationIssue } from "./pcWizard/writing.js";
import { checkClearcasting, rememberMageCast } from "./pcWarcraft/mage.js";
import { sanctuaryRest, warcraftAction } from "./pcWarcraft/actions.js";
import { wizardRest } from "./pcWizard/rest.js";
import { unavailable } from "./pcWizard/state.js";
import { wizardAction } from "./pcWizard/actions.js";
import { pcResolveSpellRecall } from "./pcSpellRecall.js";
import { commandCastingTime, settleConcentration } from "./pcConcentration.js";
import { itemCastSpell, replacesConcentration, type PcCastRules } from "./pcCastingTime.js";
import { inactiveEtherealnessPools } from "./pcItemEffects.js";
import { closeWizardChoices, dedicatedWizardCastIssue, wizardCast, wizardSlotPayment } from "./pcWizard/cast.js";
import { interruptWizardEffects, wizardBloodied } from "./pcWizard/bonuses.js";
import { applyDamage } from "./entity.js";
import { releaseBloodMaximum, settleVampiricBlood } from "./pcPaladin/vampiric.js";
import { planPaladin } from "./pcPaladin/commands.js";
import { paladinAuraCommand } from "./pcPaladin/spellAuras.js";
import { pcPlantGrowth } from "./pcPlantGrowth.js";
import { enterPaladinRound } from "./pcPaladin/clock.js";
import { boardWarcraftReaction } from "./pcPaladin/warcraft.js";
import { divineShieldActive } from "./pcPaladin/aura.js";
import { checkPaladinCast, recordPaladinSlot, paladinDamageSave } from "./pcPaladin/turn.js";
import { recoverDevout } from "./pcPaladin/devout.js";
import { onPaladinConditions, paladinConditions, restPaladin } from "./pcPaladin/state.js";
import { paladinPreparation, type PaladinCatalog } from "./pcPaladin/choices.js";
import { INVENTORY_LIMITS } from "./inventory.js";
import { pcFighterExchange, pcRegainDie, pcTelekinesisDie } from "./pcFighterResources.js";
import { PC_SPELL_POOL } from "./pcSpellGrants.js";
import { refreshPcOrigin } from "./pcAcquire/refresh.js";
import { pcArmorCastingIssue } from "./pcArmorTraining.js";
import { pcAdjustedMaximum } from "./pcVitals.js";
import { restRecovery } from "./pcRecoveryOffers.js";
import { mysticFocus, recoverMysticSlot } from "./pcMonk/mysticFocus.js";
import { planMonk } from "./pcMonk/actions.js";
import type { MonkCasting } from "./pcMonk/mysticStyle.js";
import { enterMonkRound, reconcileMonk, restMonk, retireMonkEffects } from "./pcMonk/state.js";
import { afterMonkCast, mistPreventsItem, monkDamage, monkInMist } from "./pcMonk/concentration.js";
import { finishMonkBrew } from "./pcMonk/brewing.js";
import { pcMonk } from "./pcMonk/grants.js";
import { PC_CREATED_SLOT_LIMIT, pcCreatedSlots, pcSlotConversion, pcSlotPoolId } from "./pcSlotConversion.js";
import { calculatePcCommandSheet, calculatePcPlaySheet, hasPcConditionExpired, isPcInteger, pcConditionExpiry, pcFollowPreparation, pcPoolSpent, pcPoolUsed, pcRestingPools, PC_COIN_VALUES, PC_LIMITS } from "./pcSheet.js";
import { afterDruidCommand, restDruid } from "./pcDruid/recovery.js";
import { afterDruidCast } from "./pcDruid/calls.js";
import { planDruid } from "./pcDruid/commands.js";
import { druidSpellBlock, naturalRecoveryCast, stowedStarMapPool } from "./pcDruid/spells.js";
import { INNERVATE_SLOT, pcDruid } from "./pcDruid/rules.js";
import { isBeastSpellPool, withBeastSpellReady, withOneBeastSpell } from "./pcBeastSpell.js";
import { activeDeath, BEAST_SPELL_IN_COMBAT, liveCompanion, planPrimalBeast, restPrimalBeast, withCompanionTurn } from "./pcRangerBeast.js";
import { guardianPool } from "./pcDruid/guardian.js";
import type { PcDruidBeast } from "shared/DTO/pcSheets/druid.js";
import type { BondedBeast } from "shared/DTO/pcSheets/ranger.js";
import { setPoolSpent, setSpentCount } from "./pcPoolCounts.js";

type Domain = keyof PcRevisions;
type ExpectedDomains = readonly Domain[];

const EXPECTED_DOMAINS: Readonly<Record<PcSheetCommandKind, ExpectedDomains>> = {
  paladin: ["build", "play"],
  warcraft: ["build", "play"],
  wizard: ["build", "play"], wizardBook: ["build", "play"],
  castItem: ["build", "play", "inventory"], wizardVolume: ["build", "play", "inventory"],
  cauldron: ["build", "play", "inventory"],
  startingGear: ["build", "play", "inventory"],
  artificer: ["build", "play", "inventory"],
  monk: ["build", "play", "inventory"],
  setHp: ["build", "play"], damage: ["build", "play"], setPrepared: ["build", "play"], spendPool: ["build", "play"],
  restorePool: ["build", "play"], correctPool: ["build", "play"], cast: ["build", "play"], rest: ["build", "play"],
  answerRecovery: ["build", "play"], convertSlot: ["build", "play"], exchangePool: ["build", "play"],
  tireless: ["build", "play", "inventory"], primalBeast: ["build", "play"], druid: ["build", "play"],
  setTempHp: ["play"], setConditions: ["play"], setExhaustion: ["play"], setInspiration: ["play"],
  setXp: ["play"], grantLevel: ["play"], addCoin: ["play"], spendCoin: ["play"],
  consumeItem: ["inventory"], spendCharge: ["inventory"], setCharges: ["inventory"], endAttunement: ["inventory"],
  attune: ["build", "inventory"],
  refreshOrigin: ["build"],
  settleMaxHp: ["build", "play"],
};

/** Refused while an encounter holds the character's vitals (D3: settling waits for the release). */
export const PERSISTENT_VITALS_COMMANDS: ReadonlySet<PcSheetCommandKind> = new Set([
  "setHp", "damage", "setTempHp", "setConditions", "setExhaustion", "rest", "settleMaxHp", "tireless",
]);

export function expectedPcCommandDomains(kind: PcSheetCommandKind): ExpectedDomains {
  return EXPECTED_DOMAINS[kind];
}

export interface PcCommandOptions {
  paladinCatalog?: PaladinCatalog;
  /** Only the board executor supplies a named reaction's turn, from its locked schedule. */
  paladinBoardTurn?: "own" | "other";
  /** Resolve a spell's timing on the locked sheet. */
  paladinCastingTime?: (spell: SpellViews[number]) => string | undefined;
  paladinConcentration?: boolean;
  paladinPrintingAvailable?: boolean;
  /** The cast spell's Fey Wanderer award, matched on the locked sheet and never taken from the request. */
  rangerGrant?: SpellViews[number]["rangerGrant"];
  cauldronSpell?: true;
  potion?: CauldronPotion;
  startingGear?: StartingCatalog;
  artificer?: ArtificerOptions;
  newRowId?: () => PcInventoryRowId;
  /** Only the encounter executor can commit the associated live vitals change. */
  artificerLive?: true;
  druidLive?: true;
  /** Only the encounter executor can put a mark and its temporary HP on the board with the payment. */
  markLive?: true;
  beastLive?: BeastBoard;
  druidBeasts?: ReadonlyMap<number, PcDruidBeast>;
  /** The Beasts named by a 2014 companion's bond, read in the player's scope on the locked sheet. */
  companionBeasts?: ReadonlyMap<number, BondedBeast["beast"]>;
  monkCasting?: MonkCasting;
  /** From the selected item spell in the player-visible catalog, never from the request. */
  mageItemSpell?: MageSpell & { level: number };
  /** Only the combat transaction can pay and mark a named reaction together. */
  reaction?: true;
  /** Allocated by the board executor under the active encounter lock. */
  wizardLive?: { effectId: number };
  wizardPick?: WizardBookPick;
  wizardBeast?: { id: number; beast: WizardBeast };
  /** Rules for the locked rows, keyed by carried ID, regardless of link visibility. */
  itemRules?: ReadonlyMap<PcInventoryRowId, PcItemRules>;
  /** Candidate allocated by the caller. Required only when creating an individual copy. */
  splitRowId?: PcInventoryRowId;
  /**
   * The option a `refreshOrigin` names, as the server reads it, and the feature's answers that still
   * fit it. Without it the command is refused, so a client never predicts one.
   */
  refresh?: { option: PcCatalogOptionDetail; choices?: PcFeatureChoice[]; heldFeats?: ReadonlyMap<number, PcCatalogOptionDetail> };
  /** Rolls one die for an item's recharge. Without it (a client preview) a rolled recharge is left out. */
  rollDie?: (sides: number) => number;
  /** Server time in epoch milliseconds for expiration of timed effects. */
  asOf?: number;
}

interface PcCommandChange {
  wizardBoard?: WizardBoardUpdate;
  damageTaken?: number;
  /** Planner only. The character accepted a new grant over existing temporary HP, even if the values match. */
  replacedTempHp?: true;
  artificerVitals?: { tempHp: number } | { reaction: true; currentHp?: number };
  /** Hunter's Rime on a bound character: the board writes it in the operation that pays. */
  winterTempHp?: number;
  /** Planner only. The payment of Frozen Haunt, taken after the cast's own. */
  winterHaunt?: PcPoolId;
  druidVitals?: { currentHp?: number; tempHp?: number; reaction?: true };
  /** A spell was cast by a class action without a slot or a standalone spell receipt. Never persisted. */
  castsSpell?: true;
  /** Dedicated class casts without a local spell row supply the single slot they paid.
   * Transient only. Spending a slot to fuel a feature is not a cast. */
  castSlot?: PcPoolId;
  /** Resolve the stone through the same acquired benefits as a saved Build. */
  stone?: StoneChange;
  build?: PcBuild;
  play?: PcPlayState;
  currentHp?: number;
  /** A new maximum HP (settling the owed catalog bonus). The caller writes it to the stat block. */
  maxHp?: number;
  items?: PcInventoryRow[];
}

export interface PcCastOutcome {
  /** A slot cast can still trigger cast effects if Spell Recall leaves its slot unspent. */
  slotExpended?: boolean;
  sourceId: PcSpellSourceId;
  spellId: PcSpellId;
  payment: PcCastingPayment;
  castLevel: number;
  attack?: number;
  dc?: number;
}

/** What a conversion moved: the points gained or paid, and the slot's level. */
export interface PcConversionOutcome {
  points: number;
  slotLevel: number;
}

export interface PcRestOutcome {
  completed: PcRestKind | null;
  healed: number;
  expires: PcPlayState["conditions"];
}

export type PcCommandResult =
  | { ok: false; issue: PcCommandIssue }
  | {
    ok: true;
    change: PcCommandChange;
    revisions: PcRevisions;
    rest?: PcRestOutcome;
    cast?: PcCastOutcome;
    conversion?: PcConversionOutcome;
    /** Only on a cast that replaces concentration, by its verified printing, payment and choices. */
    takesConcentration?: true;
  };

type Success = Extract<PcCommandResult, { ok: true }>;
type Failure = Extract<PcCommandResult, { ok: false }>;
type Plan = Omit<Success, "ok" | "revisions"> | Failure;

function invalid(field: string, message: string): Failure {
  return { ok: false, issue: { kind: "invalid", issues: [{ field, message }] } };
}

function conflict(reason: PcConflictReason, message: string, domain?: Domain): Failure {
  return { ok: false, issue: { kind: "conflict", reason, message, domain } };
}

function planPool(sheet: PcSheet, command: Extract<PcSheetCommand, { poolId: PcPoolId; amount: number }>): Plan {
  const { poolId, amount, kind } = command;
  if (!isPcInteger(amount, kind === "correctPool" ? 0 : 1)) return invalid("amount", "Expected a bounded whole number.");
  const pool = sheet.calculated.pools.find(entry => entry.id === poolId);
  if (!pool) return conflict("resource", "The pool is unavailable.", "play");
  // Nothing is counted while the uses have no limit: a payment succeeds and the stored count stays.
  if (pool.unlimited) return { change: {} };
  const beastSpell = isBeastSpellPool(sheet, poolId);
  if (beastSpell) {
    if (sheet.context.authority.kind !== "persistent") return conflict("liveAuthority", BEAST_SPELL_IN_COMBAT, "play");
    if (kind === "spendPool" && sheet.play.beastSpellSpent) return conflict("resource", "Your beast’s spell is used until you finish a Long Rest.", "play");
  }
  let count: number;
  switch (kind) {
    case "spendPool":
      if (amount > pool.current) return conflict("resource", "The pool has too few uses remaining.", "play");
      count = pool.spent + amount;
      break;
    case "restorePool":
      if (amount > pool.spent) return conflict("resource", "The pool has too few expended uses.", "play");
      count = pool.spent - amount;
      break;
    case "correctPool":
      if (amount > pool.capacity) return invalid("amount", "Current uses must fit the pool capacity.");
      count = pool.capacity - amount;
      break;
  }
  if (count === pool.spent) return { change: {} };
  const spent = { ...sheet.play.spent };
  setPoolSpent(spent, pool, count);
  const play = { ...sheet.play, spent };
  if (!beastSpell) return { change: { play } };
  return { change: { play: count ? withOneBeastSpell(play, sheet.ranger?.beastSpellPools) : withBeastSpellReady(play, sheet.ranger?.beastSpellPools) } };
}

function tradeUse(sheet: PcSheet, payerId: PcPoolId, poolId: PcPoolId, amount: number, repeat = false): Plan {
  const pool = sheet.calculated.pools.find(row => row.id === poolId);
  if (!pool?.spent) return conflict("resource", "There is no spent use to replace.", "play");
  const expected = sheet.revisions;
  const paid = planPool(sheet, { kind: "spendPool", poolId: payerId, amount, expected });
  if ("ok" in paid || repeat) return paid;
  return planPool({ ...sheet, play: paid.change.play ?? sheet.play }, { kind: "restorePool", poolId, amount: 1, expected });
}

/** A spell slot into points, or points into a slot. A refusal of either part leaves both pools. */
function planConversion(sheet: PcSheet, { poolId, slotPoolId, gain, expected }: Extract<PcSheetCommand, { kind: "convertSlot" }>): Plan {
  const { pools } = sheet.calculated;
  const conversion = pcSlotConversion(sheet.build, poolId);
  const points = pools.find(entry => entry.id === poolId);
  if (!conversion || !points) return conflict("eligibility", "No feature converts this counter to or from spell slots.", "build");
  const mystic = mysticFocus(sheet.build, poolId);
  if (mystic && (gain === "slot" || !mystic.costs.size)) {
    return conflict("eligibility", "Recover a spell slot at a short rest or when using Uncanny Metabolism.", "play");
  }
  const slot = pools.find(entry => entry.id === slotPoolId && (entry.kind === "slot" || entry.kind === "pact"));
  const move = (from: PcSheet, kind: "spendPool" | "restorePool", id: PcPoolId, amount: number) => planPool(from, { kind, poolId: id, amount, expected });

  if (gain === "points") {
    if (!slot?.slotLevel) return conflict("resource", "The spell slot is unavailable.", "play");
    // The slot's level in points, never above the maximum. A slot is not spent for nothing.
    const gained = Math.min(slot.slotLevel, points.spent);
    if (gained < 1) return conflict("resource", `${points.label} is already full.`, "play");
    const paid = move(sheet, "spendPool", slotPoolId, 1);
    if ("ok" in paid) return paid;
    const result = move({ ...sheet, play: paid.change.play ?? sheet.play }, "restorePool", poolId, gained);
    return "ok" in result ? result : { ...result, conversion: { points: gained, slotLevel: slot.slotLevel } };
  }

  // A created slot can be the first of its level, so its pool need not exist. A Pact Magic slot can only be recovered.
  const level = conversion.slot === "recover" ? slot?.slotLevel : [...conversion.costs.keys()].find(entry => pcSlotPoolId(entry) === slotPoolId);
  const cost = level === undefined ? undefined : conversion.costs.get(level);
  if (level === undefined || cost === undefined) return conflict("eligibility", "These points cannot give a slot of this level now.", "build");
  const paid = move(sheet, "spendPool", poolId, cost);
  if ("ok" in paid) return paid;
  const play = paid.change.play ?? sheet.play;
  const conversionOutcome = { points: cost, slotLevel: level };
  // After a lost level more slots can be spent than the level has now. That excess must not use up the slot paid for.
  const used = Math.min(pcPoolSpent(play.spent, slotPoolId), slot?.capacity ?? 0);
  const spent = { ...play.spent };
  if (conversion.slot === "recover") {
    if (used < 1) return conflict("resource", "The pool has too few expended uses.", "play");
    setSpentCount(spent, slotPoolId, used - 1);
    return { change: { play: { ...play, spent } }, conversion: conversionOutcome };
  }
  setSpentCount(spent, slotPoolId, used);
  const created = pcCreatedSlots(sheet.build, play).get(level) ?? 0;
  if (created >= PC_CREATED_SLOT_LIMIT) return conflict("resource", "No more slots of this level can be created before a Long Rest.", "play");
  return { change: { play: { ...play, spent, createdSlots: { ...play.createdSlots, [pcSlotPoolId(level)]: created + 1 } } }, conversion: conversionOutcome };
}

type SpellCommand = Extract<PcSheetCommand, { kind: "cast" | "setPrepared" }>;

/** Ritual permission is independent of temporary casting restrictions such as armor. */
export function pcRitualAvailable(spell: PcSpellView, source?: PcSpellSource): boolean {
  return spell.eligible && (!spell.binding || !!spell.rights)
    && (spell.rights?.ritual ?? !!(spell.ritual && (spell.prepared || (spell.inSpellbook && source?.ritualFromSpellbook))));
}

/** The one spell that spends Hit Dice with its slot. */
const spendsHitDice = ({ name, source }: PcSpellView) => name.trim().toLowerCase() === "arcane vigor" && source === "XPHB";

/** One die more for each slot level above 2, which is the slot's own level. */
function planHitDice(sheet: PcSheet, play: PcPlayState, { hitDice = [], expected }: Extract<SpellCommand, { kind: "cast" }>, most: number): PcPlayState | Failure {
  const pools = new Set(hitDice.map(row => row.poolId));
  const total = hitDice.reduce((sum, row) => sum + row.count, 0);
  if (pools.size !== hitDice.length || total < 1 || total > most) return invalid("hitDice", `Choose 1 to ${most} Hit Dice for this slot.`);
  let next = play;
  for (const { poolId, count } of hitDice) {
    const pool = sheet.calculated.pools.find(entry => entry.id === poolId);
    if (pool?.kind !== "hitDie") return invalid("hitDice", "Choose Hit Dice of the character's own classes.");
    if (count > pool.current) return conflict("resource", `Only ${pool.current} of the ${pool.label} Hit Dice are unspent.`, "play");
    const result = planPool({ ...sheet, play: next }, { kind: "spendPool", poolId, amount: count, expected });
    if ("ok" in result) return result;
    next = result.change.play ?? next;
  }
  return next;
}

function planSpell(sheet: PcSheet, command: SpellCommand): Plan {
  const source = sheet.build.spellSources.find(entry => entry.id === command.sourceId);
  const spell = sheet.calculated.spells.find(entry => entry.id === command.spellId && entry.sourceId === command.sourceId);
  if (!source || !spell) return conflict("eligibility", "The spell is unavailable.", "build");

  if (command.kind === "setPrepared") {
    if (typeof command.prepared !== "boolean") return invalid("prepared", "Expected a boolean.");
    if (!spell.canPrepare) return conflict("eligibility", "This spell cannot be prepared or unprepared.", "build");
    if (spell.prepared === command.prepared) return { change: {} };
    if (!command.prepared && paladinPreparation(sheet, spell)) {
      return conflict("eligibility", "Use Paladin preparation to exchange one spell after a Long Rest.", "play");
    }
    const wizardIssue = wizardPreparationIssue(sheet, source, spell, command.prepared);
    if (wizardIssue) return wizardIssue;
    const preparation = sheet.calculated.spellPreparation.find(entry => entry.sourceId === source.id);
    if (command.prepared && preparation?.limit !== undefined && preparation.count >= preparation.limit) {
      return conflict("eligibility", "The source's preparation limit has been reached.", "play");
    }
    const ids = sheet.play.preparedSpellIds;
    const preparedSpellIds = command.prepared ? [...ids, spell.id] : ids.filter(id => id !== spell.id);
    return { change: { play: { ...sheet.play, preparedSpellIds } } };
  }

  const { payment } = command;
  if ("poolId" in payment && sheet.ranger?.reserved.includes(payment.poolId)
    && (payment.kind !== "freeUse" || spell.freeUsePoolId !== payment.poolId)) {
    return conflict("eligibility", "Favored Enemy only pays for its own spell.", "build");
  }
  if (command.plantGrowth !== undefined && !pcPlantGrowth(spell)) {
    return conflict("eligibility", "Choose a casting mode only for Plant Growth.", "build");
  }
  if (command.feyMinute && spell.rangerGrant !== "reinforcements") {
    return conflict("eligibility", "Only Fey Reinforcements can shorten this spell. Choose a payment again to cast normally.", "build");
  }
  if (command.hitDice && (!spendsHitDice(spell) || payment.kind !== "slot")) {
    return conflict("eligibility", "Only Arcane Vigor cast with a slot spends Hit Dice.", "build");
  }
  const blocked = druidSpellBlock(sheet, spell);
  if (blocked) return conflict("eligibility", blocked, "play");
  if (!spell.eligible) return conflict("eligibility", "The granting source cannot cast this spell level.", "build");
  const cast = {
    sourceId: source.id, spellId: spell.id, payment, castLevel: spell.level, attack: spell.attack, dc: spell.dc,
  };
  // The grant's own cast. A ritual and a slot keep theirs.
  if (payment.kind === "freeUse" || payment.kind === "atWill") cast.castLevel = Math.max(spell.level, spell.castLevel ?? 0);
  const { binding, rights } = spell;
  const pact = binding?.kind === "pactSlot";
  if (binding && !rights) return conflict("eligibility", "The spell grant is unavailable.", "build");
  let amount = 1;
  switch (payment.kind) {
    case "atWill":
      if (binding?.kind === "atWill" && binding.whilePrepared && !spell.prepared) {
        return conflict("eligibility", "Prepare this spell first. It is cast at will only while prepared.", "play");
      }
      return (rights?.atWill ?? (spell.atWill || (spell.level === 0 && !spell.freeUsePoolId?.startsWith(PC_SPELL_POOL))))
        ? { change: {}, cast } : conflict("eligibility", "This spell cannot be cast at will.", "build");
    case "ritual":
      return pcRitualAvailable(spell, source)
        ? { change: {}, cast } : conflict("eligibility", "This source cannot cast the spell as a ritual.", "build");
    case "resource":
      if (pcTelekinesisDie(sheet, spell) === payment.poolId) break;
      if (binding?.kind !== "resource" || !rights?.poolId || rights.poolId !== payment.poolId || !isPcInteger(binding.amount, 1, 100)) {
        return conflict("eligibility", binding?.kind === "resource" && rights && !rights.poolId
          ? "The class's own counter for this spell is missing or was made manual, so nothing can pay for it."
          : "The resource cannot pay for this spell.", "build");
      }
      amount = binding.amount;
      break;
    case "freeUse":
      if (needsAtlas(sheet, payment.poolId)) return conflict("eligibility", "Carry your magical map for this free cast.", "play");
      if (naturalRecoveryCast(sheet.build, spell) === payment.poolId) break;
      if (binding ? binding.kind !== "limited" || !rights?.poolId || rights.poolId !== payment.poolId : spell.freeUsePoolId !== payment.poolId) {
        return conflict("eligibility", "The pool does not pay for this spell.", "build");
      }
      break;
    case "slot": {
      const pool = sheet.calculated.pools.find(entry => entry.id === payment.poolId);
      if (pact && pool?.kind !== "pact") return conflict("eligibility", "This spell takes a Pact Magic slot.", "build");
      if (pact && !rights?.poolId) return conflict("eligibility", "The spell grant is unavailable.", "build");
      if (spell.level === 0 || !spell.prepared || !(pact || (rights?.withSlot ?? spell.withSlot ?? source.classId !== undefined))
        || pool?.slotLevel === undefined || pool.slotLevel < spell.level || (pool.slotFor && !pool.slotFor.includes(spell.id))) {
        return conflict("eligibility", "This spell cannot use the selected slot.", "build");
      }
      cast.castLevel = pool.slotLevel;
      break;
    }
  }

  if (!pact) {
    const result = planPool(sheet, { kind: "spendPool", poolId: payment.poolId, amount, expected: command.expected });
    if ("ok" in result) return result;
    if (!command.hitDice) return { ...result, cast };
    const play = planHitDice(sheet, result.change.play ?? sheet.play, command, cast.castLevel);
    return "ok" in play ? play : { change: { ...result.change, play }, cast };
  }
  // The use and the slot go together: a refusal of either leaves both.
  let { play } = sheet;
  for (const [poolId, missing] of [[rights!.poolId!, "This spell's use is spent until a Long Rest."], [payment.poolId, "No Pact Magic slot remains."]] as const) {
    if (sheet.calculated.pools.find(pool => pool.id === poolId)?.current === 0) return conflict("resource", missing, "play");
    const result = planPool({ ...sheet, play }, { kind: "spendPool", poolId, amount: 1, expected: command.expected });
    if ("ok" in result) return result;
    play = result.change.play ?? play;
  }
  return { change: { play }, cast };
}

function applyArcaneRecovery(
  sheet: PcSheet, spent: PcPlayState["spent"], selection: NonNullable<Extract<PcRest, { kind: "short"; completed: true }>["arcaneRecovery"]>,
): Failure | undefined {
  const { pools } = sheet.calculated;
  const tracker = pools.find(pool => pool.kind === "arcaneRecovery" && pool.classId === selection.classId);
  const hitDice = pools.find(pool => pool.kind === "hitDie" && pool.classId === selection.classId);
  if (!tracker || !hitDice || pcPoolSpent(spent, tracker.id) >= tracker.capacity) {
    return conflict("resource", "Arcane Recovery is unavailable.", "play");
  }
  const seen = new Set<PcPoolId>();
  let budget = arcaneRecoveryBudget(sheet, hitDice.capacity);
  if (selection.slots.length === 0) return invalid("rest.arcaneRecovery.slots", "Choose at least one slot.");
  for (const { poolId, amount } of selection.slots) {
    if (!isPcInteger(amount, 1) || seen.has(poolId)) return invalid("rest.arcaneRecovery.slots", "Choose a positive amount for each distinct slot level.");
    const slot = pools.find(pool => pool.id === poolId && pool.kind === "slot" && (pool.slotLevel ?? 0) < 6);
    if (!slot?.slotLevel || amount > pcPoolSpent(spent, poolId)) {
      return conflict("resource", "Choose expended Spellcasting slots of levels 1–5.", "play");
    }
    budget -= amount * slot.slotLevel;
    if (budget < 0) return conflict("resource", "The selection exceeds the Arcane Recovery level budget.", "play");
    seen.add(poolId);
    setSpentCount(spent, poolId, pcPoolSpent(spent, poolId) - amount);
  }
  setSpentCount(spent, tracker.id, pcPoolSpent(spent, tracker.id) + 1);
}

function restBenefits(rest: PcRest): Extract<PcRest, { completed: true }> | undefined {
  if (rest.completed) return rest;
  if (rest.kind === "long" && rest.completedShortRest) {
    return { ...rest.completedShortRest, kind: "short", completed: true };
  }
}

/**
 * Charges that come back with a rest, by each item's own recharge. A short-rest item also recharges
 * on a long one. A copy back at the item's capacity stops being tracked, as with `setCharges`.
 */
function rechargeItems(
  items: PcInventoryRow[], rest: { kind: PcRestKind; dawn: boolean }, { itemRules, rollDie }: PcCommandOptions,
): PcInventoryRow[] | undefined {
  let changed = false;
  const recharged = items.map(row => {
    const charges = row.copy?.charges;
    const rules = itemRules?.get(row.rowId);
    const recharge = rules?.recharge;
    if (!charges || !recharge || charges.current >= charges.max) return row;
    const due = recharge.on === "dawn" ? rest.dawn : recharge.on === "short" || rest.kind === "long";
    if (!due) return row;
    let amount = charges.max;
    if (typeof recharge.amount === "number") amount = recharge.amount;
    else if (recharge.amount) {
      if (!rollDie) return row;
      const { count, sides, plus } = recharge.amount;
      amount = plus;
      for (let die = 0; die < count; die++) amount += rollDie(sides);
    }
    const current = Math.min(charges.max, charges.current + Math.max(0, amount));
    if (current === charges.current) return row;
    changed = true;
    const copy: PcItemCopyState = { ...row.copy, charges: { ...charges, current } };
    if (current === charges.max && charges.max === rules.chargeCapacity) delete copy.charges;
    const updated: PcInventoryRow = { ...row, copy };
    if (Object.keys(copy).length === 0) delete updated.copy;
    return updated;
  });
  return changed ? recharged : undefined;
}

export function pcRestRecovery(pool: PcPoolView, kind: PcRestKind) {
  return restRecovery(pool, kind).rules;
}

function planRest(sheet: PcSheet, rest: PcRest, options: PcCommandOptions): Plan {
  const benefits = restBenefits(rest);
  if (!benefits) return { change: {}, rest: { completed: null, healed: 0, expires: [] } };
  const { vitals, play, build } = sheet;
  if (vitals.currentHp < 1) return conflict("eligibility", "A rest requires at least 1 HP.", "play");

  const { pools, abilities } = sheet.calculated;
  const spent = { ...play.spent };
  // Vampiric Blood expires before a rest grants healing or Hit Dice.
  const maximum = play.paladin?.spells?.some(row => row.focus && row.blood) ? sheet.entity.hp : vitals.maxHp;
  let hp = Math.min(vitals.currentHp, maximum);
  if (benefits.kind === "short") {
    for (const { poolId, roll } of benefits.hitDice ?? []) {
      const pool = pools.find(entry => entry.id === poolId && entry.kind === "hitDie");
      if (pool?.die === undefined) return conflict("resource", "The Hit Die pool is unavailable.", "play");
      if (!isPcInteger(roll, 1, pool.die)) return invalid("rest.hitDice.roll", "The roll is outside this die's range.");
      const count = pcPoolSpent(spent, poolId);
      if (count >= pool.capacity || hp >= maximum) {
        return conflict("resource", "No Hit Die or missing HP remains for this roll.", "play");
      }
      hp = Math.min(maximum, hp + Math.max(1, roll + abilities.con.modifier));
      setSpentCount(spent, pool.id, count + 1);
    }
  } else {
    hp = maximum;
  }

  const choices = new Map<PcPoolId, NonNullable<typeof benefits.recoveries>[number]>();
  for (const selection of benefits.recoveries ?? []) {
    if (!isPcInteger(selection.amount, 1) || choices.has(selection.poolId)) {
      return invalid("rest.recoveries", "Choose a positive amount for each distinct pool.");
    }
    choices.set(selection.poolId, selection);
  }
  const dawn = benefits.kind === "long" && benefits.dawn === true;
  if (dawn) {
    recoverDevout(spent);
    for (const pool of inactiveEtherealnessPools(sheet.inventory.items)) setPoolSpent(spent, pool, 0);
  }
  for (const pool of pools) {
    const choice = choices.get(pool.id);
    const count = pcPoolUsed(spent, pool);
    const { rules, full, regain: automatic } = restRecovery(pool, benefits.kind, count);
    let regain = automatic;
    if (choice) {
      const eligible = !full && rules.some(rule => {
        if (rule.kind !== "choice" && !(rule.kind === "fixed" && rule.condition)) return false;
        if (rule.condition && choice.conditionMet !== true) return false;
        const limit = Math.min(rule.amount, count);
        return rule.kind === "fixed" ? choice.amount === limit : choice.amount <= limit;
      });
      if (!eligible) return conflict("resource", "The selected recovery is unavailable.", "play");
      regain = Math.max(regain, choice.amount);
      choices.delete(pool.id);
    }
    // A full recovery also clears a count the current level hides, so a later level gain finds the pool full.
    if (full || (dawn && pool.recovery.some(rule => rule.on === "dawn"))) setPoolSpent(spent, pool, 0);
    else if (regain > 0) setPoolSpent(spent, pool, count - regain);
  }
  if (choices.size > 0) return conflict("resource", "A recovery refers to an unavailable pool.", "play");
  // The uses of a counter the lineage set aside come back as they would on the sheet.
  if (benefits.kind === "long") for (const { poolId } of pcRestingPools(build)) delete spent[poolId];

  if (benefits.kind === "short" && benefits.optional) {
    const selected = new Set(benefits.optional);
    if (selected.size !== benefits.optional.length) return invalid("rest.optional", "Choose each allowance only once.");
    for (const allowanceId of selected) {
      const option = sheet.calculated.optionalRecoveries.find(entry => entry.allowanceId === allowanceId);
      if (!option || option.unavailable) return conflict("resource", "The optional recovery is unavailable.", "play");
      // A conditional choice or an earlier allowance may already have restored some of this pool.
      const pool = pools.find(entry => entry.id === option.poolId)!;
      const used = pcPoolUsed(spent, pool);
      if (!used) return conflict("resource", "Nothing remains to recover.", "play");
      setPoolSpent(spent, pool, Math.max(0, used - option.restores));
      setSpentCount(spent, allowanceId, 1);
    }
  }

  if (benefits.kind === "short" && benefits.arcaneRecovery) {
    const error = applyArcaneRecovery(sheet, spent, benefits.arcaneRecovery);
    if (error) return error;
  }
  if (benefits.kind === "short" && benefits.mysticSlot && !recoverMysticSlot(sheet, spent, benefits.mysticSlot)) {
    return conflict("resource", "Mystic Focus cannot recover that spell slot after this rest.", "play");
  }
  const long = benefits.kind === "long";
  const expires = play.conditions.filter(condition => {
    if (condition.expiresOn === "short" || (long && condition.expiresOn === "long")) return true;
    return hasPcConditionExpired(condition, options.asOf);
  });
  const recharged = rechargeItems(sheet.inventory.items, { kind: benefits.kind, dawn }, options);
  // Created slots end with a Long Rest, used or not.
  const rested: PcPlayState = { ...restPaladin(play, long, sheet.build, benefits.kind === "long" && benefits.paladinAwake) };
  restMonk(build, rested, long, dawn);
  const issue = finishMonkBrew(sheet, rested, spent, benefits);
  if (issue) return conflict("eligibility", issue, "play");
  const dedicatedWeaponId = benefits.dedicatedWeaponId;
  if (dedicatedWeaponId && (!pcMonk(build)?.has("dedicated") || !sheet.context.capabilities.editBuild
    || !sheet.calculated.dedicatedWeapon?.offered.includes(dedicatedWeaponId))) {
    return conflict("eligibility", "Choose an eligible weapon to dedicate at this rest.", "build");
  }
  if (long) delete rested.createdSlots;
  if (rested.cauldron?.remaining) rested.cauldron = { ...rested.cauldron, remaining: 0 };
  const items = restArtificer(sheet, rested, recharged, benefits.kind, dawn);
  const druidResult = restDruid(sheet, benefits, rested, spent);
  if (typeof druidResult === "string") return conflict("resource", druidResult, "play");
  const beastIssue = restPrimalBeast(sheet, rested, benefits);
  if (beastIssue) return beastIssue;
  if (long) for (const id of sheet.ranger?.beastSpellPools ?? []) delete spent[id];
  // Let departing forms remove their own temporary HP before offering the Blood rune.
  let tempHp = long && !build.rest?.keepTempHp ? 0 : rested.tempHp;
  const reduceExhaustion = long ? !build.rest?.keepExhaustion : sheet.ranger?.shortRest
    && !play.wizards?.some(row => (row.future ?? 0) >= play.exhaustion);
  const forge = rested.paladin?.forging;
  if (long && forge?.inscribed?.rune === "Blood" && forge.transfer) {
    const knight = build.classes.find(row => row.id === rested.paladin?.owner);
    if (knight) {
      const benefit = Math.max(0, knight.level + sheet.calculated.abilities.cha.modifier);
      delete forge.bloodOffer;
      if (tempHp && benefit) forge.bloodOffer = benefit;
      else if (benefit) tempHp = benefit;
    }
  }
  const expiredIds = new Set(expires.map(condition => condition.id));
  return {
    change: {
      ...druidResult,
      ...(hp !== vitals.currentHp ? { currentHp: hp } : {}),
      ...(dedicatedWeaponId && dedicatedWeaponId !== build.dedicatedWeaponId ? { build: { ...build, dedicatedWeaponId } } : {}),
      ...(items ? { items } : {}),
      play: {
        ...rested, spent,
        tempHp,
        exhaustion: reduceExhaustion ? Math.max(0, play.exhaustion - 1) : play.exhaustion,
        conditions: play.conditions.filter(condition => !expiredIds.has(condition.id)),
      },
    },
    rest: { completed: benefits.kind, healed: Math.max(0, hp - vitals.currentHp), expires },
  };
}

function adjustCoins(play: PcPlayState, coin: PcCoin, delta: number): PcPlayState | Failure {
  if (!Object.hasOwn(PC_COIN_VALUES, coin)) return invalid("coin", "Unknown denomination.");
  const balance = play.coins[coin] + delta;
  if (balance < 0) return conflict("stock", "The purse has too few coins of this denomination.", "play");
  if (!isPcInteger(balance)) return invalid("amount", "The resulting balance exceeds the purse limit.");
  return { ...play, coins: { ...play.coins, [coin]: balance } };
}

function setCopyState(
  items: PcInventoryRow[], row: PcInventoryRow, state: PcItemCopyState, splitRowId?: PcInventoryRowId,
): PcInventoryRow[] | Failure {
  if (row.quantity === 1) {
    const updated: PcInventoryRow = { ...row, copy: state };
    if (Object.keys(state).length === 0) delete updated.copy;
    return items.map(item => item.rowId === row.rowId ? updated : item);
  }
  if (items.length >= INVENTORY_LIMITS.items) return conflict("stock", "The inventory has no space to split this copy.", "inventory");
  if (!splitRowId || items.some(item => item.rowId === splitRowId)) return invalid("splitRowId", "An unused copy ID is required.");
  // The copy in use is the equipped one.
  const stack: PcInventoryRow = { ...row, quantity: row.quantity - 1 };
  delete stack.equipped;
  return items.flatMap(item => item.rowId === row.rowId
    ? [stack, { ...row, rowId: splitRowId, quantity: 1, copy: state }]
    : [item]);
}

type GearCommand = Exclude<Extract<PcSheetCommand, { rowId: PcInventoryRowId }>, { kind: "castItem" | "wizardVolume" }>;

/** Only spells the wearer casts enter itemSpells. Direct item effects and manual adjustments stay independent. */
function planItemCast(sheet: PcSheet, command: Extract<PcSheetCommand, { kind: "castItem" }>, options: PcCommandOptions): Plan {
  const { rowId, payment, expected } = command;
  if (!itemCastSpell(sheet, command)) return conflict("eligibility", "The item no longer offers that spell at this cost.", "inventory");
  const plan: Plan = payment.kind === "charges" ? planGear(sheet, { kind: "spendCharge", rowId, amount: payment.amount, expected }, options)
    : payment.kind === "perRest" ? planPool(sheet, { kind: "spendPool", poolId: payment.poolId, amount: 1, expected })
      : { change: {} };
  // Some items produce the named spell's effect directly. Keep the checked
  // price and revisions, without disturbing a cast, Concentration or a Mage trigger.
  if ("ok" in plan || sheet.inventory.items.some(row => row.rowId === rowId && row.rules?.directMagic)) return plan;
  return { change: { ...plan.change, castsSpell: true } };
}

function itemAttunement(row: PcInventoryRow, rules?: PcItemRules): PcItemRules["attunement"] {
  if (rules?.attunement?.identity) {
    return { ...rules.attunement, identity: `catalog:${rules.attunement.identity}` };
  }
  const custom = row.copy?.customAttunement;
  if (row.itemId === undefined && custom?.identity) return { identity: `custom:${custom.identity}` };
  if (row.itemId === undefined && row.requiresAttunement) return { identity: `custom:${row.rowId}` };
}

/** A qualifying rest and a spell that breaks a cursed bond have the same effect on this copy. */
function endCopyAttunement(sheet: PcSheet, rowId: PcInventoryRowId): Plan {
  const row = sheet.inventory.items.find(item => item.rowId === rowId);
  if (!row?.copy?.attuned) return { change: {} };
  const state = { ...row.copy };
  delete state.attuned;
  if (row.requiresAttunement) delete state.customAttunement;
  const updated = setCopyState(sheet.inventory.items, row, state);
  return "ok" in updated ? updated : { change: { items: updated } };
}

function planGear(sheet: PcSheet, command: GearCommand, options: PcCommandOptions): Plan {
  const items = sheet.inventory.items;
  const row = items.find(entry => entry.rowId === command.rowId);
  if (!row) return conflict("stock", "The carried row is unavailable.", "inventory");
  if (command.kind === "consumeItem") {
    if (row.copy !== undefined && !canConsumeVial(row)) {
      return conflict("eligibility", "End attunement or clear copy tracking before consuming this item.", "inventory");
    }
    const amount = command.amount;
    if (!isPcInteger(amount, 1)) return invalid("amount", "Expected a positive bounded whole number.");
    if (amount > row.quantity) return conflict("stock", "The carried row has insufficient quantity.", "inventory");
    const remaining = items.flatMap(item => item.rowId !== row.rowId
      ? [item] : amount === row.quantity ? [] : [{ ...item, quantity: item.quantity - amount }]);
    return { change: { items: remaining } };
  }

  const rules = options.itemRules?.get(row.rowId);
  const current = row.copy ?? {};
  const state: PcItemCopyState = { ...current };
  const customChargeCap = row.itemId === undefined ? row.chargeCapacity : undefined;
  switch (command.kind) {
    case "attune": {
      if (command.completedRest !== true) return invalid("completedRest", "Confirm the qualifying rest.");
      if (current.attuned) return { change: {} };
      const attunement = itemAttunement(row, rules);
      if (!attunement?.identity || (attunement.prerequisite && command.prerequisiteMet !== true)) {
        return conflict("eligibility", "The attunement requirements are unmet.", "inventory");
      }
      const { used, limit } = sheet.calculated.attunement;
      if (used >= limit || items.some(item =>
        item.copy?.attuned && itemAttunement(item, options.itemRules?.get(item.rowId))?.identity === attunement.identity)) {
        return conflict("eligibility", "The attunement limit or duplicate-item rule prevents this attunement.", "inventory");
      }
      state.attuned = true;
      break;
    }
    case "endAttunement":
      if (command.completedRest !== true) return invalid("completedRest", "Confirm the qualifying rest.");
      return endCopyAttunement(sheet, row.rowId);
    case "setCharges": {
      const defaultCapacity = rules?.chargeCapacity ?? customChargeCap;
      const max = current.charges?.max ?? defaultCapacity;
      if (!isPcInteger(max, 1, PC_LIMITS.charges)) {
        return conflict("resource", "The copy has no charge capacity.", "inventory");
      }
      if (!isPcInteger(command.current, 0, max)) return invalid("current", "Current charges must fit the copy's capacity.");
      if (command.current === max && max === defaultCapacity) {
        if (current.charges === undefined) return { change: {} };
        delete state.charges;
      } else {
        if (command.current === current.charges?.current) return { change: {} };
        state.charges = { max, current: command.current };
      }
      break;
    }
    case "spendCharge": {
      if (!isPcInteger(command.amount, 1)) return invalid("amount", "Expected a positive bounded whole number.");
      const max = current.charges?.max ?? rules?.chargeCapacity ?? customChargeCap;
      const available = current.charges?.current ?? max;
      if (!isPcInteger(max, 1, PC_LIMITS.charges) || available === undefined || command.amount > available) {
        return conflict("resource", "The copy has too few charges remaining.", "inventory");
      }
      state.charges = { max, current: available - command.amount };
      break;
    }
  }
  const updated = setCopyState(items, row, state, options.splitRowId);
  return "ok" in updated ? updated : { change: { items: updated } };
}

/**
 * The owed HP bonus (design §3): the maximum moves by it, clamped, and the credit becomes the bonus even where the
 * clamp held the maximum. A higher maximum keeps current HP, but full stays full (D2); a lower one lowers it to the maximum.
 */
function planSettleMaxHp(sheet: PcSheet): Plan {
  const { bonus, owed } = sheet.calculated.hp;
  if (owed === 0) return { change: {} };
  const build: PcBuild = { ...sheet.build, hpCredit: bonus };
  if (bonus === 0) delete build.hpCredit;
  const maxHp = pcAdjustedMaximum(sheet.entity.hp, owed);
  if (maxHp === sheet.entity.hp) return { change: { build } };
  const { currentHp } = sheet.vitals;
  const adjusted = maxHp + (sheet.vitals.maxHp - sheet.entity.hp);
  const full = currentHp === sheet.vitals.maxHp && adjusted > currentHp;
  return { change: { build, maxHp, ...(full || currentHp > adjusted ? { currentHp: adjusted } : {}) } };
}

/** Adds what a Winter Walker gains from this cast. A refusal of any part leaves the whole cast unpaid. */
function withWinter(sheet: PcSheet, command: Extract<PcSheetCommand, { kind: "cast" }>, plan: Plan, where: Parameters<typeof planWinterCast>[3]): Plan {
  if ("ok" in plan) return plan;
  const winter = planWinterCast(sheet, command, plan.change.play, where);
  if ("field" in winter) return invalid(winter.field, winter.message);
  if ("reason" in winter) return conflict(winter.reason, winter.message, winter.domain);
  return { ...plan, change: { ...plan.change, ...winter } };
}

function planCommand(sheet: PcSheet, command: PcSheetCommand, options: PcCommandOptions, preview: boolean): Plan {
  const play = sheet.play;
  switch (command.kind) {
    case "paladin": {
      const tools = "cast" in command.action ? command.action.cast?.artificer : undefined;
      if (tools && tools.revision !== sheet.inventory.revision) return conflict("stale", "Gear changed. Check your spellcasting focus.", "inventory");
      const plan = planPaladin(sheet, command.action, {
        planDamage: (target, amount) => planCommand(target, { kind: "damage", amount, expected: target.revisions }, options, preview),
        planPool, planSpell, castingTime: options.paladinCastingTime, catalog: options.paladinCatalog,
        planPrayerRest: (target, rest) => planRest(target, rest, options),
        consumeDust: (rowId, amount) => planGear(sheet, { kind: "consumeItem", rowId, amount, expected: sheet.revisions }, options),
        breakAttunement: endCopyAttunement,
      });
      return withCastingTools(sheet, tools, plan, preview);
    }
    case "cauldron":
      return planCauldron(sheet, command.action, options);
    case "startingGear":
      return planStartingGear(sheet, command.choices, options);
    case "artificer":
      // `checkedCommand` already applied the workshop effects to `sheet.calculated`.
      return planArtificer(sheet, command.action, options, rowId => planGear(sheet, {
        kind: "spendCharge", rowId, amount: 1, expected: { inventory: sheet.revisions.inventory },
      }, options));
    case "druid": return planDruid(sheet, command.action, options);
    case "monk":
      return planMonk(sheet, command, options.reaction, options.monkCasting);
    case "warcraft":
      return warcraftAction(sheet, command.action, options.rollDie);
    case "wizardVolume":
      return wizardVolume(sheet, command, amount => planGear(sheet, {
        kind: "spendCharge", rowId: command.rowId, amount, expected: command.expected,
      }, options), options.rollDie, !!options.wizardLive);
    case "wizardBook":
      return wizardBook(sheet, command, options.wizardPick);
    case "wizard": {
      const entry = wizardClass(sheet.build, command.classId);
      return entry ? wizardAction(sheet, entry, command.action, options.rollDie, !!options.wizardLive) : unavailable("This Wizard is unavailable.");
    }
    case "setHp":
      if (!isPcInteger(command.hp, 0, sheet.vitals.maxHp)) return invalid("hp", "HP must fit the current maximum.");
      return { change: command.hp === sheet.vitals.currentHp ? {} : { currentHp: command.hp } };
    case "damage": {
      if (!isPcInteger(command.amount)) return invalid("amount", "Expected bounded damage.");
      if (command.amount && divineShieldActive(sheet.build, play)) {
        return conflict("eligibility", "Divine Shield prevents damage until the start of your next turn.", "play");
      }
      const ward = absorbWizardDamage(sheet, command.amount);
      const { currentHp, tempHp } = applyDamage(sheet.vitals, ward.amount);
      return { change: {
        damageTaken: ward.amount,
        ...(currentHp !== sheet.vitals.currentHp ? { currentHp } : {}),
        ...(tempHp !== play.tempHp || ward.play !== play ? { play: { ...ward.play, tempHp } } : {}),
      } };
    }
    case "setTempHp":
      if (!isPcInteger(command.hp)) return invalid("hp", "Expected bounded temporary HP.");
      return { change: { play: { ...play, tempHp: command.hp } } };
    case "setConditions": {
      const ids = new Set(command.conditions.map(condition => condition.id));
      if (ids.size !== command.conditions.length || command.conditions.some(entry =>
        !entry.id.trim() || !entry.name.trim() || (entry.expiresAt !== undefined && !Number.isFinite(pcConditionExpiry(entry.expiresAt))))) {
        return invalid("conditions", "Conditions require unique IDs, names, and valid expiration times when supplied.");
      }
      const conditions = [...command.conditions];
      return { change: { play: onPaladinConditions(reconcileMonk(sheet.build, { ...play, conditions }), conditions) } };
    }
    case "setExhaustion":
      if (!isPcInteger(command.level, 0, PC_LIMITS.exhaustion)) return invalid("level", "Exhaustion must be between 0 and 6.");
      if (play.wizards?.some(row => (row.future ?? 0) > command.level)) {
        return conflict("eligibility", "Only a Long Rest removes exhaustion from Convergent Future.", "play");
      }
      return { change: { play: { ...play, exhaustion: command.level } } };
    case "setInspiration":
      if (typeof command.inspired !== "boolean") return invalid("inspired", "Expected a boolean.");
      return { change: { play: { ...play, inspired: command.inspired } } };
    case "setXp":
      if (!isPcInteger(command.xp)) return invalid("xp", "Expected bounded XP.");
      return { change: { play: { ...play, xp: command.xp } } };
    case "grantLevel":
      if (!isPcInteger(command.level, 0, PC_LIMITS.level)) return invalid("level", "Expected a level from 0 to 20.");
      return { change: { play: { ...play, grantedLevel: command.level } } };
    case "spendPool":
    case "restorePool":
    case "correctPool":
      if (command.poolId === INNERVATE_SLOT) return conflict("eligibility", "Use Innervate to cast a prepared spell.", "play");
      if (command.poolId === stowedStarMapPool(sheet.calculated.spells)) return conflict("eligibility", "Hold your Star Map first.", "play");
      if (sheet.inventory.items.some(row => row.rules?.feralGuardian && guardianPool(row, play).id === command.poolId)) {
        return conflict("eligibility", "Choose a Polymorph form on Play. The armor recharges at dawn.", "inventory");
      }
      if (command.kind === "spendPool" && command.amount === 1) {
        const die = pcRegainDie(sheet.build, command.poolId);
        if (die === null) return conflict("eligibility", "This use has no matching Psionic Energy Dice.", "build");
        if (die) return tradeUse(sheet, command.poolId, die, 1);
      }
      return planPool(sheet, command);
    case "answerRecovery": {
      const { allowanceId, accept } = command;
      const offer = sheet.calculated.offers.find(entry => entry.allowanceId === allowanceId);
      if (!offer) return conflict("resource", "This recovery is no longer available.", "play");
      const offers = play.offers?.filter(entry => entry?.allowanceId !== allowanceId);
      if (command.mysticSlot && (!accept || !offer.healing)) {
        return conflict("eligibility", "Use Uncanny Metabolism to recover a slot.", "play");
      }
      if (!accept) return { change: { play: { ...play, offers } } };
      const pool = sheet.calculated.pools.find(entry => entry.id === offer.poolId)!;
      const spent = { ...play.spent };
      setPoolSpent(spent, pool, Math.max(0, pool.spent - offer.restores));
      if (allowanceId !== pool.id) setSpentCount(spent, allowanceId, 1);
      if (command.mysticSlot && !recoverMysticSlot(sheet, spent, command.mysticSlot, pool.id)) {
        return conflict("resource", "Mystic Focus cannot recover that spell slot now.", "play");
      }
      return { change: { play: { ...play, offers, spent } } };
    }
    case "tireless": {
      const { roll, poolId, tempHp } = command;
      if (!isPcInteger(roll, 1, 8)) return invalid("roll", "Enter a d8 roll.");
      if (!sheet.ranger?.tireless.includes(poolId)) return conflict("eligibility", "Tireless is unavailable.", "build");
      if (play.tempHp ? tempHp !== "replace" && tempHp !== "keep" : tempHp !== undefined) {
        return invalid("tempHp", "Choose whether to keep or replace existing temporary HP.");
      }
      const paid = planPool(sheet, { kind: "spendPool", poolId, amount: 1, expected: sheet.revisions });
      if ("ok" in paid || tempHp === "keep") return paid;
      return { change: { play: { ...(paid.change.play ?? play), tempHp: tirelessHp(sheet, roll) }, replacedTempHp: true } };
    }
    case "primalBeast":
      return planPrimalBeast(sheet, command.action, poolId => planPool(sheet, { kind: "spendPool", poolId, amount: 1, expected: sheet.revisions }), options);
    case "exchangePool": {
      const { poolId, payerId } = command;
      const exchange = pcFighterExchange(sheet.build, poolId);
      if (!exchange || exchange.payerId !== payerId) return conflict("eligibility", "This resource cannot pay for that use.", "build");
      // TCE pays for the next use itself. XPHB can bank a free use for later.
      return tradeUse(sheet, payerId, poolId, exchange.amount, exchange.repeat);
    }
    case "convertSlot":
      return planConversion(sheet, command);
    case "setPrepared":
      return planSpell(sheet, command);
    case "cast": {
      const denied = checkClearcasting(sheet, command, !!options.wizardLive);
      if (denied) return denied;
      const cast = withCastingTools(sheet, command.artificer, withHomunculus(sheet, planSpell(sheet, command)), preview);
      return withWinter(sheet, command, withCauldron(sheet, command, options, cast), { board: options.markLive, preview });
    }
    case "castItem":
      return planItemCast(sheet, command, options);
    case "rest":
      return sanctuaryRest(sheet, command.rest, wizardRest(sheet, restBenefits(command.rest), planRest(sheet, command.rest, options), options.rollDie));
    case "addCoin":
    case "spendCoin": {
      if (!isPcInteger(command.amount, 1)) return invalid("amount", "Expected a positive bounded whole number.");
      const updated = adjustCoins(play, command.coin, command.kind === "addCoin" ? command.amount : -command.amount);
      return "ok" in updated ? updated : { change: { play: updated } };
    }
    case "consumeItem":
    case "spendCharge":
    case "setCharges":
    case "attune":
    case "endAttunement":
      return planGear(sheet, command, options);
    case "settleMaxHp":
      return planSettleMaxHp(sheet);
    case "refreshOrigin": {
      const { refresh } = options;
      const build = refresh && refreshPcOrigin(sheet.build, command.originRef, refresh.option, refresh.choices, refresh.heldFeats, [], sheet.ranger);
      return build ? { change: { build } } : conflict("eligibility", "The Compendium option is not available for this update.", "build");
    }
  }
}

/** Calculate and validate a snapshot-bound write. The caller persists only a successful change. */
export function applyPcSheetCommand(sheet: PcSheet, command: PcSheetCommand, options: PcCommandOptions = {}): PcCommandResult {
  return checkedCommand(sheet, command, options);
}

/** Client only. A redacted build can lack the marks that authorized a projected grant. */
export function previewPcSheetCommand(sheet: PcSheet, command: PcSheetCommand, rules?: PcCastRules): PcCommandResult {
  // A live concentration switch is eligible in the board picker. The board allocates the actual effect ID.
  const live = requiresWizardBoard(sheet, command, rules) ? { wizardLive: { effectId: 0 } } : {};
  return checkedCommand(sheet, command, { ...live, monkCasting: rules }, command.kind === "cast" || command.kind === "paladin" ? sheet.calculated.spells : undefined);
}

/** Play and inventory predictions retain grant decisions, never projected prices or balances. */
export function calculatePcSheetPreview(sheet: PcSheet) {
  const calculated = calculatePcPlaySheet(sheet.entity, sheet.build, sheet.play, sheet.inventory.items, sheet);
  retainGrantDecisions(calculated.spells, sheet.calculated.spells, sheet.build, sheet.play);
  return calculated;
}

type SpellViews = PcSheet["calculated"]["spells"];

function retainGrantDecisions(spells: SpellViews, projected: SpellViews, build: PcBuild, play: PcPlayState) {
  for (const row of projected) if (row.paladinCastOnly || row.rangerGrant) {
    const spell = spells.find(entry => entry.sourceId === row.sourceId && entry.id === row.id && entry.spellId === row.spellId);
    if (!spell) continue;
    if (row.paladinCastOnly) spell.paladinCastOnly = true;
    if (row.rangerGrant) spell.rangerGrant = row.rangerGrant;
  }
  for (const row of projected) if (row.druidGrant) {
    const spell = spells.find(entry => entry.sourceId === row.sourceId && entry.id === row.id);
    if (spell) {
      spell.druidGrant = row.druidGrant;
      if (row.starMapStowed && play.druid?.starMap?.held === false) spell.starMapStowed = true;
    }
  }
  for (const spell of spells) {
    if (!spell.binding) continue;
    const row = projected.find(entry => entry.sourceId === spell.sourceId && entry.id === spell.id);
    spell.rights = row?.binding ? row.rights : undefined;
    spell.eligible = !spell.starMapStowed && !!spell.rights && !!(row?.eligible || row?.starMapStowed);
    spell.prepared = spell.eligible && !!(row?.prepared || row?.starMapStowed);
  }
  pcFollowPreparation(spells, build);
}

function checkedCommand(sheet: PcSheet, command: PcSheetCommand, options: PcCommandOptions, projected?: SpellViews): PcCommandResult {
  if (sheet.context.authority.kind !== "persistent" && PERSISTENT_VITALS_COMMANDS.has(command.kind)) {
    return conflict("liveAuthority", "The encounter controls the character's vitals.", "play");
  }
  if (!sheet.context.capabilities.commands.includes(command.kind)) return conflict("capability", "This command is unavailable.");
  for (const domain of expectedPcCommandDomains(command.kind)) {
    const expected = (command.expected as Partial<PcRevisions>)[domain];
    if (!isPcInteger(expected, 0, PC_LIMITS.revision)) return invalid(`expected.${domain}`, "A valid revision is required.");
    if (expected !== sheet.revisions[domain]) return conflict("stale", "The character has changed.", domain);
  }

  // Derive the authoritative counters from build and play. A caller-supplied view cannot refill a pool.
  const calculated = calculatePcCommandSheet(sheet.entity, sheet.build, sheet.play, sheet.inventory.items, sheet);
  if (projected) retainGrantDecisions(calculated.spells, projected, sheet.build, sheet.play);
  else if (options.rangerGrant && command.kind === "cast") {
    const { sourceId, spellId } = command;
    const own = calculated.spells.find(row => row.sourceId === sourceId && row.id === spellId);
    if (own) own.rangerGrant = options.rangerGrant;
  }
  if (mistPreventsItem({ ...sheet, calculated }, command)) return conflict("eligibility", "End Gaseous Form before using an item.", "play");
  if (options.wizardLive && (sheet.context.authority.kind !== "live" || !wizardBoardCommand(command))) {
    return unavailable("This Wizard action cannot be applied on the board.");
  }
  const resolved = { ...sheet, calculated, play: options.wizardLive ? { ...sheet.play, tempHp: sheet.vitals.tempHp } : sheet.play };
  if (command.kind === "paladin" && options.paladinPrintingAvailable === false) {
    return conflict("eligibility", "The Paladin spell's printing is no longer available. Reopen the sheet to cast normally.", "build");
  }
  if (command.kind === "cast" && command.plantGrowth && options.paladinPrintingAvailable === false) {
    return conflict("eligibility", "The Plant Growth printing changed. Reopen the sheet to cast normally.", "build");
  }
  if (options.paladinPrintingAvailable !== false) command = paladinAuraCommand(resolved, command);
  const armor = pcArmorCastingIssue(calculated);
  const form = activeWizardForm(sheet.build, sheet.play);
  if (form && ["castItem", "wizardVolume", "wizardBook", "consumeItem", "spendCharge", "attune", "setPrepared"].includes(command.kind)) {
    return unavailable("Gear melds into your Beast form. End Shape-Shifter to use it.");
  }
  if (armor && command.kind === "cast") return conflict("eligibility", armor, "inventory");
  const plan = planCommand(resolved, command, options, projected !== undefined);
  if ("ok" in plan) return plan;
  if (form && !plan.cast && (plan.change.castsSpell || plan.change.castSlot)) {
    return unavailable("Only Transmutation spells without costly or consumed materials are available in this form.");
  }
  if (armor && (plan.cast || plan.change.castSlot || plan.change.castsSpell)) return conflict("eligibility", armor, "inventory");
  const row = plan.cast && calculated.spells.find(spell => spell.sourceId === plan.cast?.sourceId && spell.id === plan.cast.spellId);
  if (plan.cast || plan.change.castsSpell || plan.change.castSlot) {
    const restricted = !plan.cast && dedicatedWizardCastIssue(resolved, command, options.monkCasting);
    if (restricted) return unavailable(restricted);
    if (monkInMist(resolved)) return unavailable("End Gaseous Form before casting a spell.");
    if (sheet.play.druid?.shape && command.kind !== "cast" && command.kind !== "druid" && command.kind !== "rest") {
      if (sheet.play.druid.shape.form === "guardian") return unavailable("End Polymorph before casting.");
      // Life Bond embeds the same resolved Moon spell already checked by planSpell.
      const druid = pcDruid(sheet.build);
      const moon = command.kind === "paladin" && row?.druidGrant === "circle" && druid?.circle === "moon";
      if (sheet.play.druid.shape.form !== "fluid" && (druid?.level ?? 0) < 18 && !moon) {
        return unavailable("No spellcasting in this form.");
      }
    }
    // Walker in Dreams happens at the rest boundary. Keep the newly opened choices.
    if (command.kind !== "rest") {
      const paid = plan.change.play ?? sheet.play;
      const closed = closeWizardChoices(paid);
      if (closed !== paid) plan.change.play = closed;
    }
  }
  // Class commands may embed the same spell plan. Apply its cast effects only once.
  const rules = row && (options.paladinCastingTime || options.paladinConcentration !== undefined)
    ? { ...options.monkCasting, printed: {
      castingTime: options.paladinCastingTime ? options.paladinCastingTime(row) : row.details?.castingTime,
      concentration: options.paladinConcentration ?? row.details?.concentration,
    } } : options.monkCasting;
  const timing = commandCastingTime(resolved, command, plan, rules);
  if (resolved.play.paladin?.turn) {
    const denied = checkPaladinCast(resolved, command, plan, options, !!projected, timing);
    if (denied) return denied;
  }
  if (plan.cast && (plan.change.play || command.kind === "cast" && command.wizard?.overchannel)
    && sheet.revisions.play >= PC_LIMITS.revision) return conflict("resource", "The revision limit has been reached.", "play");
  const result = plan.cast ? wizardCast(resolved, command.kind === "cast" ? command.wizard : undefined, plan, options, timing) : plan;
  if ("ok" in result) return result;
  const { change } = result;
  if (result.cast && command.kind === "cast" && row && sheet.context.authority.kind === "live") {
    const companion = liveCompanion(resolved);
    // A Drakewarden pays for Breath with the same action, even with no drake.
    if (companion && (companion.beast || companion.kind === "drake" && companion.grant.breath)) {
      const time = options.paladinCastingTime?.(row) ?? row.details?.castingTime ?? options.monkCasting?.catalog?.(row)?.castingTime ?? row.magic?.castingUnit;
      const mark = !!markCopy(sheet.huntersMarks, command);
      const when = mark ? "bonus action" : options.reaction ? "reaction" : timing?.longCast ? "action" : spellTiming(time);
      const shares = companion.kind !== "drake" && !!companion.grant.share && !!companion.beast?.hp;
      const next = beastCast(resolved, companionTurn(resolved.play), shares, when, row.name, mark);
      if (next && "ok" in next) return next;
      if (next) change.play = withCompanionTurn(change.play ?? sheet.play, companion, next);
    }
  }
  rememberMageCast(resolved, command, result, options.mageItemSpell);
  if (result.cast && command.kind === "cast") {
    const issue = afterDruidCast(resolved, result.cast, command.druidChoice, change, timing);
    if (issue) return conflict("eligibility", issue, "play");
  }
  if (result.cast) {
    const play = change.play ?? sheet.play;
    const next = afterMonkCast(resolved, result.cast, play, options.monkCasting, timing);
    if (typeof next === "string") return conflict("eligibility", next, "play");
    if (next !== play) change.play = next;
  } else if (change.castsSpell || change.castSlot) {
    // The 2014 Shadow Monk's invisibility ends on any spell (PHB p80).
    const play = change.play ?? sheet.play;
    if (play.monk?.effects.some(row => row.key === "oldCloak")) {
      change.play = { ...play, monk: { ...play.monk, effects: play.monk.effects.filter(row => row.key !== "oldCloak") } };
    }
  }
  settleConcentration(resolved, command, result, timing);
  if (result.cast && timing && replacesConcentration(timing)) result.takesConcentration = true;
  if (command.kind === "cast" && resolved.context.authority.kind === "live") {
    const denied = boardWarcraftReaction(resolved, result, options, !!projected);
    if (denied) return denied;
  }
  // Overchannel damage occurs after the new cast, just like a separate hit (XPHB p174).
  const took = change.damageTaken ?? (command.kind === "damage" ? command.amount : 0);
  afterDruidCommand(sheet, command, change);
  delete change.damageTaken;
  if (took > 0) {
    const play = change.play ?? sheet.play;
    const checked = monkDamage(play, took);
    if (checked !== play) change.play = checked;
    if (checked.paladin?.spells?.some(row => row.focus && row.boardLink === undefined)) {
      const paladin = { ...checked.paladin };
      paladinDamageSave(paladin, took);
      change.play = { ...checked, paladin };
    }
  }
  if (sheet.context.authority.kind === "live" && change.play?.monk && sheet.context.authority.currentRound !== undefined) {
    change.play = enterMonkRound(change.play, sheet.context.authority.currentRound, true);
  }
  if (sheet.context.authority.kind === "persistent" && (change.currentHp !== undefined || change.play)) {
    const next = change.play ?? sheet.play;
    const ended = retireMonkEffects(next, { currentHp: change.currentHp ?? sheet.vitals.currentHp,
      exhaustion: next.exhaustion, conditions: next.conditions });
    const shown = { context: sheet.context, vitals: { ...sheet.vitals, currentHp: change.currentHp ?? sheet.vitals.currentHp, conditions: next.conditions } };
    const active = onPaladinConditions(ended, paladinConditions(shown));
    if (active !== next) change.play = active;
  }
  if (change.items) {
    const paid = change.play ?? sheet.play;
    const play = reconcileWizardInventory(sheet, paid, change.items);
    if (play !== paid) change.play = play;
  }
  if (change.currentHp !== undefined && (took > 0 || command.kind === "setHp")) {
    const after = change.play ?? sheet.play;
    const injured = wizardBloodied(sheet, after, change.currentHp, took > 0);
    if (injured !== after) change.play = injured;
  }
  if (sheet.context.authority.kind === "persistent" && (change.currentHp === 0 || command.kind === "setConditions")) {
    const after = change.play ?? sheet.play;
    const interrupted = interruptWizardEffects(after, { ...sheet.vitals, conditions: after.conditions, currentHp: change.currentHp ?? sheet.vitals.currentHp });
    if (interrupted !== after) change.play = interrupted;
  }
  if (options.wizardLive && !splitWizardBoard(sheet, command, change)) return unavailable("The board no longer needs this Wizard action.");
  afterWizardShape(sheet, command, change);
  settleVampiricBlood(sheet, command, change, options.rollDie);
  const after = change.play ?? sheet.play;
  const hpChanged = command.kind === "setTempHp" || change.replacedTempHp || change.winterTempHp !== undefined || after.tempHp !== sheet.play.tempHp
    || took > 0;
  if (hpChanged) {
    const expired = expireVolumeTriggers(after, id => sheet.inventory.items.find(item => item.rowId === id)?.rules?.wizardBook === "verses");
    if (expired !== after) change.play = expired;
  }
  // Settle the source last. Other classes can replace or clear temporary HP even on a tie.
  if (change.play?.artificer?.field) {
    const raisedField = command.kind === "artificer" && command.action.type === "defensiveField";
    const replaced = command.kind === "setTempHp" || (change.replacedTempHp === true && !raisedField);
    change.play = settleArtificerField(change.play, { live: sheet.context.authority.kind === "live", replaced });
  }
  // The companion vanishes with its Ranger's death, never at a mere 0 HP. A fight settles its own dead when it ends.
  if (sheet.context.authority.kind === "persistent" && (change.play?.primalBeast || change.play?.drake) && activeDeath(change.play, options.asOf)) {
    change.play = { ...change.play };
    delete change.play.primalBeast;
    delete change.play.drake;
    delete change.play.drakeTurn;
  }
  if (sheet.context.authority.kind === "live" && change.play?.paladin) {
    change.play = releaseBloodMaximum(sheet.play, change.play, sheet.vitals.maxHp);
    if (sheet.context.authority.currentRound !== undefined) {
      change.play = enterPaladinRound(change.play, sheet.context.authority.currentRound, true);
    }
  }
  const revisions = {
    ...sheet.revisions,
    build: sheet.revisions.build + Number(change.build !== undefined || change.stone !== undefined),
    play: sheet.revisions.play + Number(change.play !== undefined || change.currentHp !== undefined || change.maxHp !== undefined),
    inventory: sheet.revisions.inventory + Number(change.items !== undefined),
  };
  // A rest can also write the inventory.
  for (const domain of Object.keys(revisions) as Domain[]) {
    if (!isPcInteger(revisions[domain], 0, PC_LIMITS.revision)) return conflict("resource", "The revision limit has been reached.", domain);
  }
  settleCastPayment(resolved, result, revisions.play, options);
  if (change.winterHaunt !== undefined && change.play) change.play = payHaunt(change.play, calculated.pools, change.winterHaunt);
  delete change.winterHaunt;
  if (resolved.play.paladin?.turn) recordPaladinSlot(resolved, result, options);
  return { ok: true, ...result, revisions };
}

/** Finalize a single spell after all refusals and before any on-expenditure timing is recorded. */
function settleCastPayment(sheet: PcSheet, result: Exclude<Plan, Failure>, revision: number, options: PcCommandOptions) {
  const { change } = result;
  const slotId = result.cast?.payment.kind === "slot" ? result.cast.payment.poolId : change.castSlot;
  const slot = slotId && sheet.calculated.pools.find(row => row.id === slotId && row.slotLevel && !row.unlimited);
  if (slot && change.play && pcPoolUsed(change.play.spent, slot) === slot.spent + 1) {
    const paid = pcResolveSpellRecall(sheet.build, sheet.play, change.play, slot, revision, result.cast?.spellId, options.rollDie);
    const retained = paid.spellRecall?.revision === revision && paid.spellRecall.retained;
    change.play = paid;
    if (result.cast) {
      result.cast.slotExpended = !retained;
      change.play = wizardSlotPayment(sheet, paid, result.cast, retained);
    }
  }
}

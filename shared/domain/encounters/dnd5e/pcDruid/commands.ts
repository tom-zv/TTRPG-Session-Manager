import { activeWizardForm } from "../pcWizard/shape.js";
import type { PcDruidAction, PcDruidBeast, PcDruidPlay } from "shared/DTO/pcSheets/druid.js";
import type { PcCommandIssue, PcPoolId, PcSheet, PcSpellId } from "shared/DTO/pcSheets/types.js";
import type { PcCommandOptions, PcCommandResult } from "../pcResources.js";
import { druidState, druidSummonHp, druidTempHp, druidUnableToAct, eligibleForm, INNERVATE_SLOT, pcFormUser, wildfireHp } from "./rules.js";
import { eligibleShapechanger, hardyShifting, isBeast, shiftingHp } from "./shapechanger.js";
import { druidSpellSource, druidWarcraftSpell } from "./spells.js";
import { guardianForm, guardianPool, wornGuardian } from "./guardian.js";
import { gainInnervate, releaseInnervate } from "./innervate.js";
import { calledHp } from "./calls.js";
import { setBeastUses, spendBeastUse } from "./beastUses.js";
import { setPoolSpent } from "../pcPoolCounts.js";

function refuse(message: string, reason: "resource" | "eligibility" | "liveAuthority" = "eligibility"): { ok: false; issue: PcCommandIssue } {
  return { ok: false, issue: { kind: "conflict", reason, message, domain: "play" } };
}

const isAttempt = (action: PcDruidAction) => action.kind === "beastUse" ? action.actor === "form" : ![
  "companionHp", "spiritHp", "summonHp", "summons", "endSummons", "endWildfire", "leave", "endCalled", "calledHp",
].includes(action.kind);

type DruidPlan = Pick<Extract<PcCommandResult, { ok: true }>, "change"> | ReturnType<typeof refuse>;

/** Apply every debit to a local copy. A failed second price, form or target leaves all resources alone. */
export function planDruid(sheet: PcSheet, action: PcDruidAction, options: PcCommandOptions): DruidPlan {
  const { play, calculated, vitals, context } = sheet;
  const live = context.authority.kind === "live";
  if (context.authority.kind === "other-scope" || (live && !context.capabilities.liveActions)) {
    return refuse("This character is unavailable in the encounter.", "liveAuthority");
  }
  // A recipient can be any creature. No caster credentials or target sheet are needed for a local confirmation.
  if (action.kind === "receiveInnervate" || action.kind === "releaseInnervate") {
    if (action.confirmed !== true) return refuse("Confirm this Innervate casting.");
    const next = action.kind === "receiveInnervate"
      ? { ...play, innervate: gainInnervate(play, sheet.revisions.play + 1) }
      : releaseInnervate(play, action.at);
    return next ? { change: { play: next } } : refuse("This received slot is no longer available.");
  }
  const hide = wornGuardian(sheet.inventory.items, sheet.play.druid);
  const guardian = sheet.play.druid?.shape?.form === "guardian";
  if (["shape", "guardian", "fluidForm"].includes(action.kind) && activeWizardForm(sheet.build, play)) {
    return refuse("End Shape-Shifter before taking another Beast form.");
  }
  const druid = pcFormUser(sheet.build, !!hide || guardian);
  const usingForm = action.kind === "beastUse" && action.actor === "form" && !!play.druid?.shape;
  if (!druid || (druid.level < 2 && !(druid.fluid && ["fluidForm", "shifting", "leave", "recoverGear"].includes(action.kind))
    && action.kind !== "guardian" && !usingForm && !(guardian && action.kind === "leave"))) {
    return refuse("This action requires its feature or worn armor.");
  }
  const { circle, level, warcraft } = druid;
  if (isAttempt(action) && druidUnableToAct(sheet)) return refuse("This action needs a conscious, capable character.");
  const state: PcDruidPlay = { ...druidState(druid, play) };
  if (guardian && !usingForm && isAttempt(action)) return refuse("End Polymorph first.");
  if (state.shape?.form === "fluid" && !usingForm && isAttempt(action)) return refuse("Revert from Shapechanger first.");
  const spent = { ...play.spent };
  const pool = (id: PcPoolId | undefined) => calculated.pools.find(entry => entry.id === id);
  const move = (id: PcPoolId | undefined, amount: number) => {
    const counter = pool(id);
    if (!counter || amount > counter.current || -amount > counter.spent) return false;
    setPoolSpent(spent, counter, counter.spent + amount);
    return true;
  };
  const pay = (key: string, amount = 1) => move(druid.pool(key), amount);
  const spendSlot = (id: PcPoolId, min = 1, spellId?: PcSpellId) => {
    const slot = pool(id);
    if (!slot?.slotLevel || slot.slotLevel < min) return;
    if (id === INNERVATE_SLOT ? !spellId || !slot.slotFor?.includes(spellId) : slot.kind !== "slot" && slot.kind !== "pact") return;
    if (!move(id, 1)) return;
    return slot.slotLevel;
  };
  const create = (rank: number) => {
    const id = `slot:${rank}` as const;
    // A slot lost to a level change cannot consume the new one.
    if (spent[id]) spent[id] = Math.min(spent[id], pool(id)?.capacity ?? 0);
  };
  // Spell Recall considers slots spent to cast, never slot conversions or feature costs.
  let castSlot: PcPoolId | undefined;
  let innervate = play.innervate;
  const warcraftCast = (id: PcSpellId, slot: PcPoolId) => {
    const spell = calculated.spells.find(row => row.id === id);
    if (!warcraft || !spell?.prepared || !spell.eligible || spell.withSlot === false || !druidSpellSource(sheet.build, druid, spell)
      || (state.shape && level < 18) || !spendSlot(slot, spell.level, spell.id)) return;
    castSlot = slot;
    return druidWarcraftSpell(spell);
  };
  let tempHp = vitals.tempHp;
  let replacedTempHp = false;
  let formReaction = false;
  const grantTemp = (hp: number, keep?: true) => {
    if (keep && tempHp > 0) return;
    replacedTempHp = tempHp > 0 && hp > 0;
    tempHp = hp;
  };
  const unavailable = () => refuse("The Druid feature or its required uses are unavailable.", "resource");
  const noSlot = () => refuse("Choose an available spell slot of the required level.", "resource");
  const noShape = () => refuse("You need another use of Wild Shape.", "resource");

  switch (action.kind) {
    case "beastUse": {
      const used = spendBeastUse(state, action);
      if (!used) return unavailable();
      formReaction = used.reaction;
      break;
    }
    case "shifting": {
      const shifting = hardyShifting(sheet.build);
      if (!shifting || state.shape) return refuse("Shifting requires your Shifter traits and Hardy Transformation.");
      const die = action.beasthide;
      if (shifting.beasthide ? !die || !Number.isInteger(die) || die < 1 || die > 6 : die !== undefined) {
        return refuse("Only Beasthide requires a d6 result.");
      }
      if (!move(shifting.id, 1)) return refuse("Finish a Long Rest to regain Shifting.", "resource");
      grantTemp(shiftingHp(2 * calculated.proficiency + (die ?? 0), druid.fluid), action.keepTemp);
      break;
    }
    case "guardian": {
      if (!hide || hide.rowId !== action.rowId || !hide.rules?.feralGuardian) return refuse("Wear and attune the Hide of the Feral Guardian.");
      if (action.inventoryRevision !== sheet.revisions.inventory) return refuse("Your equipment has changed. Review the form.");
      if (state.shape && level < 18) return refuse("Leave Wild Shape before casting Polymorph.");
      const beast = options.druidBeasts?.get(action.beastId);
      const name = beast && guardianForm(beast, hide.rules.feralGuardian, calculated.level);
      if (!beast || !name) return refuse("Choose a form allowed by this armor and your level.");
      if (!move(guardianPool(hide, play).id, 1)) return refuse("This armor cannot cast Polymorph again until dawn.", "resource");
      state.guardian = { at: sheet.revisions.play + 1, beast: { ...beast, name } };
      setBeastUses(state, state.beastUses?.filter(row => row.form !== "guardian"));
      state.shape = { form: "guardian", guardianAt: state.guardian.at, worn: [hide.rowId] };
      grantTemp(shiftingHp(beast.hp, druid.fluid), action.keepTemp);
      break;
    }
    case "fluidForm": {
      const beast = options.druidBeasts?.get(action.beastId);
      if (!druid.fluid || !beast || !eligibleShapechanger(beast)) return refuse("Choose a Beast, Humanoid or Monstrosity of CR 10 or lower.");
      const drop = action.drop ?? [];
      if (new Set(drop).size !== drop.length || drop.some(id => state.dropped?.includes(id)
        || !sheet.inventory.items.some(row => row.rowId === id))) return refuse("Review your dropped equipment.");
      if (!move(druid.fluid, 1)) return refuse("Shapechanger needs a Long Rest.", "resource");
      if (drop.length) state.dropped = [...state.dropped ?? [], ...drop];
      state.fluid = { at: sheet.revisions.play + 1, beast };
      setBeastUses(state, state.beastUses?.filter(row => row.form !== "fluid"));
      state.shape = { form: "fluid", fluidAt: state.fluid.at, worn: [] };
      grantTemp(shiftingHp(beast.hp, druid.fluid), action.keepTemp);
      break;
    }
    case "learn": {
      // An earlier board use still identifies its Beast by this known position.
      if (live && action.replace !== undefined) return refuse("Replace a known form after the encounter.", "liveAuthority");
      const beast = options.druidBeasts?.get(action.beastId);
      if (!beast || !eligibleForm(druid, beast)) return refuse("Choose an eligible Beast available in this campaign.");
      if (!beast.handbook && !action.dmApproved) return refuse("Confirm the DM allows this form outside the handbook.");
      if (state.known.some(known => known.name === beast.name && known.source === beast.source)) return refuse("You already know that form.");
      if (action.replace === undefined) {
        if (state.known.length >= druid.knownLimit) return refuse("Replace one known form after a Long Rest.");
        state.known = [...state.known, beast];
      } else {
        if (!state.replace || !state.known[action.replace] || state.shape?.form === action.replace) return refuse("Choose one inactive form after a Long Rest.");
        state.known = state.known.map((old, index) => index === action.replace ? beast : old);
        setBeastUses(state, state.beastUses?.filter(row => row.form !== action.replace));
        delete state.replace;
      }
      break;
    }
    case "shape": {
      const { form, worn = [], drop = [], spell } = action;
      if (typeof form === "number" ? !state.known[form] || !eligibleForm(druid, state.known[form]) : !warcraft || circle !== "moon") {
        return refuse("Choose an eligible known form.");
      }
      const assigned = [...worn, ...drop];
      if (new Set(assigned).size !== assigned.length || assigned.some(id =>
        state.dropped?.includes(id) || !sheet.inventory.items.some(row => row.rowId === id))) return refuse("Review your worn and dropped gear.");
      if (spell) {
        const cast = warcraftCast(spell.spellId, spell.slot);
        if (cast !== "prowl" && cast !== "roar") return refuse("Choose a prepared shape-shifting spell and its slot.");
      } else if (!pay("wild-shape")) return noShape();
      state.shape = { form, worn };
      if (drop.length) state.dropped = [...state.dropped ?? [], ...drop];
      grantTemp(druidTempHp(druid), action.keepTemp);
      break;
    }
    case "leave":
      if (!state.shape) return refuse("You are already in your normal form.");
      if (guardian) tempHp = 0;
      delete state.shape;
      break;
    case "recoverGear":
      if (!state.dropped?.length || state.shape) return refuse("Return to your normal form to collect dropped equipment.");
      delete state.dropped;
      break;
    case "calledHp":
    case "endCalled": {
      const { called } = state;
      if (!called || (action.kind === "calledHp" && action.hp > calledHp(called))) return unavailable();
      if (action.kind === "calledHp" && action.hp) state.called = { ...called, hp: action.hp };
      else delete state.called;
      break;
    }
    case "companion": {
      const beast = options.druidBeasts?.get(action.beastId);
      if (!beast || !isBeast(beast) || beast.cr !== 0) return refuse("Choose an available CR 0 Beast.");
      if (state.shape && level < 18) return refuse("Wild Companion casts Find Familiar. Leave your form first.");
      if (!calculated.spells.some(spell => spell.druidGrant === "companion")) return refuse("Acquire the Wild Companion spell grant first.");
      if (action.slot) {
        if (!spendSlot(action.slot)) return noSlot();
        castSlot = action.slot;
      } else if (!pay("wild-shape")) return noShape();
      state.familiar = { beast, hp: druidSummonHp(druid, beast) };
      setBeastUses(state, state.beastUses?.filter(row => row.actor !== "familiar"));
      break;
    }
    case "dismiss":
    case "recall":
    case "release":
      if (!state.familiar) return unavailable();
      if (action.kind === "release") delete state.familiar;
      else state.familiar = { ...state.familiar, dismissed: action.kind === "dismiss" ? true : undefined };
      break;
    case "companionHp":
      if (!state.familiar || action.hp > druidSummonHp(druid, state.familiar.beast)) return unavailable();
      if (action.hp === 0) delete state.familiar;
      else state.familiar = { ...state.familiar, hp: action.hp };
      break;
    case "resurgence":
      if (level < 5 || pool(druid.shapes)?.current !== 0 || !pay("wild-shape", -1)) {
        return refuse("Wild Resurgence restores a use only at zero.");
      }
      if (!spendSlot(action.slot)) return noSlot();
      break;
    case "createSlot":
      if (level < 5 || state.resurgenceSlot || !pay("wild-resurgence")) return unavailable();
      if (!pay("wild-shape")) return noShape();
      create(1);
      state.resurgenceSlot = true;
      break;
    case "natureMagician":
      if (level < 20 || state.magicianSlot || !pay("nature-magician")) return unavailable();
      if (!pay("wild-shape", action.uses)) return noShape();
      state.magicianSlot = action.uses * 2;
      create(state.magicianSlot);
      break;
    case "restoreStep":
      if (circle !== "moon" || level < 10 || !pay("moonlight-step", -1)) return unavailable();
      if (!spendSlot(action.slot, 2)) return noSlot();
      break;
    case "starMap":
      if (circle !== "stars") return unavailable();
      state.starMap = { form: action.form, held: action.held };
      break;
    case "wildfire":
      if (circle !== "wildfire" || !pay("wild-shape")) return unavailable();
      state.spiritHp = wildfireHp(level);
      break;
    case "spiritHp":
    case "endWildfire":
      if (!state.spiritHp || (action.kind === "spiritHp" && action.hp > wildfireHp(level))) return unavailable();
      if (!("hp" in action) || !action.hp) delete state.spiritHp;
      else state.spiritHp = action.hp;
      break;
    case "summons": {
      if (circle !== "shepherd" || level < 14 || !druidUnableToAct(sheet) || !pay("faithful-summons")) return unavailable();
      const beasts = action.beasts.map(id => options.druidBeasts?.get(id));
      if (beasts.length !== 4 || !beasts.every((beast): beast is PcDruidBeast => !!beast && isBeast(beast) && beast.cr <= 2)) return refuse("Choose four Beasts of CR 2 or lower.");
      state.summons = beasts.map(beast => ({ beast, hp: druidSummonHp(druid, beast) }));
      setBeastUses(state, state.beastUses?.filter(row => typeof row.actor !== "number"));
      break;
    }
    case "summonHp": {
      const summon = state.summons?.[action.index];
      if (!summon || !state.summons || !summon.hp || action.hp > druidSummonHp(druid, summon.beast)) return unavailable();
      state.summons = state.summons.map((old, index) => index === action.index ? { ...summon, hp: action.hp } : old);
      break;
    }
    case "endSummons":
      if (!state.summons) return unavailable();
      delete state.summons;
      break;
    case "innervate":
      if (level < 9 || warcraftCast(action.spellId, action.slot) !== "innervate") return unavailable();
      if (action.self) innervate = gainInnervate(play, sheet.revisions.play + 1, druid.entry.id);
      if (pool(druid.shapes)?.spent) pay("wild-shape", -1);
      break;
  }

  // Accepting a grant at the same value still replaces the live source and must be reversible on the board.
  const tempChange = tempHp !== vitals.tempHp || replacedTempHp;
  const reaction = live && formReaction;
  if (reaction && context.authority.kind === "live" && context.authority.combat.reactionSpent) return refuse("Your reaction is already spent.");
  const board = live && (tempChange || reaction);
  if (board && !options.druidLive) return refuse("Apply this action from the live encounter.", "liveAuthority");
  return {
    change: {
      play: { ...play, spent, druid: state, ...(innervate && { innervate }), ...(!live && tempChange ? { tempHp } : {}) },
      ...(castSlot ? { castSlot } : (action.kind === "guardian" || action.kind === "companion") && { castsSpell: true as const }),
      ...(replacedTempHp ? { replacedTempHp: true } : {}),
      ...(board ? { druidVitals: { ...(tempChange ? { tempHp } : {}), ...(reaction ? { reaction: true as const } : {}) } } : {}),
    },
  };
}

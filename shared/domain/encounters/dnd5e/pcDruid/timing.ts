import type { PcDruidAction, PcDruidClock, PcDruidPlay } from "shared/DTO/pcSheets/druid.js";
import type { PcPlayState } from "shared/DTO/pcSheets/types.js";
import { endGuardian } from "./guardian.js";
import { startBeastTurn } from "./beastUses.js";
import { advanceDruidStrikes } from "./warcraft.js";

type Effect = PcDruidClock["effect"];

function ordinaryShape(state: PcDruidPlay) {
  return state.shape?.form === "guardian" ? state.covered : state.shape;
}

function active(state: PcDruidPlay, effect: Effect) {
  switch (effect) {
    case "shape": return ordinaryShape(state);
    case "guardian": return state.shape?.form === "guardian";
    case "prowl": return ordinaryShape(state)?.spell === "prowl";
    case "tree": return state.tree;
    case "sanctuary": return state.sanctuary;
    case "sea": return state.sea;
    case "stars": return state.constellation;
    case "totem": return state.totem;
    case "spores": return state.symbiosis;
    case "cube": return state.symbiosis === "cube";
    case "zombie": return state.zombies;
    case "wildfire": return state.spiritHp;
    case "summons": return !state.summonsExpired && state.summons;
    case "call": return state.call;
  }
}

export function retainDruidClocks(state: PcDruidPlay) {
  if (!state.clocks) return;
  const clocks = state.clocks.filter(clock => active(state, clock.effect));
  if (!clocks.length) delete state.clocks;
  else state.clocks = clocks;
}

/** Replacing one effect starts just that duration again. A spreading cube and its Halo run together. */
export function startDruidClocks(state: PcDruidPlay, action: PcDruidAction, round?: number) {
  retainDruidClocks(state);
  const start = (effect: Effect, rounds: number) => {
    if (!active(state, effect)) return;
    const clocks = state.clocks?.filter(row => effect === "zombie" || row.effect !== effect) ?? [];
    state.clocks = [...clocks, { effect, rounds, ...(round !== undefined && { countedRound: round }) }];
  };
  switch (action.kind) {
    case "shape":
    case "fluidForm":
      if (state.shape) start("shape", state.shape.hours * 600);
      if (state.shape?.spell === "prowl") start("prowl", 10);
      break;
    case "guardian": start("guardian", 600); break;
    case "tree": start("tree", 10); break;
    case "sanctuary": start("sanctuary", 10); break;
    case "sea": start("sea", 100); break;
    case "stars": start("stars", 100); break;
    case "totem": start("totem", 10); break;
    case "symbiosis": start("spores", 100); break;
    case "spread": start("cube", 10); break;
    case "infest": start("zombie", 600); break;
    case "loseZombie": {
      const index = state.clocks?.findIndex(row => row.effect === "zombie") ?? -1;
      if (index >= 0) state.clocks = state.clocks?.filter((_, i) => i !== index);
      break;
    }
    case "wildfire": start("wildfire", 600); break;
    case "summons": start("summons", 600); break;
  }
}

function expire(state: PcDruidPlay, effect: Effect) {
  const key = state.shape?.form === "guardian" ? "covered" : "shape";
  switch (effect) {
    case "shape": delete state[key]; break;
    case "guardian": endGuardian(state); break;
    case "prowl": if (state[key]?.spell === "prowl") state[key] = { ...state[key], spell: undefined }; break;
    case "tree": delete state.tree; break;
    case "sanctuary": delete state.sanctuary; break;
    case "sea": delete state.sea; break;
    case "stars": delete state.constellation; break;
    case "totem": delete state.totem; break;
    case "spores": delete state.symbiosis; break;
    case "cube": if (state.symbiosis === "cube") state.symbiosis = "halo"; break;
    case "zombie": if (state.zombies && --state.zombies === 0) delete state.zombies; break;
    case "wildfire": delete state.spiritHp; break;
    case "summons": state.summonsExpired = true; break;
    case "call": delete state.call; break;
  }
}

export function healingChangesOnTurn({ call }: PcDruidPlay) {
  return call && (call.healedThisTurn || call.treeHealing || call.sickleHealing
    || call.kind === "regrowth" && call.restored === undefined);
}

function refreshDruidTurn(state: PcDruidPlay) {
  startBeastTurn(state, "form");
  if (state.call && healingChangesOnTurn(state)) {
    const call = { ...state.call };
    state.call = call;
    if (call.kind === "regrowth") call.restored ??= 0;
    delete call.healedThisTurn;
    delete call.treeHealing;
    delete call.sickleHealing;
  }
  delete state.resurgenceUsed;
  delete state.primalStrike;
}

/** A missed turn spends durations without granting the owner any new uses or healing. */
export function advanceDruidTurn(state: PcDruidPlay, own: boolean | "missed", rounds: number, round?: number) {
  advanceDruidStrikes(state, !!own, rounds);
  delete state.step;
  delete state.lunar;
  if (!own) return;
  if (own !== "missed") refreshDruidTurn(state);
  if (state.shape?.spell === "roar") state.shape = { ...state.shape, spell: undefined };
  if (!rounds || !state.clocks) return;
  state.clocks = state.clocks.flatMap((clock): PcDruidClock[] => {
    if (round !== undefined && clock.countedRound === round) return [clock];
    const left = clock.rounds - rounds;
    if (left <= 0) {
      expire(state, clock.effect);
      return [];
    }
    if (clock.effect === "shape") {
      const key = state.shape?.form === "guardian" ? "covered" : "shape";
      if (state[key]) state[key] = { ...state[key], hours: Math.ceil(left / 600) };
    }
    return [{ effect: clock.effect, rounds: left, ...(round !== undefined && { countedRound: round }) }];
  });
  retainDruidClocks(state);
}

/** Binding in round five is not five rounds of elapsed time. End and Reset forget this board's anchor. */
export function enterDruidRound(play: PcPlayState, round?: number) {
  const state = play.druid;
  if (!state) return play;
  const release = round === undefined && (state.buried || state.shape?.boardLink !== undefined || state.call?.boardLink !== undefined);
  if (!release && !state.clocks?.some(clock => clock.countedRound !== round)) return play;
  const druid = { ...state };
  if (state.clocks) druid.clocks = state.clocks.map(({ effect, rounds }) => ({ effect, rounds, ...(round !== undefined && { countedRound: round }) }));
  if (round === undefined) {
    delete druid.buried;
    if (state.shape?.boardLink !== undefined) druid.shape = { ...state.shape, boardLink: undefined };
    if (state.call?.boardLink !== undefined) druid.call = { ...state.call, boardLink: undefined };
  }
  return { ...play, druid };
}

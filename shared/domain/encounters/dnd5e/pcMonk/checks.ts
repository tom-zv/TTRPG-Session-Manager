import type { PcCalculatedModifier } from "shared/DTO/pcSheets/types.js";
import { dice, linkedFocus, option, type MonkKit, type MonkOption, type MonkUse } from "./kit.js";
import { monkConcentration } from "./state.js";

/** Gaseous Form gives Advantage on physical saves. Exhaustion applies to every D20 Test. */
export function monkSaveRoll(kit: MonkKit, ability: string, save: PcCalculatedModifier) {
  const advantage = !!kit.effect("mistStance") && ["str", "dex", "con"].includes(ability);
  const plus = (typeof save.total === "number" ? save.total : save.derived) - 2 * kit.sheet.vitals.exhaustion;
  return { ...dice(20, advantage ? 2 : 1, plus, advantage ? "Saving throw with Advantage" : "Saving throw"), advantage };
}

export function addConcentrationSave(kit: MonkKit) {
  const held = kit.state.effects.find(monkConcentration);
  const saves = held?.concentrationSaves;
  if (!held || !saves?.length) return;
  const [dc, ...others] = saves;
  const roll = monkSaveRoll(kit, "con", kit.sheet.calculated.saves.con);
  const name = held.label.split(" · ")[0];
  const text = `${name} · Constitution DC ${dc}.`;
  const survivor = kit.has("disciplined") && linkedFocus(kit, "disciplined");
  const canReroll = survivor && (survivor.unlimited || survivor.current > 0);
  const success = ({ state, say }: MonkUse) => {
    state.effects = state.effects.map(row => {
      if (row.key !== held.key) return row;
      const next = { ...row };
      delete next.failedSave;
      if (others.length) next.concentrationSaves = others;
      else delete next.concentrationSaves;
      return next;
    });
    say("Concentration maintained." + (others.length ? ` Next save DC ${others[0]}.` : ""));
  };
  const failure = ({ end, say }: MonkUse) => { end(held.key); say(name + " ended."); };
  const options: MonkOption[] = [];
  if (held.failedSave === undefined) options.push(option("roll", "Roll Constitution save", text, {
    roll, use: use => {
      if (use.roll >= dc) return success(use);
      if (!canReroll) return failure(use);
      use.state.effects = use.state.effects.map(row => row.key === held.key ? { ...row, failedSave: use.roll } : row);
      use.say("Failed. Reroll with Disciplined Survivor or accept the failure.");
    },
  }));
  if (survivor) options.push(option("reroll", "Disciplined Survivor", text + " After a failed save, use the new result.", {
    focus: 1, roll, use: use => use.roll >= dc ? success(use) : failure(use),
  }));
  options.push(option("success", "Saved at the table", text + " Keep concentrating.", { use: success }),
    option("failure", held.failedSave === undefined ? "Failed at the table" : "Accept failure", text + " End this spell.", { use: failure }));
  const status = held.failedSave !== undefined ? `Failed with ${held.failedSave}. ` : "";
  kit.add(held.grant, "Defense", "Concentration", status + (saves.length > 1 ? `${saves.length} saves left` : "After taking damage"),
    options, "concentration");
}

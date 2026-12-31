import type { PaladinAction } from "shared/DTO/pcSheets/paladin.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { paladinChoice } from "./choices.js";
import { inscribe } from "./deathKnight.js";
import { currentPaladinState } from "./state.js";
import { steedAction } from "./steed.js";
import { paladinOf } from "./traits.js";
import { refuse, type PaladinPayments, type PaladinPlan, type PaladinUse } from "./use.js";

export function planPaladin(sheet: PcSheet, action: PaladinAction, payments: PaladinPayments): PaladinPlan {
  const paladin = paladinOf(sheet.build);
  if (!paladin || !Object.keys(paladin.traits).length) return refuse("No revised Paladin features are available.");
  if (sheet.context.authority.kind === "other-scope") return refuse("Open the encounter that controls this character.", "liveAuthority");
  if (sheet.context.authority.kind === "live" && !sheet.context.capabilities.liveActions) return refuse("This combatant cannot act.", "capability");
  const state = { ...currentPaladinState(sheet.play, paladin) };
  const context: PaladinUse = { sheet, paladin, state, ...payments };
  switch (action.kind) {
    case "prepare": case "mastery": case "blessed": case "arcane": return paladinChoice(context, action);
    case "inscribe": return inscribe(context, action);
    case "summon": case "steedHp": case "steedCounter": case "riderDied": return steedAction(context, action);
    case "element":
      if (!paladin.traits.shielding) return refuse("Aura of Elemental Shielding is unavailable at this Paladin level or with this oath.");
      state.element = action.element;
      return { change: { play: { ...sheet.play, paladin: state } } };
  }
}

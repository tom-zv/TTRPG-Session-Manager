import type { PaladinAction } from "shared/DTO/pcSheets/paladin.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { ebonCasting } from "./ebonCasting.js";
import { runicMastery } from "./runicMastery.js";
import { deathKnightAction } from "./deathKnight.js";
import { infusion, layOnHands } from "./healing.js";
import { healBySpell } from "./healingSpells.js";
import { restoreBySpell } from "./restoration.js";
import { warcraftAction } from "./warcraft.js";
import { endPaladinTurn, startPaladinTurn } from "./clock.js";
import { currentPaladinState } from "./state.js";
import { paladinOf } from "./traits.js";
import { steedAction } from "./steed.js";
import { divineFavor, strike } from "./strike.js";
import { castSpellAura } from "./spellAuras.js";
import { channelAction } from "./channel.js";
import { capstoneAction } from "./capstone.js";
import { triggerAction } from "./reactions.js";
import { paladinChoice } from "./choices.js";
import { usesChannel } from "./devout.js";
import { attackTrigger, weaponAttack } from "./attack.js";
import { refuse, use, type PaladinPayments, type PaladinPlan, type PaladinUse } from "./use.js";

export function planPaladin(sheet: PcSheet, action: PaladinAction, payments: PaladinPayments): PaladinPlan {
  const paladin = paladinOf(sheet.build);
  if (!paladin || !Object.keys(paladin.traits).length) return refuse("No revised Paladin features are available.");
  if (sheet.context.authority.kind === "other-scope") return refuse("Open the encounter that controls this character.", "liveAuthority");
  if (sheet.context.authority.kind === "live" && !sheet.context.capabilities.liveActions) return refuse("This combatant cannot act.", "capability");
  const state = { ...currentPaladinState(sheet.play, paladin) };
  if (action.devout && !usesChannel(action)) return refuse("The amulet only pays for Channel Divinity.");
  const context: PaladinUse = { sheet, paladin, state, ...payments, devout: action.devout };
  switch (action.kind) {
    case "ebonSpell": case "curseSave": case "vampiricHeal": return ebonCasting(context, action);
    case "restoreMastery": case "frostMastery": case "undeadSpirit": case "spiritAttack": case "spiritHp": case "spiritDodge":
      return runicMastery(context, action);
    case "deathCoil": case "wield": case "inscribe": case "blood": case "restBlood": return deathKnightAction(context, action);
    case "spellHeal": case "vitality": return healBySpell(context, action);
    case "restore": return restoreBySpell(context, action);
    case "consecrate": case "consecration": case "divineShield": case "guidedPrayer": return warcraftAction(context, action);
    case "attack": return weaponAttack(context, action);
    case "grappleDamage": case "removeMark": return attackTrigger(context, action);
    case "prepare": case "mastery": case "blessed": case "arcane": return paladinChoice(context, action);
    case "reaction": case "sentinel": case "spirit": case "scornful":
      return triggerAction(context, action);
    case "capstone": case "swift": case "legendHit": case "banish": case "shadow": case "emissary":
      return capstoneAction(context, action);
    case "group": case "resolve": case "sacredWeapon": case "vow": case "transfer":
    case "athlete": case "peace": case "guided": case "tide":
      return channelAction(context, action);
    case "strike": return strike(context, action);
    case "favor": return divineFavor(context, action.cast);
    case "spellAura": return castSpellAura(context, action.cast, action.swift);
    case "focusSave": {
      const spell = state.spells?.find(row => row.focus);
      const dc = spell?.saves?.[0];
      if (!spell?.saves || !dc) return refuse("No concentration save is pending.");
      const held = action.total >= dc;
      const saves = spell.saves.slice(1);
      state.spells = held ? state.spells!.map(row => row === spell ? { ...spell, saves } : row)
        : state.spells!.filter(row => row !== spell);
      return use(context, { rule: "casting", title: spell.name,
        lines: [`Constitution ${action.total} vs DC ${dc} · Concentration ${held ? "maintained" : "lost"}`] });
    }
    case "endSpell": {
      if (!state.spells?.[action.index]) return refuse("That spell is no longer active.");
      state.spells = state.spells.filter((_, index) => index !== action.index);
      delete state.last;
      return { change: { play: { ...sheet.play, paladin: state } } };
    }
    case "summon": case "mount": case "steedHp": case "steedCounter": case "steedFall": case "riderDied":
    case "bond": case "steedAction": case "touch": case "step": case "glare": case "ghostlyStride":
      return steedAction(context, action);
    case "hands": return layOnHands(context, action);
    case "infusion": return infusion(context, action.radiant);
    case "element":
      state.element = action.element;
      return use(context, { rule: "shielding", oncePerTurn: true, lines: [`Turn start · resist ${action.element} while the aura is active`] });
    case "protection":
      if (action.from) state.protection = action.from;
      else delete state.protection;
      return use(context, {
        rule: "protection",
        lines: [action.from ? `Using ${action.from.name}'s +${action.from.bonus} saves aura` : "Using your own Aura of Protection"],
      });
    case "turn": {
      if (action.step === "end" && (!state.turn || state.offTurn)) return refuse("Start your turn first.");
      const authority = sheet.context.authority;
      const live = authority.kind === "live";
      if (action.step === "stop") {
        delete state.turn;
        delete state.slotCast;
        delete state.slotRevision;
        delete state.offTurn;
        delete state.attacks;
        delete state.hit;
        delete state.thisTurn;
        state.turnRevision = sheet.revisions.play + 1;
      } else if (action.step === "end") {
        if (live) state.offTurn = true;
        else {
          endPaladinTurn(state);
          delete state.slotCast;
          delete state.slotRevision;
        }
      } else if (live) {
        if (state.turn) return refuse("Advance the turn on the encounter board.", "liveAuthority");
        // Attacks already recorded this turn took its action. The board clears them when a turn starts.
        state.turn = state.attacks?.count ? { action: "Attack" } : {};
        state.turnRevision = sheet.revisions.play + 1;
        if (authority.combat.ownTurn === false) state.offTurn = true;
      } else {
        state.turn = {};
        startPaladinTurn(state, sheet.revisions.play + 1);
        if (state.effects?.elder && paladin.traits.elder && sheet.vitals.currentHp < sheet.vitals.maxHp) {
          const hp = Math.min(10, sheet.vitals.maxHp - sheet.vitals.currentHp);
          return use(context, { rule: "elder", timing: "other", title: "Regeneration",
            lines: [`Regain ${hp} HP`], currentHp: sheet.vitals.currentHp + hp });
        }
      }
      return { change: { play: { ...sheet.play, paladin: state } } };
    }
    case "end": {
      if (!state.effects?.[action.effect]) return refuse("That effect is no longer active.");
      state.effects = { ...state.effects };
      delete state.effects[action.effect];
      delete state.last;
      return { change: { play: { ...sheet.play, paladin: state } } };
    }
    case "sense":
      return use(context, {
        rule: "sense", cost: { pool: "sense" }, effect: { rounds: 100 },
        lines: ["60 ft. · 10 minutes or until Incapacitated", "Locate Celestials, Fiends, Undead, and consecrated or desecrated places and objects."],
      });
    case "beacon": {
      const name = action.ally.name.trim();
      if (action.ally.feet > 60) return refuse("Choose an ally within 60 ft.");
      return use(context, { rule: "beacon", cost: { pool: "beacon" }, effect: { rounds: 10, targets: [name] },
        lines: [`${name} · 1 minute · Half the HP you restore to others by spell or Lay on Hands`] });
    }
  }
}

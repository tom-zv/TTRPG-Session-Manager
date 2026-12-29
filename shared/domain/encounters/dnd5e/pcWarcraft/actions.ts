import type { PcBuild, PcRest, PcSheet } from "shared/DTO/pcSheets/types.js";
import type { WarcraftAction, WarcraftRenown } from "shared/DTO/pcSheets/warcraft.js";
import { payForWriting } from "../pcWizard/writing.js";
import { insufficient, unavailable, type WizardPlan } from "../pcWizard/state.js";
import { hasRenownClass, warcraftSetting } from "./identity.js";
import { graduate, trainingChoices } from "./training.js";
import { canReceiveCharm, endsWithCharm, renown } from "./renown.js";
import { mageAction } from "./mageDamage.js";
import { kirinArcana } from "./arcana.js";

export const trainsWithFaction = (action: WarcraftAction) => action.kind === "train";

export function warcraftAction(sheet: PcSheet, action: WarcraftAction, rollDie?: (sides: number) => number): WizardPlan {
  if (action.kind === "mage") return mageAction(sheet, action.action, rollDie);
  const { build, play } = sheet;
  const state = play.warcraftRenown ?? {};
  const changed = (fields: Partial<WarcraftRenown>, next = play, update?: PcBuild): WizardPlan => ({
    change: { play: { ...next, warcraftRenown: { ...state, ...fields } }, ...(update && update !== build && { build: update }) },
  });
  const unavailableNow = () => unavailable("That benefit isn't available at your current standing.");
  if (action.kind === "enable" || action.kind === "disable") {
    if (!hasRenownClass(build) || warcraftSetting(build) || (action.kind === "enable") === !!state.optedIn) return unavailableNow();
    return changed({ optedIn: action.kind === "enable" ? true : undefined });
  }
  if (!warcraftSetting(build, play)) return unavailableNow();
  const kirin = renown(build, play, "kirin");
  const cenarion = renown(build, play, "cenarion");
  const favor = (title: string, extra?: Partial<WarcraftRenown>, next = play) => kirin.remaining
    ? changed({ ...extra, favors: kirin.used + 1, recentFavors: [title, ...state.recentFavors ?? []].slice(0, 8) }, next)
    : insufficient("No Kirin Tor favors remain at this Renown Score.");
  switch (action.kind) {
    case "score": {
      const standing = renown(build, play, action.faction);
      if (!standing.enabled || action.score === standing.score) return unavailableNow();
      return changed({ [action.faction]: action.score - standing.base,
        ...(action.faction === "earthen" && action.score < 10 && { earthenCharm: undefined }) });
    }
    case "establish":
    case "move":
      if (!kirin.enabled || (action.kind === "establish") === !!state.dalaran) return unavailableNow();
      return changed({ dalaran: action.kind === "establish" ? true : undefined });
    case "enroll": {
      const { faction, name, subject } = action.course;
      if (!sheet.context.capabilities.editBuild || !renown(build, play, faction).tier
        || !trainingChoices(faction, build, state).some(course => course.name === name && course.subject === subject)) return unavailableNow();
      const fields = { courses: [...state.courses ?? [], { ...action.course, days: 0 }] };
      return faction === "kirin" ? favor("Training · " + name, fields) : changed(fields);
    }
    case "train": {
      const course = state.courses?.[action.index];
      if (!course || !sheet.context.capabilities.editBuild || !action.fullDays || action.days < 1 || course.days + action.days > 30) {
        return unavailable("Count up to 30 days with at least eight consecutive hours of training each.");
      }
      const days = course.days + action.days;
      const courses = state.courses?.map(held => held === course ? { ...held, days } : held);
      return changed({ courses }, play, days === 30 ? graduate(build, course) : undefined);
    }
    case "service": {
      const service = kirin.services.find(row => row.service === action.service);
      return service ? favor(service.title) : unavailableNow();
    }
    case "item":
    case "spell": {
      if (action.kind === "item" ? !kirinArcana(kirin.tier).includes(action.item) : action.rank > kirin.spellLevel || !action.name.trim()) return unavailableNow();
      // The table confirms the usual price, including any underlying item or spell components.
      const paid = payForWriting(play, action.price / 2, action.payment);
      if (!paid) return insufficient("You don't have enough coin for this favor.");
      const label = action.kind === "spell" ? action.name.trim() + (action.rank ? " · Level " + action.rank : " · Cantrip") : action.item;
      return favor(label + " · " + (action.price / 2) + " GP", undefined, paid);
    }
    case "mount": {
      if (cenarion.tier < 4 || state.mount) return unavailableNow();
      const paid = payForWriting(play, 2_000, action.payment);
      return paid ? changed({ mount: true }, paid) : insufficient("A Cenarion war hippogryph costs 2,000 GP.");
    }
    case "endEarthenCharm":
      return state.earthenCharm ? changed({ earthenCharm: undefined }) : unavailableNow();
    case "summonElemental":
      if (!state.earthenCharm || !canReceiveCharm(build, play, "earthen")) return unavailableNow();
      return { change: {
        castsSpell: true,
        play: { ...play, warcraftRenown: { ...state, earthenCharm: state.earthenCharm - 1 || undefined } },
      } };
    case "restoration": {
      const cost = action.spell === "greater" ? 2 : 1;
      if (!state.charm || state.charm < cost || (action.exhaustion && action.conditionId)) return unavailableNow();
      const persistent = sheet.context.authority.kind === "persistent";
      let next = play;
      if (action.exhaustion) {
        if (!persistent || action.spell !== "greater" || !play.exhaustion || play.wizards?.some(row => (row.future ?? 0) >= play.exhaustion)) return unavailableNow();
        next = { ...play, exhaustion: play.exhaustion - 1 };
      }
      if (action.conditionId) {
        const held = play.conditions.find(row => row.id === action.conditionId);
        if (!persistent || !held || !endsWithCharm[action.spell].some(name => name.toLowerCase() === held.name.trim().toLowerCase())) return unavailableNow();
        next = { ...play, conditions: play.conditions.filter(row => row !== held) };
      }
      return { change: {
        castsSpell: true,
        play: { ...next, warcraftRenown: { ...state, charm: state.charm - cost || undefined, lastRestoration: action.spell } },
      } };
    }
  }
}

/** WoW p. 126. A sanctuary replaces only its own Charm, never adding charges. */
export function sanctuaryRest(sheet: PcSheet, rest: PcRest, result: WizardPlan): WizardPlan {
  if ("ok" in result || rest.kind !== "long" || !rest.completed || !(rest.cenarionSanctuary || rest.earthenSanctuary)) return result;
  if (rest.cenarionSanctuary && rest.earthenSanctuary) return unavailable("Choose one sanctuary for this rest.");
  const faction = rest.earthenSanctuary ? "earthen" : "cenarion";
  if (!canReceiveCharm(sheet.build, sheet.play, faction)) return unavailable("A sanctuary Charm requires Renown 10 or higher with its faction.");
  const next = result.change.play ?? sheet.play;
  const charm = rest.earthenSanctuary ? { earthenCharm: 3 } : { charm: 3, lastRestoration: undefined };
  return { ...result, change: { ...result.change, play: { ...next, warcraftRenown: { ...next.warcraftRenown, ...charm } } } };
}

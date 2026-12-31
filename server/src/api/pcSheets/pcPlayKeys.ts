import type { ArtificerCompanion, ArtificerState } from "shared/DTO/pcSheets/artificer.js";
import type { PcDruidPlay } from "shared/DTO/pcSheets/druid.js";
import type { PcPlayState } from "shared/DTO/pcSheets/types.js";
import type { WizardForm, WizardState, WizardVolume } from "shared/DTO/pcSheets/wizard.js";

type Keys<T> = Record<keyof Required<T>, true>;

const play: Keys<PcPlayState> = {
  cauldron: true, startingGear: true, artificer: true, druid: true, innervate: true, version: true, paladin: true, primalBeast: true,
  beastOnReset: true, bondedBeast: true, drake: true, drakeOnReset: true, retiredDrakeUses: true, beastMastery: true,
  beastSpellSpent: true, monk: true, xp: true, inspired: true, tempHp: true, conditions: true, exhaustion: true, preparedSpellIds: true,
  releasedPreparations: true, wizards: true, warcraftRenown: true, mageCast: true, mage: true, spellRecall: true, spent: true,
  createdSlots: true, offers: true, coins: true, grantedLevel: true,
};

const druid: Keys<PcDruidPlay> = {
  classId: true, known: true, replace: true, shape: true, called: true, beastUses: true, fluid: true, guardian: true, dropped: true,
  familiar: true, resurgenceSlot: true, magicianSlot: true, starMap: true, omen: true, spiritHp: true, summons: true,
};

const wizard: Keys<WizardState> = {
  classId: true, grimoire: true, volumes: true, backup: true, missing: true, scrolls: true, prepare: true, cantrip: true, mastery: true,
  scrivener: true, scroll: true, awaken: true, portent: true, overchannel: true, surges: true, future: true, lost: true, form: true,
  stoneReady: true, lentStone: true, crumbled: true,
};
const volume: Keys<WizardVolume> = { rowId: true, spells: true, sealed: true, usedTongue: true };
const wizardForm: Keys<WizardForm> = { beast: true, at: true, ended: true };

const artificer: Keys<ArtificerState> = {
  classId: true, rest: true, made: true, exchanged: true, cleared: true, drainedSlot: true, stored: true, storedToday: true,
  cantripChanged: true, armor: true, modelChanged: true, armorAbility: true, firearm: true, carved: true, maps: true, mapped: true,
  companions: true, builtDefender: true, refueled: true, toolForms: true, toolUses: true, project: true,
};
const companion: Keys<ArtificerCompanion> = {
  kind: true, hp: true, hitDiceSpent: true, repairs: true, modifications: true, spellLevel: true, size: true, carried: true,
};

function pick<T extends object>(value: T, keys: Keys<T>): T {
  return Object.fromEntries(Object.entries(value).filter(([key]) => Object.hasOwn(keys, key))) as T;
}

/** What the sheet no longer keeps is dropped here, on every read. */
export function keepPcPlayKeys(stored: PcPlayState): PcPlayState {
  const kept = pick(stored, play);
  if (kept.druid) kept.druid = pick(kept.druid, druid);
  if (kept.artificer) {
    kept.artificer = pick(kept.artificer, artificer);
    kept.artificer.companions = kept.artificer.companions?.map(row => pick(row, companion));
  }
  kept.wizards = kept.wizards?.map(stored => {
    const state = pick(stored, wizard);
    if (state.volumes) state.volumes = state.volumes.map(row => pick(row, volume));
    if (state.form) state.form = pick(state.form, wizardForm);
    return state;
  });
  return kept;
}

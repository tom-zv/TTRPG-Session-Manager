import { PartialEntityHandlerMap } from "../types.js";
import { applyDamage, DnD5eEntityState, isStable } from "../../entity.js";
import { fullHpNow } from "../../combat/hitPointsNow.js";

/**
 * Assign current HP. Recovering from 0 HP clears the death-save counters.
 */
export function assignCurrentHp(entity: DnD5eEntityState, hp: number): void {
  if (entity.currentHp === 0 && hp > 0) {
    delete entity.stable;
    entity.deathSaveSuccesses = 0;
    entity.deathSaveFailures = 0;
  }
  entity.currentHp = hp;
}

// TODO add stat logging
export const hpHandlers = {
  damage(_s, entity, event){
    // A positive hit counts even when temporary HP absorbs all of it. The table
    // still records any failures, critical hit or instant death separately.
    if (event.values.amount > 0 && isStable(entity)) {
      delete entity.stable;
      entity.deathSaveSuccesses = 0;
      entity.deathSaveFailures = 0;
    }
    Object.assign(entity, applyDamage(entity, event.values.amount));
  },

  /**
   * Heal an entity up to their maximum HP
   */
  heal(state, entity, event){
    assignCurrentHp(entity, Math.min(fullHpNow(entity, state.effects), entity.currentHp + event.values.amount));
  },

  /**
   * Set both current and its own maximum HP to the specified value
   */
  setHp(_s, entity, event){
    assignCurrentHp(entity, event.values.hp);
    entity.maxHp = event.values.hp;
  },

  /**
   * Set current HP directly. It stays within the maximum in use, which only its own event changes.
   */
  setCurrentHp(state, entity, event){
    assignCurrentHp(entity, Math.min(fullHpNow(entity, state.effects), Math.max(0, event.values.hp)));
  },

  /**
   * Set a creature's own maximum in a fight. Current HP is only cut to what is then the maximum, never filled.
   */
  setMaxHp(state, entity, event){
    entity.maxHp = event.values.hp;
    entity.currentHp = Math.min(entity.currentHp, fullHpNow(entity, state.effects));
  },

  /**
   * Set an entity's temporary HP to exactly this value; 0 clears it.
   * Whether a new source replaces an existing one is the GM's call, not enforced here.
   */
  setTempHp(_s, entity, event){
    entity.tempHp = event.values.tempHp;
  }
} satisfies PartialEntityHandlerMap;

import { QueryClient } from "@tanstack/react-query";
import { current } from "immer";
import { hasRoster } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { applyCombatRestore } from "shared/domain/encounters/dnd5e/events/modules/global.js";
import { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { ENCOUNTER_KEYS } from "../../api/dnd5e/encounters/query/keys.js";
import { DnD5eEventProcessor } from "shared/domain/encounters/dnd5e/events/EventProcessor.js";
import { LocalStateManager } from "../LocalStateManager.js";

/**
 * D&D 5e specific implementation of LocalStateManager
 * Provides the event processor and query keys for D&D 5e encounters
 */
export class DnD5eLocalStateManager extends LocalStateManager<
  DnD5eEncounterState,
  DnD5eEncounterEvent
> {
  constructor(queryClient: QueryClient) {
    super(
      queryClient,
      {
        applyEvent(state, event) {
          // Roster transitions clone their inputs. Give them the plain snapshot including
          // earlier events in this operation, since structuredClone rejects Immer proxies.
          switch (event.type) {
            case "restoreCombat":
              return applyCombatRestore(state, event, current(state));
            case "effectChange": case "setConditions": case "seedPcVitals": {
              const board = structuredClone(current(state));
              DnD5eEventProcessor.applyEvent(board, event);
              Object.assign(state, board);
              return;
            }
            case "rosterChange":
            case "addEntity": case "removeEntity": case "moveToGrave": case "restoreFromGrave":
            case "setHidden": case "setInitiative": {
              const snapshot = current(state);
              const board = { ...snapshot };
              DnD5eEventProcessor.applyEvent(board, event);
              if (board.entityStates !== snapshot.entityStates) Object.assign(state, board);
              return;
            }
            case "startCombat": case "nextTurn": case "resetEncounter": {
              // Keep untouched members drafted for later hits. Only legacy boards need cloning.
              if (hasRoster(state)) return DnD5eEventProcessor.applyEvent(state, event);
              const board = structuredClone(current(state));
              DnD5eEventProcessor.applyEvent(board, event);
              Object.assign(state, board);
              if (!("secondaryPcIds" in board)) delete state.secondaryPcIds;
              return;
            }
            default:
              DnD5eEventProcessor.applyEvent(state, event);
          }
        },
      },
      ENCOUNTER_KEYS
    );
  }
}

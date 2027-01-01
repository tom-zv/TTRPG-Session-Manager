import { encounterEvent } from "shared/sockets/encounters/types.js";
import { EncounterRequest } from "shared/sockets/encounters/types.js";
import { UserDB } from "src/api/users/types.js";

export interface IRequestExecutor {
  readonly privateNotes?: string[];
  /** A committed reversal changes whether these operations still count as applied. */
  readonly reversal?: { operationIds: ReadonlySet<string>; redo: boolean };
  applyRequest(request: EncounterRequest, user: UserDB): Promise<encounterEvent[]>;
}

export abstract class BaseRequestExecutor<TState extends { version: number }> 
  implements IRequestExecutor {

  constructor(
    protected state: TState,
  ) {}

  async applyRequest(request: EncounterRequest, user: UserDB): Promise<encounterEvent[]> {
      const validatedEvents = request.requestedEvents.map((event) => this.validateEvent(event));

      // Authorization may depend on data loaded for the events (who controls an entity).
      await this.prepareEvents(validatedEvents, user, request.baseVersion);

      const appliedEvents: encounterEvent[] = [];

      for (const event of validatedEvents) {
        // An earlier event in this request can change which combatants are still in play.
        this.authorizeEvent(event, user);
        appliedEvents.push(...structuredClone(this.applyValidatedEvent(event)));
      }

      return appliedEvents;
  }

  protected async prepareEvents(_events: encounterEvent[], _user: UserDB, _baseVersion?: number): Promise<void> {}

  protected applyValidatedEvent(event: encounterEvent): encounterEvent[] {
    this.applyEvent(event);
    return [event];
  }

  protected abstract validateEvent(event: encounterEvent): encounterEvent;
  /** Throws `EncounterAuthorizationError` when the user may not perform the event. */
  protected abstract authorizeEvent(event: encounterEvent, user: UserDB): void;
  protected abstract applyEvent(event: encounterEvent): void;
  protected abstract findEntity(entityId: number): unknown;
}

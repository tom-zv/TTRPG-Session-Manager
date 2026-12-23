import type { DnD5eEncounter, DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEntityDetails, DnD5eEntityState } from "shared/domain/encounters/dnd5e/entity.js";
import { publicIdentityOf } from "shared/domain/encounters/dnd5e/publicIdentity.js";
import { controlsEntity, hpDisplayFor, isVisibleTo, type EncounterViewer } from "shared/domain/encounters/dnd5e/view.js";

export type TemplateMap = Readonly<Record<number, DnD5eEntityDetails>>;

/** The last board that was complete, with what it was made from. */
export interface CompleteBoard {
  /** The visit it belongs to. Another encounter, campaign, session or role never sees it. */
  scope: string;
  state: DnD5eEncounterState;
  templates: TemplateMap;
  encounter: DnD5eEncounter;
}

const shownHp = { hidden: 0, status: 1, exact: 2 };

/**
 * Whether a newer state takes something away from what this viewer has on screen: the phase or run is another, or a
 * player would see less of a combatant or no longer run their own. The old board must not stay up then.
 * A removal alone takes no secret back, unless it was the player's own combatant. Newcomers never count.
 */
export function takesAway(shown: CompleteBoard, next: DnD5eEncounterState, latest: TemplateMap, viewer: EncounterViewer): boolean {
  const { state, templates } = shown;
  if (next.phase !== state.phase) return true;
  // The turn count only starts over with a new run.
  if ((next.turnGeneration ?? 0) < (state.turnGeneration ?? 0)) return true;
  if (viewer.isGm) return false;
  const members = new Map(next.entityStates.map(member => [member.instanceId, member]));
  return state.entityStates.some(before => {
    if (!isVisibleTo(viewer, before)) return false;
    const was = templates[before.templateId];
    const after = members.get(before.instanceId);
    if (!after) return controlsEntity(viewer, was);
    const now = latest[after.templateId] ?? was;
    if (!isVisibleTo(viewer, after) || (controlsEntity(viewer, was) && !controlsEntity(viewer, now))) return true;
    const hp = (role: string, { settings }: DnD5eEncounterState) => shownHp[hpDisplayFor(viewer, { role }, settings)];
    return hp(now.role, next) < hp(was.role, state) || disguisedSince(before, was, after, now);
  });
}

/** A new disguise, or another name or icon on one. Copy numbers move with every arrival and hide nothing. */
function disguisedSince(before: DnD5eEntityState, was: DnD5eEntityDetails, after: DnD5eEntityState, now: DnD5eEntityDetails) {
  const old = publicIdentityOf(before, was);
  const identity = publicIdentityOf(after, now);
  return identity.disguised && (!old.disguised || identity.name !== old.name || JSON.stringify(identity.art) !== JSON.stringify(old.art));
}

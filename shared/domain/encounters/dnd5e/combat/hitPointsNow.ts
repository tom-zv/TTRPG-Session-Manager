import { hitPoints, type HitPoints } from "shared/domain/dnd5e/hitPoints.js";
import { isHitPointChange } from "shared/domain/dnd5e/statChange.js";
import type { DnD5eEntityState } from "../entity.js";
import { projectEffects } from "./applications.js";
import { changesNow } from "./changesNow.js";
import type { EffectApplication, EffectsState } from "./effectsState.js";

type Member = Pick<DnD5eEntityState, "instanceId" | "maxHp">;
type Effects = Pick<EffectsState, "applications"> | undefined;

const raises = ({ snapshot, recipients }: EffectApplication) =>
  [snapshot.changes, ...recipients.map(({ overrides }) => overrides.changes)].some(rows => rows?.some(isHitPointChange));

/** A creature's maximum with what is on it now, whoever asks. */
export const hitPointsNow = ({ instanceId, maxHp }: Member, effects: Effects): HitPoints =>
  hitPoints(maxHp, changesNow({ applications: effects?.applications.filter(raises) ?? [] }, instanceId));

export const fullHpNow = (member: Member, effects: Effects): number => hitPointsNow(member, effects).card.total;

/** What takes part in a creature's maximum now, the losers of an equal name too. `name`: those that compete share it. */
export const hitPointCandidates = (instanceId: number, effects: Effects) => (effects?.applications.filter(raises) ?? []).flatMap(app =>
  changesNow({ applications: [app] }, instanceId).flatMap(({ id: name, rows }) => {
    const own = rows.filter(isHitPointChange);
    return own.length ? [{ app: app.id, name, rows: own }] : [];
  }));

type Living = Member & Pick<DnD5eEntityState, "currentHp" | "deathSaveFailures" | "exhaustion" | "inGrave">;

/** What begins on them gives nothing back. */
const pastHelp = (member: Living, effects: EffectsState) => member.inGrave ||
  member.currentHp === 0 && member.deathSaveFailures >= 3 || (member.exhaustion ?? 0) >= 6 ||
  projectEffects(effects, member.instanceId).badges.has("dead");

/**
 * Current Hit Points once what is on the creature has changed. What begins raises them by the part that counts on top of what
 * was there. What ends only takes what is over the maximum. In setup they are typed, and nothing raises the dead.
 */
export function currentHpAfter(member: Living, before: EffectsState, after: EffectsState, running: boolean): number {
  const was = hitPointsNow(member, before), is = hitPointsNow(member, after);
  if (was.card.total === is.card.total && was.current === is.current) return member.currentHp;
  const gain = running && !pastHelp(member, before) ? Math.max(0, is.current - was.current) : 0;
  return Math.min(member.currentHp + gain, is.card.total);
}

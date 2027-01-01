import { grants } from "shared/domain/dnd5e/effects/spec.js";
import type { Consequences, HistoryOutcome, OutcomeKind } from "shared/DTO/encounterHistory.js";
import { recipientEffect } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { EffectApplication, EffectsState, PendingEffect } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import { scheduleOf } from "shared/domain/encounters/dnd5e/combat/encounterSchedule.js";
import { fullHpNow } from "shared/domain/encounters/dnd5e/combat/hitPointsNow.js";
import { linkedDamage } from "shared/domain/encounters/dnd5e/combat/linkedDamage.js";
import { sameValue, type RestoredState } from "shared/domain/encounters/dnd5e/combat/restore.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { sharedTurn } from "shared/domain/encounters/dnd5e/combat/rosterSharing.js";
import type { RosterState } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { pendingForTurn } from "shared/domain/encounters/dnd5e/combat/triggers.js";
import { earlierSpendLabel, EXTRA_ACTION, inThisTurn, isCounter, isMetKind, isOfPlayedTurn, spendLabel, spendParts, spendStatus, type SpendMember } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import { currentSlot, turnOccurrence, turnSlots } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { isStable, type DnD5eEntityState } from "shared/domain/encounters/dnd5e/entity.js";
import { isEntityEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { EntitySettings } from "shared/domain/encounters/dnd5e/settings.js";
import { playerIdentities, publicIdentities, publicIdentityOf, type IdentityProfile } from "shared/domain/encounters/dnd5e/publicIdentity.js";
import { controlsEntity, effectNameFor, hpDisplayFor, isVisibleTo, seesSpend, type NamedCombatant } from "shared/domain/encounters/dnd5e/view.js";
import type { ActionRecord } from "./actionRecord.js";

/** What is left of a pool that a paid use took from, now and after. */
export interface ReversedPool {
  instanceId: number;
  label: string;
  /** Null for a kept pool that is gone from the sheet. */
  before: number | null;
  after: number | null;
  /** The reversal leaves it alone. */
  kept?: true;
}

interface Comparison {
  before: RestoredState;
  after: RestoredState;
  /** The actions the reversal covers. */
  targets: readonly ActionRecord[];
  /** The whole run, for what stays settled. */
  history: readonly ActionRecord[];
  viewer: { userId: number | undefined; isGm: boolean };
  profiles: ReadonlyMap<number, IdentityProfile & { controllerUserIds?: number[]; settings?: EntitySettings }>;
  pools?: readonly ReversedPool[];
  /** The name this viewer knows a combatant by. */
  nameOf: (member: DnD5eEntityState) => string;
}

/** A Hunter's Mark that went to another quarry, with the bonus action it took. */
export const movesMark = ({ appliedEvents }: Pick<ActionRecord, "appliedEvents">) =>
  appliedEvents.some(event => event.type === "effectChange" && event.values.kind === "moveMark");

/** Everyone an action was recorded for, with or without a result. Never who only made it. */
export function recipientsOf(action: ActionRecord): Set<number> {
  const recipients = new Set(action.reviewedDamage?.outcomes.map(result => result.targetId));
  for (const id of action.actionUse?.targets ?? []) recipients.add(id);
  for (const event of action.appliedEvents) {
    // What a use took of its actor's turn was not done to them.
    if (event.type === "setSpend" && (action.actionUse || movesMark(action))) continue;
    if (isEntityEvent(event)) recipients.add(event.values.targetId);
    if (event.type === "removeEntity") recipients.add(event.values.instanceId);
    if (event.type === "effectChange") for (const id of event.values.affectedIds) recipients.add(id);
  }
  for (const change of action.changes) {
    // A turn that starts is told as the turn, not as something that was done to them.
    if (change.scope === "entity" && Object.keys({ ...change.before, ...change.after }).some(key => key !== "lastStart")) recipients.add(change.instanceId);
  }
  return recipients;
}

/** What may change without a look. Two of these at once are more than a simple correction. */
const SIMPLE: Partial<Record<OutcomeKind, string>> = {
  hp: "vitals", tempHp: "vitals", spend: "spend", effect: "effect", label: "label", identity: "identity", publicName: "identity",
};

/** Fields that follow from another change, or that nobody reads. */
const FOLLOWS = new Set<keyof DnD5eEntityState>(["burial", "copyNumber", "group", "displayNameSource", "affiliationSource", "hpTypedOver", "lastStart"]);

/** A stored board can list its fields in any order. */
const ORDER: readonly string[] = ["currentHp", "maxHp", "tempHp", "deathSaveSuccesses", "deathSaveFailures", "isConcentrating"];
const rank = (key: string) => (ORDER.indexOf(key) + ORDER.length + 1) % (ORDER.length + 1);

const lifeOf = (member: DnD5eEntityState, showDeathSaves: boolean) =>
  member.inGrave ? "grave" : showDeathSaves && member.deathSaveFailures >= 3 ? "dead" :
    showDeathSaves && isStable(member) ? "stable" : member.currentHp <= 0 ? "down" : "up";
const givenName = ({ displayName, displayNameSource }: DnD5eEntityState) =>
  displayNameSource === "automatic" ? undefined : displayName?.trim() || undefined;

/** The public name as the GM reads it, also of someone players cannot see. */
function publicNameOf(member: DnD5eEntityState, profile: IdentityProfile | undefined) {
  const name = member.displayName?.trim() || profile?.name || "";
  return publicIdentityOf(member, profile).disguised ? `${name} (disguised)` : name;
}

const without = <T extends object>(row: T | undefined, ...keys: (keyof T & string)[]) =>
  Object.fromEntries(Object.entries(row ?? {}).filter(([key]) => !(keys as string[]).includes(key)));

/** Everything a reversal puts back, without the counters it leaves alone and the hits that settle nothing. */
const restorable = (board: RestoredState) => ({
  ...without(board, "version", "turnGeneration", "nextInstanceId"),
  roster: without(board.roster, "nextGroupId", "lastCopyNumber"),
  effects: without(board.effects, "nextId", "settlements"),
  schedule: without(board.schedule, "nextId", "edits"),
  settlements: (board.effects?.settlements ?? []).filter(row => row.dueId !== null),
});

/**
 * The board before and after a reversal, as one list of what differs. Nothing reads the text of an action for it.
 * The GM gets everything. A player is told only of combatants in sight, with numbers only if they were exact both
 * then and now, of the checks of a turn only for those they run, and nothing of what is the GM's: reminders, damage
 * that is owed, labels, sides, disguises and settings.
 * It needs a review unless one recipient on record gets back its HP, its reaction, one plain effect or its label.
 * For the GM, no outcomes means that nothing changes. A change without a line of its own is told as one that has no name.
 * A player gets no such line. Whatever changes on someone in sight without being told to them only asks for a review.
 */
export function compareReversal({ before, after, targets, history, viewer, profiles, pools = [], nameOf }: Comparison): Consequences {
  const outcomes: HistoryOutcome[] = [];
  const old = new Map(before.entityStates.map(member => [member.instanceId, member]));
  const next = new Map(after.entityStates.map(member => [member.instanceId, member]));
  const member = (id: number) => next.get(id) ?? old.get(id);
  const inSight = (id: number) => {
    const seen = [old.get(id), next.get(id)].filter(row => row !== undefined);
    return seen.length > 0 && seen.every(row => isVisibleTo(viewer, row));
  };
  const name = (id: number) => {
    const row = member(id);
    return row ? nameOf(row) : "";
  };
  function add(kind: OutcomeKind, id: number, was: HistoryOutcome["before"], is: HistoryOutcome["after"], subject?: string) {
    if (!inSight(id)) return;
    const outcome: HistoryOutcome = { kind, instanceId: id, name: name(id), ...(subject !== undefined && { subject }), before: was, after: is };
    outcomes.push(outcome);
    return outcome;
  }

  /** Something changes on a combatant in sight that this player is not told. */
  let unsaid = false;
  const unspoken = (id: number) => { unsaid ||= inSight(id); };
  /** What this viewer was shown of someone's HP when the actions were made and is shown now, whichever is less. */
  function hpShown({ instanceId, templateId }: DnD5eEntityState) {
    const role = profiles.get(templateId)?.role ?? "creature";
    const shown = [hpDisplayFor(viewer, { role }, before.settings), ...targets.map(({ visibility, participants }) => hpDisplayFor(viewer,
      { role: participants.find(row => row.instanceId === instanceId)?.role ?? role }, { ...before.settings, visibility }))];
    return (["hidden", "status"] as const).find(display => shown.includes(display)) ?? "exact";
  }

  // Someone offered temporary HP may have kept their own. Say the same of it either way.
  if (!viewer.isGm) for (const id of targets.flatMap(({ actionUse }) => actionUse?.grantsTempHp ?? [])) {
    const row = member(id);
    if (row && hpShown(row) !== "exact") unspoken(id);
  }

  const shownBefore = publicIdentities(before.entityStates, profiles);
  const shownAfter = publicIdentities(after.entityStates, profiles);
  for (const id of new Set([...old.keys(), ...next.keys()])) {
    const was = old.get(id), is = next.get(id);
    const place = (row: DnD5eEntityState | undefined) => !row ? null : row.inReserve ? "reserve" : "play";
    if (place(was) !== place(is)) add("combatant", id, place(was), place(is));
    if (!was || !is) continue;
    /** What they read as the maximum, which an effect can move without the creature's own. */
    const fullHp = [fullHpNow(was, before.effects), fullHpNow(is, after.effects)] as const;
    const changed = new Set((Object.keys({ ...was, ...is }) as (keyof DnD5eEntityState)[])
      .filter(key => !FOLLOWS.has(key) && (!sameValue(was[key], is[key]) || key === "maxHp" && fullHp[0] !== fullHp[1])).sort((a, b) => rank(a) - rank(b)));
    const hp = hpShown(is);
    const showDeathSaves = viewer.isGm || (hp === "exact" && !shownBefore.get(id)?.disguised && !shownAfter.get(id)?.disguised &&
      !targets.some(action => action.participants.some(row => row.instanceId === id && row.identity?.disguised)));
    const number = (kind: OutcomeKind, was: HistoryOutcome["before"], is: HistoryOutcome["after"]) => {
      if (hp === "exact") add(kind, id, was, is);
      else unspoken(id);
    };
    for (const key of changed) {
      switch (key) {
        case "currentHp": number("hp", was.currentHp, is.currentHp); break;
        case "maxHp": number("maxHp", ...fullHp); break;
        case "tempHp": number("tempHp", was.tempHp, is.tempHp); break;
        case "isConcentrating": add("concentration", id, was.isConcentrating, is.isConcentrating); break;
        case "exhaustion": add("exhaustion", id, was.exhaustion ?? 0, is.exhaustion ?? 0); break;
        case "typedAc": if (viewer.isGm) add("armorClass", id, was.typedAc ?? null, is.typedAc ?? null); break;
        case "initiative": case "initiativeEntered":
          if (key === "initiative" || !changed.has("initiative")) {
            add("initiative", id, was.initiativeEntered === false ? null : was.initiative, is.initiativeEntered === false ? null : is.initiative);
          }
          break;
        case "deathSaveSuccesses": case "deathSaveFailures":
          if (!showDeathSaves) unspoken(id);
          else if (key === "deathSaveSuccesses" || !changed.has("deathSaveSuccesses")) {
            number("deathSaves", `${was.deathSaveSuccesses}/${was.deathSaveFailures}`, `${is.deathSaveSuccesses}/${is.deathSaveFailures}`);
          }
          break;
        case "privateLabel": if (viewer.isGm) add("label", id, was.privateLabel ?? null, is.privateLabel ?? null); break;
        case "affiliation": if (viewer.isGm) add("side", id, was.affiliation ?? null, is.affiliation ?? null); break;
        // Told by their own lines below, or by the place above.
        case "stable": if (!showDeathSaves) unspoken(id); break;
        case "inGrave": case "inReserve": case "hidden": case "displayName": case "publicIdentity": break;
        case "conditions": if (!before.effects) add("effect", id, true, true, "Conditions"); break;
        default:
          if (viewer.isGm) add("other", id, null, null);
          else unspoken(id);
      }
    }
    for (const { kind, before: a, after: b, earlier } of compareSpends(before, was, after, is, profiles.get(is.templateId))) {
      if (seesSpend(viewer, kind, profiles.get(is.templateId))) add("spend", id, a, b, earlier ? earlierSpendLabel(kind) : spendLabel(kind));
      else unspoken(id);
    }
    const life = [lifeOf(was, showDeathSaves), lifeOf(is, showDeathSaves)] as const;
    if (life[0] !== life[1] && (hp !== "hidden" || life.includes("grave"))) add("life", id, ...life);
    const renamed = givenName(was) !== givenName(is);
    if (viewer.isGm && (renamed || (["hidden", "displayName", "publicIdentity"] as const).some(key => changed.has(key)))) {
      const seen = shownBefore.get(id), shown = shownAfter.get(id);
      // Players learn something once it comes into view, once its disguise goes, or once its given name changes.
      const news = !!shown && (!seen || (seen.disguised && !shown.disguised) || renamed);
      if (news || !sameValue(seen, shown)) {
        // The two names can be the same: a creature keeps its given name when its disguise goes.
        const creature = seen?.disguised && shown && !shown.disguised ? profiles.get(is.templateId)?.name : undefined;
        add(news ? "reveal" : "identity", id, seen?.name ?? null, shown?.name ?? null, creature);
      }
      // The lines above are about what players see. Out of their sight the name and the disguise are still the GM's to know.
      const profile = profiles.get(is.templateId);
      if (!shown && (renamed || publicIdentityOf(was, profile).disguised !== publicIdentityOf(is, profile).disguised)) {
        add("publicName", id, publicNameOf(was, profile), publicNameOf(is, profile));
      }
    }
  }

  const effects = compareEffects(before, after, targets);
  const identities = viewer.isGm ? undefined : playerIdentities(before, profiles);
  const combatantOf = (id: number): NamedCombatant | undefined => {
    const row = member(id);
    return row && { ...row, name: profiles.get(row.templateId)?.name ?? "", identity: identities?.get(id) };
  };
  /** One that has left the board since is still on record. */
  const templateNameOf = (id: number) => {
    const row = member(id) ?? history.flatMap(({ participants }) => participants).filter(({ instanceId }) => instanceId === id).at(-1);
    return row && profiles.get(row.templateId)?.name;
  };
  const effectName = (app: EffectApplication | undefined) => app ? effectNameFor(viewer, app, combatantOf, templateNameOf) : "";
  const sourceName = ({ source }: EffectApplication) => typeof source === "number" ? name(source) || templateNameOf(source) || "Removed source"
    : source === "manual" ? "Manual" : "Environment";
  const [action] = targets;
  // The board of the turn that the first of them ended. For a Redo that is the one on screen.
  const earlier = action.isEffective ? after : before;
  const turned = occurrenceOf(before) !== occurrenceOf(after);
  const turnName = (board: RestoredState) => turnNameOf(rosterState(board), name);
  /** An open check is for the GM and whoever runs that combatant now. */
  const checkTold = (id: number) => {
    if (viewer.isGm) return true;
    const profile = profiles.get(member(id)?.templateId ?? NaN);
    return inSight(id) && !!profile && controlsEntity(viewer, profile);
  };
  const checks = turned ? compareTurnChecks(before, after, earlier, targets, history).filter(({ id }) => checkTold(id)) : [];
  // The review of one turn names it once, above its lines.
  const turn = targets.filter(({ appliedEvents }) => appliedEvents.some(({ type }) => type === "nextTurn")).length > 1 ? turnName(earlier) : undefined;
  const written = new Map<HistoryOutcome, EffectApplication>();
  const told = (app: EffectApplication | undefined, ...row: Parameters<typeof add>) => {
    const outcome = add(...row);
    if (outcome && app) written.set(outcome, app);
    return outcome;
  };
  const addCheck = ({ id, app, was, is, kept, ability }: CheckRow, effect?: HistoryOutcome["effect"]) => {
    const outcome = told(app, kept ? "settledCheck" : "turnCheck", id, was, is, effectName(app));
    if (outcome) Object.assign(outcome, { ...(turn && { turn }), ...(effect && { effect }), ...(ability && { save: ability }) });
  };
  for (const row of effects.changes) {
    const { id, app, subject, was, is } = row;
    // What was there before a turn and is not after it has ended with it.
    const over = turned && was !== is && was === (earlier === before);
    // Its one check tells of that too, but only when the check ended it, or was never answered.
    const own = over ? checks.filter(check => !check.kept && sameEffect(check, row)) : [];
    const answer = was ? own[0]?.is : own[0]?.was;
    if (own.length === 1 && (answer === null || own[0].ends && answer === "passed")) {
      addCheck(checks.splice(checks.indexOf(own[0]), 1)[0], was ? "endedAfter" : "endedBefore");
      continue;
    }
    const state = (there: boolean) => over ? there ? "active" : "ended" : there;
    told(app, "effect", id, state(was), state(is), subject ?? effectName(app));
  }
  for (const check of checks) {
    const alone = !check.kept && !check.ability && check.was !== check.is && [check.was, check.is].includes("turnEnd") &&
      check.recipientId !== null && !effects.changes.some(row => sameEffect(check, row));
    addCheck(check, alone ? "stays" : undefined);
  }
  if (!turned) for (const { id, app, was, is } of effects.checks) {
    if (checkTold(id)) told(app, "check", id, was, is, effectName(app));
    else unspoken(id);
  }
  if (viewer.isGm) {
    for (const { id, app, was, is } of compareOwed(before, after)) told(app, "damage", id, was, is, effectName(app));
    // Two effects of one name on one combatant differ by where they came from.
    for (const [outcome, app] of written) {
      const twin = [...written].some(([other, { id }]) => id !== app.id && other.instanceId === outcome.instanceId && other.subject === outcome.subject);
      if (twin) outcome.source = sourceName(app);
    }
    outcomes.push(...compareReminders(before, after));
    outcomes.push(...compareSettings(before, after));
  }
  for (const { sheetUse, isEffective } of targets) {
    const payment = sheetUse?.artificer?.charge;
    if (sheetUse && payment && "used" in payment) {
      add("item", sheetUse.instanceId, !isEffective, isEffective, payment.used.name);
    }
  }
  for (const { instanceId, label, before: was, after: is, kept } of pools) add(kept ? "keptResource" : "resource", instanceId, was, is, label);
  outcomes.push(...compareTurn(rosterState(before), rosterState(after), outcomes, id => inSight(id) ? name(id) : null, viewer.isGm).map(row =>
    row.kind === "turn" && viewer.isGm ? { ...row, ...(turnName(before) && { subject: turnName(before) }), ...(turnName(after) && { turn: turnName(after) }),
      before: withCount(row.before, before), after: withCount(row.after, after) } : row));
  if (viewer.isGm && !outcomes.length && !sameValue(restorable(before), restorable(after))) {
    outcomes.push({ kind: "other", instanceId: null, name: "", before: null, after: null });
  }

  const recipients = recipientsOf(action);
  const actor = action.actionUse?.request.intent.actor.instanceId;
  // What a use took of the turn comes back with it and needs no look of its own.
  const main = outcomes.filter(({ kind, instanceId }) => kind !== "spend" || instanceId !== actor);
  const family = main[0] && SIMPLE[main[0].kind];
  const simple = targets.length === 1 && recipients.size === 1 && !!before.effects && !!action.occurrence && !effects.holds &&
    main.every(({ kind, instanceId }) => SIMPLE[kind] !== undefined && SIMPLE[kind] === family && recipients.has(instanceId!)) &&
    outcomes.filter(({ kind }) => kind === "effect").length <= 1;
  // What paid from the bag is looked at first, also by someone who is given no figures of it.
  const charged = targets.some(({ sheetUse }) => sheetUse?.artificer?.charge);
  return { review: !simple || unsaid || charged || (!viewer.isGm && !outcomes.length), outcomes };
}

/** What a combatant's turn has left on both sides, also a turn that is over. A spend past what there is changes nothing
 * about that, and is told all the same. So is an action that was given or taken back. */
function compareSpends(before: RestoredState, was: DnD5eEntityState, after: RestoredState, is: DnD5eEntityState,
  { role, settings }: Pick<SpendMember, "role" | "settings"> = {}) {
  const own = Object.keys({ ...before.spends, ...after.spends }).filter(key => {
    const { instanceId, kind } = spendParts(key);
    return instanceId === is.instanceId && !isMetKind(kind);
  });
  const keys = own.filter(key => !isCounter(spendParts(key).kind) && !isOfPlayedTurn(spendParts(key).kind));
  // How many of a counter there are stands on the stat block, so what was used is told as a number.
  // One that comes back each turn is counted for that turn alone.
  const counters = [...new Set(own.map(key => spendParts(key).kind))].filter(isCounter).flatMap(kind => {
    const usedAt = ({ spends }: RestoredState, lastStart: number) => spendStatus({ spends }, { ...is, lastStart }, kind);
    const told = (from: number, to: number, earlier: boolean) => {
      const a = usedAt(before, from).count, b = usedAt(after, to).count;
      return a === b ? [] : [{ kind, before: a, after: b, earlier }];
    };
    const { start } = usedAt(after, is.lastStart), past = was.lastStart === is.lastStart ? new Set(own.map(spendParts).filter(row => row.kind === kind && row.start !== start).map(row => row.start)) : [];
    return [...told(was.lastStart, is.lastStart, false), ...[...past].flatMap(turn => told(turn, turn, true))];
  });
  // A slot or a limit of once per turn belongs to the turn it was used in, whoever played that.
  const [then, now] = [before, after].map(board => inThisTurn(rosterState(board), is).lastStart);
  const ofTurns = [...new Set(own.map(key => spendParts(key).kind))].filter(isOfPlayedTurn).flatMap(kind => {
    const starts = new Set([now, then, ...own.map(spendParts).filter(row => row.kind === kind).map(row => row.start)]);
    return [...starts].flatMap(start => {
      const [a, b] = [before, after].map(({ spends }) => spendStatus({ spends }, { ...is, lastStart: start }, kind));
      return a.count === b.count ? [] : [{ kind, before: a.spent, after: b.spent, earlier: start !== now && start !== then }];
      // Of a turn that goes and the one that is back, the latter is told.
    }).filter((row, index) => row.earlier || index === 0);
  });
  const kinds = new Set(keys.map(key => spendParts(key).kind).map(kind => kind === EXTRA_ACTION ? "action" : kind));
  const compare = (old: DnD5eEntityState, now: DnD5eEntityState, earlier: boolean, effects = true) => [...kinds].flatMap(kind => {
    const on = ({ spends, effects: running }: RestoredState) => ({ spends, ...(effects && { effects: running }) });
    const a = spendStatus(on(before), { ...old, role, settings }, kind), b = spendStatus(on(after), { ...now, role, settings }, kind);
    return a.count === b.count && a.allowance === b.allowance ? [] : [{ kind, before: a.spent, after: b.spent, earlier }];
  });
  const current = compare(was, is, false);
  if (was.lastStart !== is.lastStart) return [...counters, ...current, ...ofTurns];
  // Nobody knows which effects ran back then, so an earlier turn is told by its marks and what was given on it.
  const past = new Set(keys.map(key => spendParts(key).start).filter(start => start !== is.lastStart));
  return [...counters, ...current, ...[...past].flatMap(lastStart => compare({ ...was, lastStart }, { ...is, lastStart }, true, false)), ...ofTurns];
}

interface EffectRow { id: number; recipientId?: number; app?: EffectApplication; subject?: string; was: boolean; is: boolean }

/** Only the effects that the actions wrote. `holds` says that one of them carries more than its own text. */
function compareEffects(before: RestoredState, after: RestoredState, targets: readonly ActionRecord[]) {
  const changes: EffectRow[] = [], checks: EffectRow[] = [];
  let holds = false;
  const slices = targets.flatMap(action => action.changes.flatMap(change => change.scope === "effects" ? change.keys : []));
  if (!slices.length || !before.effects || !after.effects) return { changes, checks, holds };
  const [old, next] = [before.effects, after.effects];
  const turned = !sameValue(rosterState(before).roster.schedule.occurrence, rosterState(after).roster.schedule.occurrence);
  const written = new Set(slices.flatMap(keys => keys.applications));
  const find = (state: EffectsState, id: number) => state.applications.find(app => app.id === id);
  for (const appId of written) {
    const was = find(old, appId), is = find(next, appId);
    const rows = (app?: EffectApplication) => new Map(app?.recipients.map(row => [row.id, row]));
    const a = rows(was), b = rows(is);
    for (const recipientId of new Set([...a.keys(), ...b.keys()])) {
      const x = a.get(recipientId), y = b.get(recipientId);
      const plain = (app: EffectApplication, row: typeof x) => ({ ...app.snapshot, source: app.source, overrides: row!.overrides });
      if (x && y && x.instanceId !== y.instanceId) {
        // The same mark on another creature leaves one and comes to the other.
        changes.push({ id: x.instanceId, recipientId, app: was, was: true, is: false }, { id: y.instanceId, recipientId, app: is, was: false, is: true });
        holds = true;
        continue;
      }
      const differs = !x || !y || !sameValue(plain(was!, x), plain(is!, y)) || !!x.dormant !== !!y.dormant;
      // A turn moves every clock. Its own line says that.
      const clock = !differs && !turned && !(sameValue(was!.clock, is!.clock) && sameValue(x.clock, y.clock));
      if (!differs && !clock) continue;
      changes.push({ id: (y ?? x)!.instanceId, recipientId, app: is ?? was, was: !!x && !x.dormant, is: !!y && !y.dormant });
      for (const [app, row] of [[was, x], [is, y]] as const) {
        if (!app || !row) continue;
        const rules = recipientEffect(app, row);
        holds ||= rules.concentration || rules.saves.length > 0 || !!rules.reminders?.length || grants(rules) ||
          !!app.snapshot.damageTiming || app.boundTo !== undefined;
      }
    }
  }
  for (const id of new Set(slices.flatMap(keys => keys.legacy))) {
    const was = old.legacy.find(row => row.id === id), is = next.legacy.find(row => row.id === id);
    const row = is ?? was;
    if (row && !sameValue(was?.condition, is?.condition)) {
      changes.push({ id: row.instanceId, subject: row.condition.name, was: !!was, is: !!is });
    }
  }
  for (const id of new Set(slices.flatMap(keys => keys.fallenProne))) {
    const was = old.fallenProne.includes(id), is = next.fallenProne.includes(id);
    if (was !== is) changes.push({ id, subject: "Prone", was, is });
  }
  for (const id of new Set(slices.flatMap(keys => keys.pending))) {
    const was = old.pending.find(row => row.id === id), is = next.pending.find(row => row.id === id);
    const row = is ?? was;
    if (row && (!was || !is || was.status !== is.status || !sameValue(was.save, is.save))) {
      checks.push({ id: row.instanceId, app: find(is ? next : old, row.applicationId) ?? find(old, row.applicationId), was: !!was, is: !!is });
    }
  }
  return { changes, checks, holds };
}

const occurrenceOf = (state: RestoredState) => rosterState(state).roster.schedule.occurrence?.id;

/** Whose turn it is, a shared one by its own name. */
function turnNameOf(state: RosterState, nameOf: (id: number) => string) {
  const slot = currentSlot(state);
  return slot && (sharedTurn(state.roster.groups, slot.id)?.name ?? nameOf(slot.memberIds[0]));
}
/** A turn may be taken out of its place, so this is the count the round had come to. */
function withCount(text: HistoryOutcome["before"], state: RestoredState) {
  const reached = turnOccurrence(rosterState(state))?.reached;
  return reached == null ? text : `${text} · Initiative ${reached}`;
}

const ANSWERS = { success: "passed", failure: "failed", dismiss: "dismissed" } as const;
type CheckState = "turnEnd" | PendingEffect["status"] | (typeof ANSWERS)[keyof typeof ANSWERS];
interface CheckRow {
  id: number; app?: EffectApplication; was: CheckState | null; is: CheckState | null; kept?: true;
  /** Null for a check of concentration, which is about whoever holds it. */
  recipientId: number | null;
  /** A pass ends the effect for them. */
  ends?: boolean;
  /** With several checks of the same effect on them. */
  ability?: PendingEffect["save"]["ability"];
}

/** By their IDs alone. Two effects can have the same name. */
const sameEffect = (check: CheckRow, { app, recipientId }: { app?: EffectApplication; recipientId?: number | null }) =>
  check.recipientId !== null && check.recipientId === recipientId && check.app?.id === app?.id;

/** The same check of a turn has other IDs each time the turn is asked for its checks. */
const checkKey = ({ id, applicationId, recipientId, saveIndex, turn, save }: PendingEffect) =>
  turn && saveIndex !== undefined ? [applicationId, recipientId, saveIndex, turn.occurrence, turn.slotId, turn.round, save.boundary].join("/") : `${id}`;

const answersOf = ({ appliedEvents }: ActionRecord) => appliedEvents.flatMap(event =>
  event.type === "effectChange" && (event.values.kind === "turn" || event.values.kind === "resolution") ? event.values.results : [])
  .flatMap(({ prompt, outcome }) => outcome in ANSWERS ? [{ prompt, state: ANSWERS[outcome as keyof typeof ANSWERS] }] : []);

/** Every check that a turn change asks for, answers, puts off or takes away, and those of the turn that stay settled. */
function compareTurnChecks(before: RestoredState, after: RestoredState, earlier: RestoredState, targets: readonly ActionRecord[],
  history: readonly ActionRecord[]): CheckRow[] {
  const rows = new Map<string, CheckRow & { saves: Partial<Record<"was" | "is", PendingEffect["save"]>> }>();
  const appOf = (id: number) => [before, after].flatMap(state => state.effects?.applications ?? []).find(app => app.id === id);
  const note = (prompt: PendingEffect, side: "was" | "is", state: CheckState) => {
    const key = checkKey(prompt);
    const row = rows.get(key) ?? { id: prompt.instanceId, recipientId: prompt.recipientId, app: appOf(prompt.applicationId),
      ends: prompt.save.onSuccess !== "manual", was: null, is: null, saves: {} };
    rows.set(key, { ...row, [side]: row[side] ?? state, saves: { [side]: prompt.save, ...row.saves } });
  };
  for (const [side, board] of [["was", before], ["is", after]] as const) {
    const stored = new Set(board.effects?.pending.map(({ id }) => id));
    for (const prompt of board.effects?.pending ?? []) note(prompt, side, prompt.status);
    // What the later turn will ask for goes or comes with it, as the turn's own line says.
    if (board === earlier) for (const prompt of pendingForTurn(rosterState(board))) if (!stored.has(prompt.id)) note(prompt, side, "turnEnd");
  }
  // An answer can have ended its effect for good.
  const endedBy = ({ changes }: ActionRecord, id: number) =>
    changes.flatMap(change => change.scope === "effects" ? change.before.applications : []).find(app => app.id === id);
  const [first] = targets;
  for (const { prompt, state } of targets.flatMap(answersOf)) {
    // A check that neither board asks for belonged to a turn in between.
    if (rows.has(checkKey(prompt))) note(prompt, first.isEffective ? "was" : "is", state);
  }
  const turn = first.occurrence?.id;
  const kept = turn === undefined ? [] : history.filter(action => action.isEffective && action.version < first.version && action.occurrence?.id === turn)
    .flatMap(action => answersOf(action).map(({ prompt, state }): CheckRow =>
      ({ id: prompt.instanceId, recipientId: prompt.recipientId, app: appOf(prompt.applicationId) ?? endedBy(action, prompt.applicationId), was: state, is: state, kept: true })));
  // One that waits on both sides can have been given another DC or ability in between.
  const changed = [...rows.values()].filter(({ was, is, saves }) => was !== is || !sameValue(saves.was, saves.is));
  const several = (check: CheckRow) => changed.filter(row => sameEffect(check, row)).length > 1;
  return [...changed.map(({ saves, ...row }): CheckRow => ({ ...row, ...(several(row) && { ability: (saves.is ?? saves.was)!.ability }) })), ...kept];
}

/** Who is owed damage from a turn, by turn and recipient. */
function owed(state: RestoredState) {
  const rows = new Map<string, { id: number; app: EffectApplication }>();
  for (const due of state.effects?.dueDamage ?? []) {
    const link = linkedDamage(state.effects, state, { applicationId: due.applicationId, dueId: due.id });
    for (const recipient of link?.open ?? []) rows.set(`${due.id}:${recipient.id}`, { id: recipient.instanceId, app: link!.app });
  }
  return rows;
}

/** Who has an answer to such a turn, wherever they are by now. */
const answered = (state: RestoredState) => new Map((state.effects?.settlements ?? []).flatMap(row =>
  row.dueId === null ? [] : [[`${row.dueId}:${row.recipientId}`, row] as const]));

function compareOwed(before: RestoredState, after: RestoredState): EffectRow[] {
  const was = owed(before), is = owed(after);
  const a = answered(before), b = answered(after);
  // Someone in reserve or in the Grave is owed it again as well, and gets it once they are back.
  for (const [rows, state, answers, others] of [[was, before, a, b], [is, after, b, a]] as const) {
    for (const [key, { applicationId, dueId, recipientId, instanceId }] of others) {
      const link = answers.has(key) ? null : linkedDamage(state.effects, state, { applicationId, dueId });
      if (link?.app.recipients.some(({ id }) => id === recipientId)) rows.set(key, { id: instanceId, app: link.app });
    }
  }
  return [...new Set([...was.keys(), ...is.keys()])].filter(key => was.has(key) !== is.has(key))
    .map(key => ({ ...(is.get(key) ?? was.get(key))!, was: was.has(key), is: is.has(key) }));
}

function compareReminders(before: RestoredState, after: RestoredState): HistoryOutcome[] {
  const old = scheduleOf(before), next = scheduleOf(after);
  if (sameValue([old.reminders, old.due, old.done], [next.reminders, next.due, next.done])) return [];
  const rows = new Map<string, HistoryOutcome>();
  const line = (key: string, text: string) => {
    const row = rows.get(key) ?? { kind: "reminder" as const, instanceId: null, name: text, before: null, after: null };
    row.name = text;
    rows.set(key, row);
    return row;
  };
  // One that has not come up yet on the other side waits there in its place, if it is still planned.
  const ahead = (reminderId: number, schedule: typeof old) => schedule.reminders.some(({ id }) => id === reminderId);
  for (const [side, schedule] of [["before", old], ["after", next]] as const) {
    for (const item of schedule.due) line(item.id, item.text)[side] = item.settled || schedule.done.includes(item.id) ? "done" : "pending";
    for (const { revision, text, id } of schedule.reminders) {
      // An edit is the same reminder with other words or another time.
      line(`plan:${id}`, text)[side] = `scheduled:${revision}`;
    }
  }
  for (const { id, reminderId } of [...old.due, ...next.due]) {
    const row = rows.get(id)!;
    if (ahead(reminderId, old)) row.before ??= "scheduled";
    if (ahead(reminderId, next)) row.after ??= "scheduled";
  }
  return [...rows.values()].filter(row => row.before !== row.after).map(row => ({
    ...row, before: String(row.before ?? "").startsWith("scheduled") ? "scheduled" : row.before,
    after: String(row.after ?? "").startsWith("scheduled") ? "scheduled" : row.after,
  }));
}

function compareSettings({ settings: old }: RestoredState, { settings: next }: RestoredState): HistoryOutcome[] {
  if (sameValue(old, next)) return [];
  const row = { kind: "settings" as const, instanceId: null };
  const [was, is] = [old.visibility.monsterHp, next.visibility.monsterHp];
  // The one setting that shows or takes something from players.
  const rows: HistoryOutcome[] = was === is ? [] : [{ ...row, name: "Creature HP for players", before: was, after: is }];
  const rest = ({ visibility: { monsterHp: _shown, ...visibility }, ...settings }: typeof old) => ({ ...settings, visibility });
  if (!sameValue(rest(old), rest(next))) rows.push({ ...row, name: "Encounter settings", before: null, after: null });
  return rows;
}

/** A player learns nothing about the place of someone out of sight, nor what else the GM planned for the order. */
function compareTurn(before: RosterState, after: RosterState, known: readonly HistoryOutcome[], nameOf: (id: number) => string | null, isGm: boolean) {
  const rows: HistoryOutcome[] = [];
  const row = { instanceId: null, name: "" };
  const turn = (state: RosterState) => {
    const slot = currentSlot(state);
    return { id: state.roster.schedule.occurrence?.id, slot: slot?.id, round: state.currentRound,
      text: [`Round ${state.currentRound}`, slot?.memberIds.map(nameOf).filter(name => name !== null).join(", ")].filter(Boolean).join(" · ") };
  };
  const was = turn(before), is = turn(after);
  if (was.id !== is.id || was.slot !== is.slot || was.round !== is.round) {
    rows.push({ ...row, kind: "turn", before: was.text, after: is.text });
  }
  const slots = (state: RosterState) => turnSlots(state)
    .filter(({ memberIds }) => isGm || memberIds.some(id => nameOf(id) !== null)).map(slot => slot.id);
  const [a, b] = [slots(before), slots(after)];
  const moved = !sameValue(a.filter(id => b.includes(id)), b.filter(id => a.includes(id)));
  const kept = ({ roster: { groups, extraTurns, blanksLast } }: RosterState) =>
    [groups, extraTurns?.map(({ at: _place, ...turn }) => turn) ?? [], blanksLast];
  const queue = ({ roster: { schedule: { actNext, remaining, away } } }: RosterState) => [actNext, remaining, away];
  // Who still has a turn follows from a turn or from someone coming or going.
  const explained = rows.length > 0 || known.some(({ kind }) => kind === "life" || kind === "combatant");
  if (moved || (isGm && (!sameValue(kept(before), kept(after)) || (!explained && !sameValue(queue(before), queue(after)))))) {
    rows.push({ ...row, kind: "order", before: null, after: null });
  }
  return rows;
}

// Test support for the engine properties: no production file imports this.
//
// Requests go through the real engine and executor. Only the database is replaced: template
// authorization, the party list, PC authority and the action store are doubles, and a correction
// is prepared by `prepareReversalDouble` from the actions this journal has recorded.
import fc from "fast-check";
import { STEP_KINDS, PRESETS, resolveStep, type Step } from "shared/domain/encounters/dnd5e/combat/testing/arbitraries.js";
import type { DamageRequest } from "shared/domain/encounters/dnd5e/combat/damageRequest.js";
import { linkedDamage } from "shared/domain/encounters/dnd5e/combat/linkedDamage.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { DnD5eEventProcessor } from "shared/domain/encounters/dnd5e/events/EventProcessor.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { DnD5eEntityState } from "shared/domain/encounters/dnd5e/entity.js";
import { normalizeDnD5eEncounterState } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { currentSlot } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { withExtraTurn } from "shared/domain/encounters/dnd5e/testSupport.js";
import type { EncounterOperation } from "shared/sockets/encounters/types.js";
import type { UserDB } from "src/api/users/types.js";
import type { SqlExecutor } from "src/db.js";
import { combatProfile, encounterEntity, encounterRequest, encounterState, encounterUser } from "../../../../tests/fixtures/encounters.js";
import { RecordingEncounterEngine } from "../../../../tests/support/encounterEngine.js";
import { prepareDamageRequest } from "./damageRequest.js";
import type { DnD5eRequestExecutor } from "./dnd5eRequestExecutor.js";
import type { PcEncounterAuthority } from "./pcEncounterAuthority.js";
import type { ActionRecord, NewAction } from "./history/actionRecord.js";
import type { prepareReversal } from "./history/commitReversal.js";
import { planReversal, previewReversal, type ReversalContext, type ReversalPreview } from "./history/planReversal.js";

export const gm = encounterUser();
export const RUN_ID = "123e4567-e89b-12d3-a456-426614174000";

/** The boards a property runs on. On the second one a member has two turns, the other anywhere from ahead
 * of its main turn to the tail. */
export const BOARDS = [
  { board: "one turn each", secondTurn: false, extra: fc.constant(undefined) },
  { board: "a second turn", secondTurn: true, extra: fc.integer({ min: -2, max: 22 }) },
];

/** One seeded sequence per board. Even half can exceed five seconds under load.
 * A numeric fast-check path starts at that run, so adjacent batches share a boundary. */
export function runBatches(runs: number) {
  if (process.env.TEST_QUICK === "1") {
    // Keep a broad prefix plus rare cases from the original seeds. Run 55 ends
    // concentration in turn reversal. Runs 69 and 119 resolve a queued save and
    // request damage from a dead source in replay, storage and Undo. Run 70 redoes an action.
    const rare = [55, 69, 70, 119].filter(index => index < runs);
    return [
      { path: "0", numRuns: Math.min(32, runs) },
      ...rare.map(index => ({ path: String(index), numRuns: 1 })),
    ];
  }
  const boundary = (index: number) => Math.floor(index * runs / 4);
  return [0, 1, 2, 3].map(index => ({
    path: String(boundary(index)),
    numRuns: boundary(index + 1) - boundary(index),
  }));
}

/** Allocation counters and the names of who left only grow, so undo is expected to leave them ahead of the start. */
export function withoutWatermarks(state: DnD5eEncounterState) {
  const { version, nextInstanceId, turnGeneration, formerNames, roster, effects, ...rest } = structuredClone(state);
  void version; void nextInstanceId; void turnGeneration; void formerNames;
  const { nextGroupId, lastCopyNumber, ...board } = roster ?? {} as NonNullable<typeof roster>;
  void nextGroupId; void lastCopyNumber;
  const { nextId, ...slice } = effects ?? {} as NonNullable<typeof effects>;
  void nextId;
  return { ...rest, roster: board, effects: slice };
}

/** The text and numbers planted in a combatant that players must never be shown. */
export const MARKER_NAMES = ["ZZ-hidden-name", "ZZ-private-label", "ZZ-condition", "ZZ-template-103",
  "ZZ-reserve-name", "ZZ-reserve-label", "ZZ-template-104"];
export const MARKER_NUMBERS = [7771, 7773, 7777, 8881, 8883, 8888];
export const HIDDEN_IDS = [3, 4];

const isPc = (templateId: number) => templateId === 100 || templateId === 101 || (templateId >= 105 && templateId % 3 === 0);

/** Counts of what the real request path accepted and refused, so a property can fail when it never met a case. */
export interface Tally {
  accepted: Record<string, number>;
  refused: Record<string, number>;
  corrections: Record<string, number>;
  correctionRefusals: Record<string, number>;
  pendingReached: number;
  resolved: number;
  buriedTimedSource: number;
  initiativeWhileSourceDead: number;
  /** Turns that asked for damage, and those of them that passed at a dead source's former position. */
  damageDue: number;
  formerDue: number;
  /** Hits that answered such a turn for some of its recipients and left others owed. */
  partlySettled: number;
  /** Turns that began at the second position of the member who has one. */
  extraTurns: number;
}
export const newTally = (): Tally => ({ accepted: {}, refused: {}, corrections: {}, correctionRefusals: {},
  pendingReached: 0, resolved: 0, buriedTimedSource: 0, initiativeWhileSourceDead: 0, damageDue: 0, formerDue: 0, partlySettled: 0, extraTurns: 0 });
const bump = (counts: Record<string, number>, key: string) => { counts[key] = (counts[key] ?? 0) + 1; };

/** Every kind of move must have been accepted at least once, and the linked cases reached. */
export function reachFailures(tally: Tally, kinds: readonly string[] = STEP_KINDS): string[] {
  const failures = [...new Set(kinds)].filter(kind => !tally.accepted[kind]).map(kind => `step kind never accepted: ${kind}`);
  for (const kind of ["undo", "redo", "rewind"]) {
    if (kinds.includes(kind) && !tally.corrections[kind]) failures.push(`correction never accepted: ${kind}`);
  }
  if (!tally.pendingReached) failures.push("no queued save was ever pending");
  if (!tally.resolved) failures.push("no queued save was ever resolved");
  if (!tally.damageDue || !tally.formerDue) failures.push("no turn ever asked for damage, or none of a dead source");
  if (!tally.partlySettled) failures.push("no hit ever answered a turn for only some of its recipients");
  if (!tally.buriedTimedSource) failures.push("no timed effect was ever left with a buried source and a surviving recipient");
  return failures;
}

const authority = { originalSelection: 12, selection: 12, before() {}, after: () => [], refreshBeforeEdit: () => undefined,
  druidChanges: [], updateForms: () => [],
  beastChanges: [], updateBeasts() {},
  wizardChanges: [],
  persist: async () => undefined, historyFacts: () => [] } as unknown as PcEncounterAuthority;

class Journal {
  records: ActionRecord[] = [];
  profiles = new Map<number, ReturnType<typeof combatProfile>>();
}
let active: Journal | null = null;

/** The `prepareReversal` seam without a database: the same planner, over the actions recorded so far. */
export async function prepareReversalDouble(_transaction: SqlExecutor, state: DnD5eEncounterState, user: UserDB,
  expected: ReversalPreview) {
  if (!active) throw new Error("No journal");
  const journal = active;
  const context: ReversalContext = {
    runId: RUN_ID, encounterId: state.id, state, history: journal.records, bindings: [],
    viewer: { userId: user.id, isGm: Boolean(user.is_gm), isCurrentMember: true },
    profilesByTemplateId: journal.profiles,
  };
  const plan = planReversal(context, expected);
  if (!plan.ok) return plan;
  return { ok: true as const, restore: plan.restore, isQuiet: false, pcAuthority: authority,
    operationIds: new Set(plan.preview.targets.map(target => target.operationId)), redo: plan.preview.kind === "redo",
    append: async (operation: EncounterOperation) => {
    const { kind, targets } = plan.preview;
    for (const row of journal.records) {
      if (!targets.some(target => target.operationId === row.operationId)) continue;
      row.lastReversalId = operation.operationId;
      row.isEffective = kind === "redo";
    }
    journal.records.push({ ...journal.records[0], ...operation, actorUserId: user.id, source: "gm", kind, runId: RUN_ID,
      appliedEvents: [], changes: [], isEffective: true, lastReversalId: null, reversal: { kind, targets } });
  } } satisfies Awaited<ReturnType<typeof prepareReversal>>;
}

class JournalEngine extends RecordingEncounterEngine {
  readonly actions: NewAction[] = [];
  constructor(state: DnD5eEncounterState, readonly journal: Journal) {
    super(state, async ids => ids.map(id => combatProfile(id, { role: isPc(id) ? "pc" : "creature" })));
  }

  private copy?: { of: DnD5eEncounterState; board: DnD5eEncounterState };

  /** One copy per accepted operation, shared by every reader. A run reads the board several times per
   * step, and an accepted operation replaces the engine's board instead of editing it. */
  override snapshot(): DnD5eEncounterState {
    if (this.copy?.of !== this.state) this.copy = { of: this.state, board: super.snapshot() };
    return this.copy.board;
  }

  /** The properties read the engine's board, never the saved ones. */
  protected override async persistSnapshot(): Promise<void> {}

  protected override async beforeRequest(transaction?: SqlExecutor, executor?: DnD5eRequestExecutor) {
    if (!executor || !transaction) throw new Error("Missing request executor");
    executor.transaction = transaction;
    executor.canUseTemplates = async () => true;
    executor.campaign = { id: 1, active: true };
    // The stat blocks are in the database. Whether the hit still answers its turn is the executor's own check.
    executor.prepareDamage = async (_db, _state, _viewer, _campaign, request) => {
      const { encounterId, runId, source, recipients } = request;
      const prepared = prepareDamageRequest(request, { encounterId, runId, source, recipients: [...recipients] });
      if (!prepared) throw new Error("Refused hit");
      return prepared;
    };
    executor.preparePcAuthority = async () => authority;
    executor.actionStore = {
      ensureRun: async encounterId => ({ encounterId, runId: RUN_ID }),
      resetRun: async encounterId => ({ encounterId, runId: "next" }),
      currentRun: async () => null,
      append: async action => {
        this.actions.push(action);
        this.journal.records.push({ ...action, runId: RUN_ID, pcAuthority: [], isEffective: true, lastReversalId: null });
      },
    };
  }
}

/** Five members: a visible group of two, a hidden one and a parked one. Templates 100..104 exist.
 * With `markers`, the hidden and the parked member carry markers in every field a leak could use. */
function startingBoard(markers: boolean): DnD5eEncounterState {
  const hp = { maxHp: 12, currentHp: 12 };
  const condition = (name: string) => ({ name, duration: null, startedOnRound: null });
  const members: DnD5eEntityState[] = [
    encounterEntity(0, { ...hp, initiative: 18 }), encounterEntity(1, { ...hp, initiative: 15 }),
    encounterEntity(2, { ...hp, initiative: 12 }),
    encounterEntity(3, markers ? { initiative: 12, hidden: true, displayName: "ZZ-hidden-name", privateLabel: "ZZ-private-label",
      maxHp: 7777, currentHp: 7771, tempHp: 7773, conditions: [condition("ZZ-condition")] }
      : { ...hp, initiative: 12, hidden: true }),
    encounterEntity(4, markers ? { initiative: 7, displayName: "ZZ-reserve-name", privateLabel: "ZZ-reserve-label",
      maxHp: 8888, currentHp: 8881, tempHp: 8883 } : { ...hp, initiative: 7 }),
  ];
  const reminder = (count: number | null, side: "start" | "end", index: number) =>
    ({ id: index + 1, revision: 1, text: `Reminder ${index}`, round: 1, repeat: true, count, side });
  return { ...normalizeDnD5eEncounterState(encounterState(members)), schedule: { nextId: 7, due: [], done: [], edits: 0, reminders: [
    reminder(null, "start", 0), reminder(16, "end", 1), reminder(12, "start", 2), reminder(12, "end", 3),
    reminder(-1, "start", 4), reminder(null, "end", 5)] } };
}

export interface PlayOptions {
  markers?: boolean;
  /** Without this, correction steps are skipped, so a run holds only forward actions. */
  corrections?: boolean;
  tally?: Tally;
  /** A request that returns false is skipped, as if the executor had refused it. */
  allow?: (events: DnD5eEncounterEvent[]) => boolean;
  /** Give the first member a second turn at this count before the run begins. */
  extraTurn?: number;
  /** Begin with Start, so the first turn is on record too, and with no reminder written. */
  started?: boolean;
}

/** Requests that would show the hidden or parked member to players. */
export function revealsHidden(events: DnD5eEncounterEvent[]): boolean {
  return events.some(event => {
    if (event.type === "setHidden") return HIDDEN_IDS.includes(event.values.targetId) && !event.values.hidden;
    if (event.type !== "roster") return false;
    const { command } = event.values;
    if (command.type === "edit") return HIDDEN_IDS.includes(command.instanceId) && command.hidden === false;
    if (command.type === "deploy") return command.memberIds.some(id => HIDDEN_IDS.includes(id)) && !command.hidden;
    return false;
  });
}

export interface Played {
  engine: JournalEngine;
  start: DnD5eEncounterState;
  /** Every operation the real request path accepted, in order, with the state it produced. */
  accepted: { operation: EncounterOperation; after: DnD5eEncounterState }[];
  /** Forward actions only, as the action store would hold them. */
  actions: ActionRecord[];
  /** The whole run, corrections included. */
  records: ActionRecord[];
}

// Only these are the server saying no. Anything else (a TypeError, a bad state) fails the property.
const isRefusal = (error: unknown): error is Error => error instanceof Error &&
  !(error instanceof TypeError || error instanceof RangeError || error instanceof ReferenceError);

/** Run the steps through the real engine. A request the executor refuses is skipped and counted,
 * so a sequence is whatever the server accepts. */
export async function play(steps: Step[], options: PlayOptions = {}): Promise<Played> {
  const tally = options.tally ?? newTally();
  const journal = new Journal();
  active = journal;
  const names = new Map(options.markers ? [[103, "ZZ-template-103"], [104, "ZZ-template-104"]] : []);
  let board = startingBoard(Boolean(options.markers));
  if (options.started) {
    board = { ...board, phase: "setup", currentRound: 0, schedule: undefined };
    DnD5eEventProcessor.applyEvent(board, { type: "startCombat", values: { blanksLast: true } });
  }
  const engine = new JournalEngine(options.extraTurn === undefined ? board
    : withExtraTurn(rosterState(board), 0, options.extraTurn), journal);
  const profile = (id: number) => combatProfile(id, { role: isPc(id) ? "pc" : "creature", ...(names.has(id) ? { name: names.get(id)! } : {}) });
  for (let id = 100; id < 140; id++) journal.profiles.set(id, profile(id));
  const accepted: Played["accepted"] = [];
  // The GM judges a move in or out of the grave on the board of that moment.
  const judged = (events: DnD5eEncounterEvent[]) =>
    events.some(event => event.type === "moveToGrave" || event.type === "restoreFromGrave") ? engine.snapshot().version : undefined;
  const dispatch = (events: DnD5eEncounterEvent[], baseVersion = judged(events)) =>
    engine.dispatch(encounterRequest(events, baseVersion === undefined ? {} : { baseVersion }), gm);

  const setup = (command: object) => dispatch([{ type: "roster",
    values: { expectedVersion: engine.snapshot().version, command: command as never } }]);
  // Zero HP buries a creature on its own, so burial arrives as a generated consequence of a hit.
  await dispatch([{ type: "updateEncounterSettings", values: { patch: { automation: { zeroHpTransfer: "auto" } } } }]);
  await setup({ type: "group", name: "Pack", memberIds: [1, 2], rollerId: 1 });
  await setup({ type: "park", memberIds: [4] });
  const start = engine.snapshot();
  const setupRecords = journal.records.length;
  const setupActions = engine.actions.length;
  let nextTemplateId = 105;

  /** Returns whether the server accepted it. */
  async function send(label: string, events: DnD5eEncounterEvent[], baseVersion?: number): Promise<boolean> {
    if (options.allow?.(events) === false) return false;
    const before = engine.snapshot();
    try {
      const operation = await dispatch(events, baseVersion);
      const after = engine.snapshot();
      accepted.push({ operation, after });
      bump(tally.accepted, label);
      note(before, operation, after);
      return true;
    } catch (error) {
      if (!isRefusal(error)) throw error;
      bump(tally.refused, `${label}: ${error.message.slice(0, 60)}`);
      return false;
    }
  }

  function note(before: DnD5eEncounterState, operation: EncounterOperation, after: DnD5eEncounterState) {
    if (after.effects?.pending.length) tally.pendingReached++;
    if (after.effects?.dueDamage) tally.damageDue++;
    if (after.effects?.dueDamage?.some(due => due.former)) tally.formerDue++;
    if (operation.appliedEvents[0]?.type === "nextTurn" && currentSlot(rosterState(after))?.id === "extra:0") tally.extraTurns++;
    if (operation.appliedEvents.some(event => event.type === "effectChange" &&
        (event.values.kind === "resolution" || (event.values.kind === "turn" && event.values.results.length)))) tally.resolved++;
    if (after.effects?.applications.some(application => application.buried?.length && !application.snapshot.concentration &&
        application.recipients.some(recipient => after.entityStates.find(row => row.instanceId === recipient.instanceId)
          ?.inGrave === false))) tally.buriedTimedSource++;
    const sourceDead = before.effects?.applications.some(application => typeof application.source === "number" &&
      before.entityStates.find(row => row.instanceId === application.source)?.inGrave);
    if (sourceDead && operation.appliedEvents.some(event => event.type === "setInitiative" ||
        (event.type === "rosterChange" && event.values.type === "initiative"))) tally.initiativeWhileSourceDead++;
  }

  const step = (kind: Step["kind"], pick = 0, pick2 = 0, flag = false): Step =>
    ({ kind, pick, pick2, amount: 3, flag, variant: 0 });
  async function run(label: string, planned: Step, fallbackState = engine.snapshot()): Promise<boolean> {
    const resolved = resolveStep(fallbackState, planned, nextTemplateId);
    if (!resolved) return false;
    const ok = await send(label, resolved.events, resolved.baseVersion);
    if (ok && planned.kind === "addCreature") nextTemplateId++;
    return ok;
  }
  const inPlay = () => engine.snapshot().entityStates.filter(row => !row.inGrave && !row.inReserve);

  async function correct(planned: Step): Promise<boolean> {
    if (!options.corrections) return false;
    const kind = planned.kind as "undo" | "redo" | "rewind";
    const rows = journal.records.slice(setupRecords).filter(row => !row.reversal &&
      (kind === "redo" ? !row.isEffective : row.isEffective));
    const row = rows.length ? rows[planned.pick % rows.length] : undefined;
    if (!row && kind === "redo") {
      // Nothing is undone yet: take one action back, then bring it forward again.
      return await correct({ ...planned, kind: "undo" }) && correct(planned);
    }
    if (!row) return false;
    const state = engine.snapshot();
    const preview = previewReversal({ runId: RUN_ID, encounterId: state.id, state, history: journal.records, bindings: [],
      viewer: { userId: gm.id, isGm: true, isCurrentMember: true }, profilesByTemplateId: journal.profiles }, kind, row.operationId);
    if (!preview.ok) { bump(tally.correctionRefusals, `${kind}: ${preview.reason}`); return false; }
    const ok = await send(kind, [{ type: "history", values: preview.preview }]);
    if (ok) bump(tally.corrections, kind);
    return ok;
  }

  // A repeat save that falls due at the end of the target's turn: apply it, advance until it queues,
  // and resolve it when the step says so.
  async function saveMacro(planned: Step) {
    const members = inPlay();
    const target = members[planned.pick % members.length];
    if (!target) return false;
    const applied = await send("saveMacro", [{ type: "effect", values: { type: "apply", source: "manual",
      targets: [{ instanceId: target.instanceId }], preset: PRESETS[2] } }], engine.snapshot().version);
    if (!applied) return false;
    for (let turn = 0; turn < 8 && !engine.snapshot().effects?.pending.length; turn++) {
      if (!await run("nextTurn", step("nextTurn"))) break;
    }
    if (planned.flag && engine.snapshot().effects?.pending.length) {
      await run("resolveSave", step("resolveSave", 0, 0, planned.pick2 % 2 === 0));
    }
    return true;
  }

  // A timed, non-concentration effect from a source that then falls, with two recipients who stay up.
  async function sourceMacro(planned: Step) {
    const members = inPlay();
    if (members.length < 3) return false;
    const source = members[planned.pick % members.length];
    const recipients = members.filter(row => row !== source).slice(planned.pick2 % 2).slice(0, 2);
    const applied = await send("sourceMacro", [{ type: "effect", values: { type: "apply", source: source.instanceId,
      targets: recipients.map(row => ({ instanceId: row.instanceId })), preset: PRESETS[4] } }], engine.snapshot().version);
    if (!applied) return false;
    await send("bury", [{ type: "moveToGrave", values: { targetId: source.instanceId } }]);
    if (planned.flag) await run("nextTurn", step("nextTurn"));
    await send("setInitiative", [{ type: "setInitiative", values: { targetId: recipients[0].instanceId, initiative: 9 + planned.amount } }]);
    if (planned.pick2 % 3) await send("unbury", [{ type: "restoreFromGrave", values: { targetId: source.instanceId, hp: 5 } }]);
    return true;
  }

  // Damage that falls due: when nothing is owed, apply an effect that asks for it and play on until it does.
  async function settle(planned: Step, hit: boolean) {
    const owed = () => {
      const state = engine.snapshot();
      return (state.effects?.dueDamage ?? []).flatMap(({ id, applicationId }) => {
        const found = linkedDamage(state.effects, state, { applicationId, dueId: id });
        return found?.open.length ? [{ id, found }] : [];
      });
    };
    if (!owed().length) {
      const members = inPlay();
      const source = members[planned.pick % members.length];
      const targets = members.filter(row => row !== source).slice(0, 2).map(row => ({ instanceId: row.instanceId }));
      if (!targets.length || !await send("applyEffect", [{ type: "effect", values: { type: "apply", source: source.instanceId, targets,
        preset: { name: "Burning", damageTiming: { anchor: "source", boundary: "end" } } } }], engine.snapshot().version)) return false;
      for (let turn = 0; turn < 8 && !owed().length; turn++) {
        if (!await run("nextTurn", step("nextTurn"))) return false;
      }
    }
    const rows = owed();
    const row = rows[planned.pick2 % (rows.length || 1)];
    if (!row) return false;
    const { app, open } = row.found;
    if (!hit) {
      return send("noDamage", [{ type: "effect", values: { type: "noDamage", dueId: row.id,
        recipientIds: open.slice(0, planned.flag ? 1 : undefined).map(({ id }) => id) } }]);
    }
    const member = (instanceId: number) => ({ instanceId,
      templateId: engine.snapshot().entityStates.find(entry => entry.instanceId === instanceId)!.templateId });
    const values: DamageRequest = {
      encounterId: engine.snapshot().id, runId: RUN_ID, link: { applicationId: app.id, dueId: row.id },
      ...(typeof app.source === "number" ? { source: member(app.source), actionSource: { kind: "combatant", instanceId: app.source } }
        : { source: null, actionSource: { kind: "unknown" } }),
      mode: "rolled", expression: String(planned.amount + 1), portions: [{ amount: planned.amount + 1, damageType: null }],
      recipients: open.map(({ instanceId }, index) => ({ recipient: member(instanceId),
        share: index && planned.flag ? "zero" : "full", facts: { targetId: instanceId, status: "known", defenses: [] } })),
    };
    const ok = await send("linkedHit", [{ type: "reviewDamage", values }]);
    if (ok && open.length > 1 && planned.flag) tally.partlySettled++;
    return ok;
  }

  // A step that has nothing to act on first builds what it needs, through the same requests.
  async function concentrate(planned: Step) {
    const members = inPlay();
    const holder = members[planned.pick % members.length];
    const other = members.find(row => row !== holder);
    if (!holder || !other) return false;
    return send("concentrate", [{ type: "effect", values: { type: "apply", source: holder.instanceId,
      targets: [{ instanceId: other.instanceId }], preset: PRESETS[1], concentration: "replace" } }], engine.snapshot().version);
  }

  for (const planned of steps) {
    switch (planned.kind) {
      case "endConcentration":
        if (!engine.snapshot().entityStates.some(row => row.isConcentrating)) await concentrate(planned);
        await run(planned.kind, planned);
        break;
      case "resolveSave":
        if (!engine.snapshot().effects?.pending.length) await saveMacro({ ...planned, flag: true });
        else await run(planned.kind, planned);
        break;
      case "undo": case "redo": case "rewind": await correct(planned); break;
      case "saveMacro": await saveMacro(planned); break;
      case "sourceMacro": await sourceMacro(planned); break;
      case "linkedHit": await settle(planned, true); break;
      case "noDamage": await settle(planned, false); break;
      default: await run(planned.kind, planned);
    }
  }
  const actions = engine.actions.slice(setupActions).map((action): ActionRecord =>
    ({ ...action, runId: RUN_ID, pcAuthority: [], isEffective: true, lastReversalId: null }));
  return { engine, start, accepted, actions,
    records: journal.records.slice(setupRecords) };
}

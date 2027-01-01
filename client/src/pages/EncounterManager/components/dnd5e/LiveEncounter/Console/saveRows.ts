import { linked, recipientEffect } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { EffectsState, PendingEffect } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import { possessive } from "shared/domain/encounters/dnd5e/combat/rosterSharing.js";
import { isExtraTurn } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import type { SlotId } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import type { EncounterViewer } from "shared/domain/encounters/dnd5e/view.js";
import { rollNotes, rollText, type RollCard } from "shared/domain/dnd5e/rollNumbers.js";
import { rollChoice, savingThrow, type D20, type SaveReasons } from "../../Shared/UseAction/saves.js";
import { knownSource } from "../../Shared/Effects/causes.js";
import { memberLabel, shownEffectName } from "../../Shared/Effects/useEffectPicker.js";
import { copyTag } from "../../Shared/turnText.js";

/** One check in the words of one viewer. Two that would read the same differ in `apart`. */
export interface SaveText {
  who: string;
  /** What asks: the end of a turn, or a hit on somebody who concentrates. */
  when: string;
  round?: number;
  what: string;
  /** Ability, modifier and DC. */
  check: string;
  apart?: string;
  /** All of it in one line. */
  label: string;
}

export interface SaveRow extends SaveText {
  prompt: PendingEffect;
  /** Finds this check again on another board, whatever IDs a new forecast gives it. See `saveKey`. */
  key: string;
  /** What an answer was given to. An answer holds only while this stands. */
  signature: string;
  /** Asked for only when the turn ends. Nothing of it is stored yet. */
  projected: boolean;
  /** What a pass or a failure leads to, by the rule alone. */
  rule: string;
  modifier?: string;
  /** A failure ends the concentration, and with it every later hit on it. */
  ends?: true;
  /** The modifier as a number, for a rolled d20. */
  bonus?: number;
  card?: RollCard;
  dice?: D20;
  reasons?: SaveReasons;
  guidance?: string;
  final?: boolean;
}

/**
 * Which check this is, within one run. A stored check is itself, by its ID. One that is only forecast borrows its ID
 * from whatever is allocated next, so it goes by the turn, the boundary, the effect, the recipient and the rule instead.
 */
export function saveKey({ id, applicationId, recipientId, save, saveIndex, turn }: PendingEffect, projected: boolean) {
  if (!projected) return `check-${id}`;
  const occurrence = turn && (turn.occurrence ?? `${turn.slotId}@${turn.round}`);
  const anchor = typeof save.anchor === "object" ? save.anchor.instanceId : save.anchor;
  return `rule-${applicationId}/${recipientId}/${saveIndex}/${anchor}-${save.boundary}/${occurrence}`;
}

const rulesOf = (effects: EffectsState, { applicationId, recipientId }: PendingEffect) => {
  const app = effects.applications.find(({ id }) => id === applicationId);
  const recipient = app?.recipients.find(({ id }) => id === recipientId);
  return app && recipient ? { saves: recipientEffect(app, recipient).saves, concentration: linked(app, recipient) } : undefined;
};

/** Everything an answer depends on besides which check it is. With another number of equal rules nobody can say which
 * of them a forecast check was, so that number counts too. */
function saveSignature(effects: EffectsState, prompt: PendingEffect, member: DnD5eEntity, modifier: string | undefined, projected: boolean, concentrationLoss: boolean, roll: unknown) {
  const { save, revision, instanceId } = prompt;
  const rules = rulesOf(effects, prompt), same = JSON.stringify(save);
  return JSON.stringify([revision, instanceId, save, modifier, member.controllerRevision,
    prompt.reason === "concentration" ? concentrationLoss : rules?.concentration,
    projected && rules?.saves.filter(rule => JSON.stringify(rule) === same).length, roll]);
}

/** What became of a check since it was answered, in the words of its row. `was` is the signature it had then. */
export function changeText(was: string, row: SaveRow) {
  const read = (signature: string) => {
    const [, , save, modifier] = JSON.parse(signature) as [unknown, unknown, PendingEffect["save"], string | null];
    return { dc: save.dc, modifier };
  };
  const [before, now] = [read(was), read(row.signature)];
  const what = row.prompt.reason === "concentration" ? "Concentration" : row.what, dc = (value: number | null) => value === null ? "manual" : String(value);
  const change = before.dc !== now.dc ? `${what} changed from DC ${dc(before.dc)} to ${dc(now.dc)}.`
    : before.modifier && now.modifier && before.modifier !== now.modifier
      ? `${possessive(row.who)} ${row.prompt.save.ability.toUpperCase()} modifier changed from ${before.modifier} to ${now.modifier}.` : `${what} changed.`;
  return `${change} Check ${possessive(row.who)} result again.`;
}

export function saveRule({ save, reason }: PendingEffect, concentrationLoss = true) {
  return reason === "concentration" ? (concentrationLoss ? "A failure ends concentration" : "A failure does not end concentration")
    : save.onSuccess === "endApplication" ? "A pass ends the whole effect"
    : save.onSuccess === "endRecipient" ? "A pass ends this target’s effect" : "Manual result";
}

export interface SaveReader {
  effects: EffectsState;
  /** Everybody this viewer is shown. */
  members: DnD5eEntity[];
  viewer: EncounterViewer;
  /** Whose turn it is, as this viewer may name it. */
  turnOwner?: (slotId: SlotId) => { name: string; memberIds: readonly number[] } | undefined;
  modifier?: (member: DnD5eEntity, prompt: PendingEffect) => string | undefined;
}

/** Names checks the one way every list of them does. */
export function saveTexts(prompts: PendingEffect[], reader: SaveReader): Map<number, SaveText> {
  const { effects, members, viewer, turnOwner, modifier } = reader;
  const texts = prompts.map(prompt => {
    const { applicationId, instanceId, reason, save, turn } = prompt;
    const member = members.find(m => m.instanceId === instanceId);
    const app = effects.applications.find(({ id }) => id === applicationId);
    const effect = app && shownEffectName(viewer, members, app);
    const copy = viewer.isGm && member && copyTag(member, members);
    const who = member ? `${memberLabel(member, viewer.isGm)}${copy ? ` ${copy.toLowerCase()}` : ""}` : "Unavailable combatant";
    let when = "Repeat save", what = `${effect ?? "Effect"} save`;
    if (reason === "concentration") {
      // The hit itself is not on record. Several are told apart by the order they came in.
      const hits = effects.pending.filter(other => other.reason === reason && other.instanceId === instanceId).sort((a, b) => a.id - b.id);
      when = `Concentration · ${hits.length > 1 ? `Hit ${hits.findIndex(({ id }) => id === prompt.id) + 1}` : "after a hit"}`;
      what = effect ?? "Manual concentration";
    } else if (turn) {
      const owner = turnOwner?.(turn.slotId);
      const own = owner?.memberIds.includes(instanceId) || turn.slotId === `actor:${instanceId}` || turn.slotId === `extra:${instanceId}`;
      const edge = save.boundary === "start" ? "Start" : "End", kind = isExtraTurn(turn.slotId) ? "extra turn" : "turn";
      // Of a turn a player is not shown, that it is an extra one is not told either.
      when = `${edge} of ${own ? kind : owner ? `${possessive(owner.name)} ${kind}` : `another ${viewer.isGm ? kind : "turn"}`}`;
    }
    const shown = member && modifier?.(member, prompt);
    const check = `${save.ability.toUpperCase()} ${shown ? `${shown} vs ` : ""}${save.dc === null ? "manual DC" : `DC ${save.dc}`}`;
    const from = app && knownSource({ members, viewer }, app);
    return { prompt, from, text: { who, when, what, check, ...(turn && { round: turn.round }) } };
  });
  type Named = typeof texts[number] & { apart?: string };
  const read = ({ text, apart }: Named) => [text.who, text.when, text.round && `Round ${text.round}`, text.what, text.check, apart].filter(Boolean).join(" · ");
  const alike = (list: Named[]) => Map.groupBy(list, read);
  const sourced = [...alike(texts).values()].flatMap((same): Named[] =>
    same.map(one => same.length > 1 && one.from ? { ...one, apart: `from ${one.from}` } : one));
  const named = [...alike(sourced).values()].flatMap(same => same.map((one, index) =>
    same.length > 1 ? { ...one, apart: [one.apart, `${index + 1} of ${same.length}`].filter(Boolean).join(" · ") } : one));
  return new Map(named.map(one => [one.prompt.id, { ...one.text, ...(one.apart && { apart: one.apart }), label: read(one) }]));
}

/** The stored checks and those the end of this turn will ask for, for whom this viewer may answer. */
export function saveRows(effects: EffectsState, due: PendingEffect[], members: DnD5eEntity[], gm: boolean,
  exact: (member: DnD5eEntity) => boolean, concentrationLoss = true, sources: DnD5eEntity[] = members,
  viewer: EncounterViewer = { userId: undefined, isGm: gm }, turnOwner?: SaveReader["turnOwner"]): SaveRow[] {
  const actors = new Map(members.map(m => [m.instanceId, m]));
  const stored = new Set(effects.pending.map(p => p.id));
  const checks = [...effects.pending, ...due.filter(p => !stored.has(p.id))].filter(p => actors.has(p.instanceId));
  const rolls = new Map(checks.flatMap(prompt => {
    const member = actors.get(prompt.instanceId)!;
    if (!exact(member)) return [];
    const app = effects.applications.find(row => row.id === prompt.applicationId);
    const concentration = prompt.reason === "concentration";
    const heightened = !concentration && app?.recipients.find(row => row.id === prompt.recipientId)?.heightened;
    return [[prompt.id, savingThrow(member, prompt.save.ability, !concentration && app?.preset?.kind === "spell", { concentration, heightened })] as const];
  }));
  const modifier = (_: DnD5eEntity, { id }: PendingEffect) => {
    const card = rolls.get(id)?.card;
    return card && rollText(card);
  };
  const texts = saveTexts(checks, { effects, members: sources, viewer, turnOwner, modifier });
  return checks.map((prompt): SaveRow => {
    const member = actors.get(prompt.instanceId)!, projected = !stored.has(prompt.id);
    const roll = rolls.get(prompt.id), card = roll?.card;
    const dice = gm ? roll?.dice : undefined;
    const shown = modifier(member, prompt);
    const guidance = [!gm && roll?.reasons && rollChoice({ ...roll.reasons, player: false }).text, roll?.outcome ? roll.detail : roll?.rule, card && rollNotes(card, !dice || prompt.save.dc === null)].filter(Boolean).join(" · ");
    return { ...texts.get(prompt.id)!, prompt, projected, key: saveKey(prompt, projected),
      signature: saveSignature(effects, prompt, member, shown, projected, concentrationLoss, [card?.calls, roll?.rule, roll?.outcome, roll?.reasons]),
      reasons: roll?.reasons,
      rule: saveRule(prompt, concentrationLoss), guidance, card, dice, modifier: shown, bonus: card?.total,
      final: !!(card?.dice.length || card?.calls.length),
      ...(prompt.reason === "concentration" && concentrationLoss && { ends: true as const }) };
  }).sort((a, b) => priority(a) - priority(b));
}

function priority({ prompt }: SaveRow) {
  return prompt.status === "deferred" ? 2 : prompt.reason === "concentration" ? 0 : 1;
}

/** Rows that share a heading: the saves of one rule, or every hit on one concentration. */
export function groupChecks(rows: SaveRow[]) {
  const groups = Map.groupBy(rows, ({ prompt: { applicationId, instanceId, reason, save, status } }) =>
    JSON.stringify(reason === "concentration" ? [reason, instanceId] : [applicationId, save, status]));
  for (const [key, group] of groups) {
    if (group[0].prompt.reason === "concentration") groups.set(key, group.toSorted((a, b) => a.prompt.id - b.prompt.id));
  }
  return groups;
}

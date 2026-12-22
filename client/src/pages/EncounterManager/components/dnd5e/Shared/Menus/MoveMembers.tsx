import { useId, useRef, useState } from "react";
import {
  defaultGroupName, modifierOptions, modifiersDiffer, resolveMembership, sharedScore, standingRoller, type MembershipRequest,
} from "shared/domain/encounters/dnd5e/combat/rosterSharing.js";
import { Foot, Heading, ModifierChoice, Outcome, ScoreChoice } from "./SharedTurnParts.js";
import {
  alike, extraLabel, poolsCredit, refusals, showScore, turnChanges, turnName, turnsOf, type SharedTurnRequest, type SharingBoard,
} from "./sharedTurns.js";
import { SendFailure, type useRosterSend } from "./useRosterSend.js";
import styles from "./SharedTurnDialog.module.css";

const count = (turns: number) => `${turns} ${turns === 1 ? "turn" : "turns"}`;

/** Chooses members of one shared turn and where they go, showing every turn that results before one change is sent. */
export function MoveMembers({ board, request, send, onLatest, cancel }: {
  board: SharingBoard;
  request: Extract<SharedTurnRequest, { kind: "move" }>;
  send: ReturnType<typeof useRosterSend>;
  onLatest: (ids: readonly number[]) => void;
  cancel: () => void;
}) {
  const { state, facts, members, nameOf, numberOf } = board;
  const fieldId = useId();
  const [picked, setPicked] = useState<readonly number[]>(request.memberIds);
  const anchor = useRef<number | undefined>(request.memberIds.at(-1));
  const [route, setRoute] = useState("group");
  const [keep, setKeep] = useState<number | null>();
  const [modifier, setModifier] = useState<number>();
  const turns = turnsOf(board, state);
  const source = turns.find(turn => turn.group?.id === request.groupId);
  if (!source?.group) return <>
    <p role="alert" className={styles.alert}>This shared turn is no longer on the board.</p>
    <Foot basis="No changes" detail=""><button type="button" onClick={cancel}>Close</button></Foot>
  </>;
  const { group, members: all } = source;
  const order = all.map(member => member.instanceId);
  const chosen = order.filter(id => picked.includes(id));
  const n = chosen.length;
  const same = alike(all);
  const number = (id: number) => { const member = members.get(id)!; return same && numberOf(member) || nameOf(member); };
  const others = turns.filter(turn => turn.group && turn.group.id !== group.id && turn.members[0].inReserve === all[0].inReserve);
  const target = others.find(turn => turn.key === route);
  const newGroup = n > 1 && n < all.length;
  const separate = !target && (route === "separate" || !newGroup);
  const moved = chosen.map(id => members.get(id)!);
  const rule = target && n ? sharedScore(state, chosen, target.group, facts) : undefined;
  const total = rule?.choices && (keep === null || rule.choices.includes(keep!)) ? keep : undefined;

  const forming = n > 0 && !target && !separate;
  // A new turn is asked what any new turn is. The first eligible member rolls unless the GM picks another.
  const options = forming ? modifierOptions(state, chosen, facts) : [];
  const roller = options.find(option => option.templateId === modifier) ?? options[0];
  const command: MembershipRequest = target ? { type: "join", groupId: target.group!.id, memberIds: chosen, ...(total !== undefined && { initiative: total }) }
    : separate ? { type: "split", memberIds: chosen }
      : { type: "group", memberIds: chosen, name: defaultGroupName(state.roster.groups, moved.map(member => member.templateId), facts),
        rollerId: roller?.rollerId ?? standingRoller(state, chosen, facts) };
  const waiting = !!rule?.choices && total === undefined;
  const result = n ? resolveMembership(state, waiting ? { ...command, initiative: null } as MembershipRequest : command, facts) : undefined;
  const after = result && "board" in result ? result.board : undefined;
  const pooled = after && !separate && poolsCredit(after, chosen[0], facts);
  // Every turn this touches, and the other shared turns of the same creature, whose names differ by one letter.
  const related = (turn: typeof source) => turn.members.some(member => order.includes(member.instanceId)) || turn.key === route ||
    (same && turn.members.length > 1 && alike(turn.members) && turn.members[0].templateId === all[0].templateId);
  const listed = turns.filter(related);
  const resulting = after ? turnsOf(board, after).filter(related) : listed;
  const notices = after ? [...turnChanges(board, after, group), ...(target ? turnChanges(board, after, target.group!) : [])] : [];
  const pc = moved.find(member => member.role === "pc");

  function toggle(id: number, range: boolean) {
    const from = anchor.current === undefined ? -1 : order.indexOf(anchor.current);
    if (range && from >= 0) {
      const to = order.indexOf(id);
      setPicked([...new Set([...picked, ...order.slice(Math.min(from, to), Math.max(from, to) + 1)])]);
    } else {
      setPicked(picked.includes(id) ? picked.filter(other => other !== id) : [...picked, id]);
      anchor.current = id;
    }
    setKeep(undefined);
  }
  const explain = !n ? "Shift selects a range."
    : target ? rule?.choices ? waiting ? "Players entered different totals." : "The total you chose applies to the whole turn."
      : rule?.reason === "pcBlank" ? "A player has no initiative yet, so the turn is blank."
      : rule?.reason === "pcKept" ? `The player’s ${showScore(rule.initiative)} stays.`
        : target.score === null ? `Selected members share ${turnName(target)}’s blank turn.` : `Selected members take ${turnName(target)}’s ${target.score}.`
      : pc && source.score !== null ? "A player keeps the total they entered. Other new turns are blank." : "New turns start without a score.";

  return <form className={styles.form} onSubmit={event => {
    event.preventDefault();
    if (after && !waiting && !send.busy) void send.send([command]);
  }}>
    <Heading kicker="Preparation · Manage members" title={group.name}>
      {all.length} combatants · <strong>Initiative {showScore(source.score)}</strong>
    </Heading>
    <div className={styles.selbar}>
      <span aria-live="polite">{n} selected{n > 0 && n < 5 && same ? ` · ${chosen.map(number).join(", ")}` : ""}</span>
      <button type="button" disabled={!n} onClick={() => { setPicked([]); anchor.current = undefined; setKeep(undefined); }}>Clear</button>
    </div>
    <div className={styles.members} role="group" aria-label={`Members of ${group.name}`} data-mixed={!same || undefined}>
      {all.map(member => <button key={member.instanceId} type="button" aria-pressed={chosen.includes(member.instanceId)}
        aria-label={`${nameOf(member)}${extraLabel(member) ? `, ${member.privateLabel ? "GM label" : "shown as"} ${extraLabel(member)}` : ""}, ${member.currentHp} of ${member.maxHp} HP`}
        onClick={event => toggle(member.instanceId, event.shiftKey)}
        onKeyDown={event => {
          if (!event.shiftKey || (event.key !== "Enter" && event.key !== " ")) return;
          event.preventDefault();
          toggle(member.instanceId, true);
        }}>
        <b><strong>{number(member.instanceId)}</strong><em>{extraLabel(member)}</em></b>
        <small>{member.currentHp} / {member.maxHp} HP</small>
      </button>)}
    </div>
    <div className={styles.routing}>
      <label htmlFor={`${fieldId}-route`}>Move to</label>
      <select id={`${fieldId}-route`} disabled={!n} value={target ? route : separate ? "separate" : "group"}
        onChange={event => { setRoute(event.target.value); setKeep(undefined); }}>
        <option value="group" disabled={!newGroup}>One new group</option>
        <option value="separate">{n === 1 ? "An independent turn" : "Separate turns"}</option>
        {others.map(turn => <option key={turn.key} value={turn.key}>{turn.members.length === 1 ? `${turn.group!.name} · ${turnName(turn)}` : turnName(turn)} · {turn.score === null ? "No initiative" : `Initiative ${turn.score}`}</option>)}
      </select>
    </div>
    {rule && <ScoreChoice rule={rule} value={total} onChange={setKeep} />}
    {modifiersDiffer(options) && <ModifierChoice options={options} value={roller?.templateId} onChange={setModifier} />}
    <Outcome board={board} turns={resulting} moving={chosen} pending={waiting ? chosen[0] : undefined} />
    {notices.length > 0 && <div className={styles.alert} role="status">{notices.map(text => <p key={text}>{text}</p>)}</div>}
    {result && "refusal" in result && result.refusal === "unavailable" && <p className={styles.alert} role="alert">{refusals.unavailable}</p>}
    <SendFailure send={send} onLatest={() => onLatest([...order, ...target?.group?.memberIds ?? []])} />
    <Foot basis={!n ? "Choose members to move" : !after || waiting ? "Choose a total" : `${count(listed.length)} → ${count(resulting.length)}`} detail={`${after && !separate ? `${pooled ? "Group" : "Individual"} credit · ` : ""}${explain}`}>
      <button type="button" onClick={cancel}>Cancel</button>
      <button type="submit" className={styles.primary} disabled={!after || waiting || send.busy}>{n ? `Move ${n} ${n === 1 ? "member" : "members"}` : "Move"}</button>
    </Foot>
  </form>;
}

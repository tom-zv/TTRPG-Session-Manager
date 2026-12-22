import { useId, useState } from "react";
import { FiArrowRight } from "react-icons/fi";
import {
  defaultGroupName, modifierOptions, modifiersDiffer, resolveMembership, rollingModifier, sharedScore, standingRoller, type MembershipRequest, type SharedScore,
} from "shared/domain/encounters/dnd5e/combat/rosterSharing.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { Foot, Heading, ModifierChoice, Outcome, Person, ScoreChoice, Timing } from "./SharedTurnParts.js";
import {
  blankPlayer, gmName, isShared, listed, modifierName, poolsCredit, possessive, refusals, reviewed, showScore, turnChanges, turnName, turnsAfter, turnsOf, turnTiming,
  type SharedTurnRequest, type SharingBoard,
} from "./sharedTurns.js";
import { useReviewSend, type Sending } from "./useReviewSend.js";
import styles from "./SharedTurnDialog.module.css";

const SIDES = { party: "Party", ally: "Allies", enemy: "Enemies", neutral: "Neutral" } as const;

interface Choices { name: string; modifier: number | undefined; keep: number | null | undefined; partner: string; stays: number | undefined }

/** What the choices so far come to on one board. */
function planShare(board: SharingBoard, request: Extract<SharedTurnRequest, { kind: "share" }>, { name, modifier, keep, partner, stays }: Choices) {
  const { state, facts, members } = board;
  const live = state.phase === "running";
  const turns = turnsOf(board, state);
  const asked = request.memberIds.filter(id => members.has(id));
  const reserve = !!members.get(asked[0])?.inReserve;
  const partners = request.pick ? turns.filter(turn => !!turn.members[0].inReserve === reserve && !turn.members.some(member => asked.includes(member.instanceId))) : [];
  const other = partners.find(turn => turn.key === partner);
  const ids = [...asked, ...other?.members.map(member => member.instanceId) ?? []];
  const wholes = turns.filter(turn => turn.group && turn.members.length > 1 && turn.members.every(member => ids.includes(member.instanceId)));
  const named = request.groupId === undefined ? undefined : state.roster.groups.find(group => group.id === request.groupId);
  const groups = named ? [named] : wholes.flatMap(turn => turn.group ?? []);
  // A turn picked as the other one is where these go. The GM may keep their own turn instead.
  const destination = groups.find(group => group.id === stays) ?? groups.find(group => `group:${group.id}` === partner) ?? groups[0];
  // Roster order decides the first member and the default representative.
  const moving = state.entityStates.filter(member => ids.includes(member.instanceId) && !destination?.memberIds.includes(member.instanceId))
    .map(member => member.instanceId);
  const all = [...(destination?.memberIds ?? []), ...moving].flatMap(id => members.get(id) ?? []);
  const ready = moving.length > 0 && all.length > 1;

  // In play a new turn takes the place and total of the turn picked, so its combatant stands for it.
  const options = destination || live ? [] : modifierOptions(state, moving, facts);
  const chosen = options.find(option => option.templateId === modifier) ?? options[0];
  const rule: SharedScore = live ? { initiative: turns.find(turn => turn.group && turn.group === destination)?.score ?? other?.score ?? null }
    : sharedScore(state, moving, destination, facts);
  const total = rule.choices ? rule.choices.includes(keep!) || keep === null ? keep : undefined : rule.initiative;
  const fallback = defaultGroupName(state.roster.groups, moving.flatMap(id => members.get(id)?.templateId ?? []), facts);
  const command: MembershipRequest = {
    ...(destination ? { type: "join" as const, groupId: destination.id, memberIds: moving } : {
      type: "group" as const, memberIds: moving, name: name.trim() || fallback,
      rollerId: live && other ? other.members[0].instanceId : chosen?.rollerId ?? standingRoller(state, moving, facts),
    }),
    ...(rule.choices && total !== undefined && { initiative: total }),
  };
  // While a total is still to be chosen, who ends up where is already known.
  const result = ready ? resolveMembership(state, rule.choices && total === undefined ? { ...command, initiative: null } : command, facts) : undefined;
  return { turns, asked, partners, other, ids, groups, destination, moving, all, ready, options, chosen, rule, total, fallback, command, result };
}

const turnKeys = ({ turns, asked }: Pick<ReturnType<typeof planShare>, "turns" | "asked">) =>
  asked.map(id => turns.find(turn => turn.members.some(member => member.instanceId === id))?.key).join();

/** Reviews one new shared turn, or combatants joining one that exists, before a single change is sent. */
export function ShareTurn({ board, request, cancel, ...sending }: Sending & {
  board: SharingBoard;
  request: Extract<SharedTurnRequest, { kind: "share" }>;
  cancel: () => void;
}) {
  const { state, facts, nameOf } = board;
  const live = state.phase === "running";
  const fieldId = useId();
  const [name, setName] = useState("");
  const [modifier, setModifier] = useState<number>();
  const [keep, setKeep] = useState<number | null>();
  const [partner, setPartner] = useState("");
  const [stays, setStays] = useState(request.groupId);
  const choices = { name, modifier, keep, partner, stays };
  const plan = planShare(board, request, choices);
  const { turns, partners, ids, groups, destination, moving, all, ready, options, chosen, rule, total, fallback, command, result } = plan;
  // The turns of those asked for, as the review was opened on them.
  const [asked] = useState(() => turnKeys(plan));
  const sender = useReviewSend(sending, board, {
    outcome: at => { const next = planShare(at, request, choices); return reviewed(at, next.result, next.command); },
    moved: turnKeys(plan) !== asked || !!partner && !plan.other,
    ids,
  });
  const after = result && "board" in result ? result.board : undefined;
  const timing = result && turnTiming(board, result, command);
  const valid = !!after && total !== undefined;

  const before = turns.filter(turn => turn.members.some(member => all.includes(member)));
  const resulting = after ? turnsAfter(board, after, before) : [];
  const leavers = (turn: (typeof before)[number]) => turn.group?.id === destination?.id && destination ? [] : turn.members.filter(member => all.includes(member));
  const stayBehind = (turn: (typeof before)[number]) => turn.group?.id !== destination?.id && turn.members.some(member => !all.includes(member));
  const pcs = all.filter(member => member.role === "pc");
  // A total goes with the members who bring it. A turn that stays keeps its own.
  const lost = total === undefined ? [] : before.filter(turn => turn.score !== null && turn.score !== total);
  const replaced = lost.map(turn => `${possessive(stayBehind(turn) ? listed(leavers(turn).map(nameOf)) : turnName(turn))} ${turn.score}`).join(" and ");
  const are = lost.length > 1 ? "are" : "is";
  const kept = pcs.filter(member => before.find(turn => turn.members.includes(member))?.score === rule.initiative);
  const notices = [
    rule.reason === "pcBlank" && blankPlayer(listed(pcs.map(gmName)), replaced && `${replaced} ${are} cleared`),
    rule.reason === "pcKept" && `The total entered for ${listed(kept.map(gmName))} stays. It replaces ${replaced}.`,
    !rule.reason && destination && replaced && total !== null && `${replaced} ${are} replaced.`,
    !rule.reason && destination && replaced && total === null &&
      (rule.choices ? `${replaced} ${are} cleared.` : `${destination.name} has no initiative yet, so ${replaced} ${are} cleared.`),
    !rule.reason && !destination && !rule.choices && replaced && (live ? `${replaced} ${are} ${total === null ? "cleared" : "replaced"}.` : "The new turn starts blank."),
    ...(after ? before.flatMap(turn => turn.group ? turnChanges(board, after, turn.group) : []) : []),
  ].flatMap(text => text || []);
  const own = destination && rollingModifier(state, destination, facts);
  const note = destination ? `${destination.name} keeps its name${pcs.length ? "" : ", initiative"} and modifier${own && pcs.length === 0 ? ` (${modifierName(own)})` : ""}.`
    : pcs.length ? "No creature rolls for a turn with a player character. Enter its total at the table."
      : modifiersDiffer(options) ? "The modifier applies to future rolls only."
        : total === null ? "Initiative stays blank until you roll or enter a total." : undefined;
  const pooled = after && poolsCredit(after, moving[0], facts);
  const side = (["party", "ally", "enemy", "neutral"] as const).find(value => all.some(member => (member.affiliation ?? "enemy") === value)) ?? "enemy";
  const showScores = before.some(turn => turn.score !== null);
  const refused = result && "refusal" in result && result.refusal === "unavailable";

  return <form className={`${styles.form} ${live ? styles.live : ""}`} onSubmit={event => {
    event.preventDefault();
    if (valid) sender.send(command);
  }}>
    <Heading kicker={`${live ? `Round ${state.currentRound}` : "Preparation"} · ${SIDES[side]}`} title={destination && ready ? `Join ${destination.name}` : "Share a turn"}>
      {ready && <>{before.length} turns <FiArrowRight aria-label="become" /> <strong>{resulting.length > 1 ? `${resulting.length} turns` : "1 shared turn"}</strong></>}
    </Heading>
    {request.pick && <div className={styles.routing}>
      <label htmlFor={`${fieldId}-partner`}>Share with</label>
      <select id={`${fieldId}-partner`} value={partner} onChange={event => { setPartner(event.target.value); setStays(undefined); setKeep(undefined); sender.edited(); }}>
        <option value="">Choose a turn</option>
        {partners.map(turn => <option key={turn.key} value={turn.key}>{turnName(turn)}{isShared(turn) ? ` ×${turn.members.length}` : ""} · {turn.score === null ? "No initiative" : `Initiative ${turn.score}`}</option>)}
      </select>
    </div>}
    {groups.length > 1 && <fieldset className={styles.scores}>
      <legend>Which turn should they share?</legend>
      <div className={styles.choices}>
        {groups.map(group => <label key={group.id}>
          <input type="radio" name="stays" checked={group.id === destination.id} onChange={() => { setStays(group.id); setKeep(undefined); sender.edited(); }} />{group.name}
        </label>)}
      </div>
    </fieldset>}
    {!destination && <label className={styles.line}>Group name · GM only
      <input type="text" maxLength={PC_LIMITS.label} value={name} placeholder={fallback} autoComplete="off" onChange={event => setName(event.target.value)} />
    </label>}
    <div className={styles.list} role="group" aria-label={destination ? "Current turns" : "Combatants"} tabIndex={before.length > 6 || all.length > 6 ? 0 : undefined}>
      <div className={styles.cols}><span>{destination ? "Current turns" : "Combatant"}</span>{showScores && <span>Initiative</span>}</div>
      {before.flatMap(turn => destination && !stayBehind(turn) && turn.members.length > 1
        ? [<div key={turn.key} className={styles.row}>
          <details>
            <summary>{turnName(turn)} · {turn.members.length} combatants</summary>
            {turn.members.map(member => <Person key={member.instanceId} member={member} name={nameOf(member)} />)}
          </details>
          {showScores && <span className={styles.total}>{showScore(turn.score)}</span>}
        </div>]
        // Of a turn that stays, only the members taken along are listed.
        : turn.members.filter(member => all.includes(member)).map(member => <div key={member.instanceId} className={styles.row}>
          <Person member={member} name={nameOf(member)} from={stayBehind(turn) ? turnName(turn) : undefined} />
          {showScores && <span className={styles.total}>{showScore(turn.score)}</span>}
        </div>))}
    </div>
    {modifiersDiffer(options) && <ModifierChoice options={options} value={chosen?.templateId} onChange={setModifier} />}
    {ready && <ScoreChoice rule={rule} value={total} onChange={setKeep} />}
    {timing && <Timing timing={timing} />}
    {resulting.length > 1 && <Outcome board={board} turns={resulting} moving={moving} pending={total === undefined ? moving[0] : undefined} />}
    {ready && !timing?.blocked && notices.length > 0 && <div className={styles.alert} role="status">{notices.map(text => <p key={text}>{text}</p>)}</div>}
    {ready && !timing?.blocked && note && <p className={styles.note}>{note}</p>}
    {refused && <p className={styles.alert} role="alert">{refusals.unavailable}</p>}
    {sender.notice}
    <Foot basis={!ready ? request.pick ? "Choose a turn to share" : "Too few combatants are left" : timing?.blocked ? "No changes made" : total === undefined ? "Choose a total"
      : resulting.length > 1 ? destination ? `Joins ${destination.name}` : `New turn · ${name.trim() || fallback}` : `Initiative ${showScore(total)}`}
      detail={ready ? `${after ? `${pooled ? "Group" : "Individual"} credit · ` : ""}${all.length} separate HP pools` : "Each combatant keeps its own HP."}>
      <button type="button" onClick={cancel}>Cancel</button>
      <button type="submit" className={styles.primary} disabled={!valid || sender.held}>
        {destination && ready ? "Join group" : "Create group"}
      </button>
    </Foot>
  </form>;
}

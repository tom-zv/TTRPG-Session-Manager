import { useMemo, useRef, useState } from "react";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import Dialog from "src/components/Dialog/Dialog.js";
import type { DnD5eEncounterActions } from "src/pages/EncounterManager/services/dnd5e/DnD5eEncounterActions.js";
import { MoveMembers } from "./MoveMembers.js";
import { ShareTurn } from "./ShareTurn.js";
import { copyNames, readBoard, turnsOf, type PrepFacts, type SharedTurnRequest } from "./sharedTurns.js";
import type { MembershipRequest } from "shared/domain/encounters/dnd5e/combat/rosterSharing.js";
import type { Doubt } from "../useBoardDraft.js";
import { useRosterSend } from "./useRosterSend.js";
import styles from "./SharedTurnDialog.module.css";

interface Props {
  request: SharedTurnRequest;
  encounter: DnD5eEncounter;
  facts: PrepFacts | undefined;
  actions: DnD5eEncounterActions;
  /** The board cannot be changed now. */
  held: boolean;
  applied: () => void;
  cancel: () => void;
}

/** One reviewed change to who shares a turn. */
export function SharedTurnDialog(props: Props) {
  const { request, encounter, cancel } = props;
  return <Dialog isOpen onClose={cancel} title={request.kind === "share" ? "Share a turn" : "Manage members"} hideHeader className={styles.dialog}>
    {encounter.phase === "running" ? <LiveReview {...props} /> : <PrepReview {...props} />}
  </Dialog>;
}

const DOUBTS: Record<Doubt, string> = {
  unanswered: "No answer came, so the change could not be confirmed. These are the turns on the board now.",
  moved: "These turns changed on the board. Choose the members again.",
  disconnected: "The board may have changed while it was disconnected. Start again from what it shows now.",
};

/** In a running fight the review follows the board, because a turn that waits now may be over a moment later. */
function LiveReview({ request, encounter, facts, actions, held, applied, cancel }: Props) {
  const [draft, setDraft] = useState<{ id: number; told?: string }>({ id: 0 });
  const board = useMemo(() => readBoard(encounter, facts), [encounter, facts]);
  // A review that starts over takes only members it still offers. Any other would end it again at once.
  const source = request.kind === "move" ? turnsOf(board, board.state).find(turn => turn.group?.id === request.groupId) : undefined;
  const stillThere = request.memberIds.filter(id => source?.members.some(member => member.instanceId === id));
  const common = { board, cancel, live: { held, told: draft.told, done: applied,
    startOver: (doubt: Doubt) => setDraft({ id: draft.id + 1, told: DOUBTS[doubt] }),
    apply: (version: number, [command]: MembershipRequest[]) => actions.roster.apply(version, command) } };
  return request.kind === "share" ? <ShareTurn key={draft.id} {...common} request={request} /> : <MoveMembers key={draft.id} {...common} request={{ ...request, memberIds: stillThere }} />;
}

/**
 * A review in preparation. The review stays on the board it was opened
 * on, and a change to that board refuses it. The GM may then review the same choice on the latest board,
 * which names whoever was removed, buried or moved to or from reserve in the meantime.
 */
function PrepReview({ request, encounter, facts, actions, applied, cancel }: Props) {
  const [opened, setOpened] = useState(encounter);
  // Members of the review by the name and placement they had when they first belonged to it.
  const first = useRef(new Map<number, { name: string; inReserve: boolean }>());
  const reviewed = useRef(new Set<number>());
  const [gone, setGone] = useState<ReadonlyMap<number, string>>(new Map());
  const board = useMemo(() => readBoard(opened, facts, new Set(gone.keys())), [opened, facts, gone]);
  const send = useRosterSend(actions, opened.version, encounter.version, applied);
  const common = { board, cancel, prep: { send, onLatest: (ids: readonly number[]) => {
    for (const id of ids) reviewed.current.add(id);
    const { nameOf } = copyNames(opened.entities);
    for (const member of opened.entities) {
      if (reviewed.current.has(member.instanceId) && !first.current.has(member.instanceId)) first.current.set(member.instanceId, { name: nameOf(member), inReserve: !!member.inReserve });
    }
    setGone(new Map([...first.current].flatMap(([id, member]) => {
      const now = encounter.entities.find(other => other.instanceId === id);
      const where = !now ? "was removed" : now.inGrave ? "is in the grave now"
        : !!now.inReserve === member.inReserve ? undefined : now.inReserve ? "is in reserve now" : "is on the opening board now";
      return where ? [[id, `${member.name} ${where}.`]] : [];
    })));
    setOpened(encounter);
  } } };
  return <>
    {gone.size > 0 && <div className={styles.gone} role="status">{[...gone].map(([id, text]) => <p key={id}>{text}</p>)}</div>}
    {request.kind === "share" ? <ShareTurn {...common} request={request} /> : <MoveMembers {...common} request={request} />}
  </>;
}

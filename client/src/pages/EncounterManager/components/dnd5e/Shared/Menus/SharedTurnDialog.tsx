import { useMemo, useRef, useState } from "react";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import Dialog from "src/components/Dialog/Dialog.js";
import type { DnD5eEncounterActions } from "src/pages/EncounterManager/services/dnd5e/DnD5eEncounterActions.js";
import { MoveMembers } from "./MoveMembers.js";
import { ShareTurn } from "./ShareTurn.js";
import { copyNames, readBoard, type PrepFacts, type SharedTurnRequest } from "./sharedTurns.js";
import { useRosterSend } from "./useRosterSend.js";
import styles from "./SharedTurnDialog.module.css";

/**
 * One reviewed change to who shares a turn in preparation. The review stays on the board it was opened
 * on, and a change to that board refuses it. The GM may then review the same choice on the latest board,
 * which names whoever was removed, buried or moved to or from reserve in the meantime.
 */
export function SharedTurnDialog({ request, encounter, facts, actions, applied, cancel }: {
  request: SharedTurnRequest;
  encounter: DnD5eEncounter;
  facts: PrepFacts | undefined;
  actions: DnD5eEncounterActions;
  applied: () => void;
  cancel: () => void;
}) {
  const [opened, setOpened] = useState(encounter);
  // Everyone as first reviewed, including those who arrived on a later board, by the name they had then.
  const first = useRef(new Map<number, { name: string; inReserve: boolean }>());
  const reviewed = useRef(new Set<number>());
  const [gone, setGone] = useState<ReadonlyMap<number, string>>(new Map());
  const board = useMemo(() => readBoard(opened, facts, new Set(gone.keys())), [opened, facts, gone]);
  const send = useRosterSend(actions, opened.version, encounter.version, applied);
  const common = { board, send, cancel, onLatest: (ids: readonly number[]) => {
    for (const id of ids) reviewed.current.add(id);
    const { nameOf } = copyNames(opened.entities);
    for (const member of opened.entities) {
      if (!first.current.has(member.instanceId)) first.current.set(member.instanceId, { name: nameOf(member), inReserve: !!member.inReserve });
    }
    setGone(new Map([...first.current].filter(([id]) => reviewed.current.has(id)).flatMap(([id, member]) => {
      const now = encounter.entities.find(other => other.instanceId === id);
      const where = !now ? "was removed" : now.inGrave ? "is in the grave now"
        : !!now.inReserve === member.inReserve ? undefined : now.inReserve ? "is in reserve now" : "is on the opening board now";
      return where ? [[id, `${member.name} ${where}.`]] : [];
    })));
    setOpened(encounter);
  } };
  return <Dialog isOpen onClose={cancel} title={request.kind === "share" ? "Share a turn" : "Manage members"} hideHeader className={styles.dialog}>
    {gone.size > 0 && <div className={styles.gone} role="status">{[...gone].map(([id, text]) => <p key={id}>{text}</p>)}</div>}
    {request.kind === "share" ? <ShareTurn {...common} request={request} /> : <MoveMembers {...common} request={request} />}
  </Dialog>;
}

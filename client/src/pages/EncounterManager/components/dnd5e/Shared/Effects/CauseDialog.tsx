import { useRef, useState } from "react";
import Dialog from "src/components/Dialog/Dialog.js";
import { managedMember } from "./causes.js";
import { StatusDetails } from "./StatusDetails.js";
import styles from "./CauseView.module.css";
import type { Board } from "./useEffectPicker.js";

/** The one cause view of a board. It stays open while what it shows ends, also when that takes away the control that opened it. */
export function CauseDialog({ board }: { board: Board }) {
  const { managing } = board;
  const member = managing && managedMember(board, managing.instanceId);
  return member ? <Opened key={`${board.scope}/${managing.opening}`} board={board} member={member} managing={managing} /> : null;
}

function Opened({ board, member, managing }: { board: Board; member: Parameters<typeof StatusDetails>[0]["member"]; managing: NonNullable<Board["managing"]> }) {
  const { trigger, first, app } = managing;
  const back = useRef<HTMLElement | null>(trigger);
  // The tool the control stood in, which is where the reader still is when the control is gone.
  const [place] = useState(() => trigger.closest<HTMLElement>('[role="region"][tabindex]'));
  const start = useRef<HTMLElement | null>(null);
  const close = () => {
    board.closeManaging();
    if (!trigger.isConnected) setTimeout(() => {
      if (document.activeElement === document.body) (place?.isConnected ? place : board.heading.current)?.focus({ preventScroll: true });
    }, 0);
  };
  return <Dialog isOpen title="Active effects" onClose={close} initialFocusRef={start} returnFocusRef={back} className={styles.dialog}>
    <StatusDetails board={board} member={member} first={first} app={app} start={start} close={close} />
  </Dialog>;
}

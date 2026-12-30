import { useEffect, useRef, useState } from "react";
import { FiZap } from "react-icons/fi";
import type { ActionProposal } from "shared/DTO/actionProposals.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { controlsEntity } from "shared/domain/encounters/dnd5e/view.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { Button } from "src/components/Button/Button.js";
import { getUseReceipt } from "../../../api/dnd5e/encounters/historyApi.js";
import { useProposals, useSendProposal, type ProposalBoard } from "../../../api/dnd5e/encounters/query/useProposals.js";
import { memberLabel, type Board } from "../Shared/Effects/useEffectPicker.js";
import { ActionReview } from "../Shared/UseAction/ActionReview.js";
import { proposalOpening } from "../Shared/UseAction/openProposal.js";
import { proposalAction, proposalLine } from "../Shared/UseAction/proposalText.js";
import type { LiveEncounterController } from "./useLiveEncounterController.js";
import styles from "./PlayerProposals.module.css";

/** What a player sent to the GM: waiting, returned for changes, or just applied. None of it holds up play. */
export function PlayerProposals({ controller, board }: { controller: LiveEncounterController; board: Board }) {
  const runId = controller.isRunning && !controller.isHistory ? controller.run?.runId : undefined;
  const where = { campaignId: controller.campaignId, encounterId: controller.encounterId, runId };
  const { proposals, fresh, failed, retry } = useProposals(where);
  const own = proposals.filter(({ intent }) => controller.visibleEntities.some(member =>
    member.instanceId === intent.actor.instanceId && controlsEntity(controller.viewer, member)));
  const [viewing, setViewing] = useState<string>();
  const { applied, dismiss } = useApplied(where, own, fresh);
  const viewed = own.find(row => row.useId === viewing && row.status === "pending");
  if (viewing && fresh && !viewed) setViewing(undefined);
  const { targets } = board;
  const open = targets?.draft?.use?.proposal?.useId;
  if (!own.length && !applied && !failed) return null;
  return <div className={styles.requests}>
    {failed && <p role="alert">Could not load your pending actions. <Button size="sm" onClick={retry}>Retry</Button></p>}
    {own.filter(row => row.useId !== open).map(proposal => {
      const action = proposalAction(proposal);
      const returned = proposal.status === "returned";
      return <div key={proposal.useId} className={styles.request} role="group" aria-label={`${action} request`}>
        <span><strong>{action}</strong> · {returned ? `GM returned it${proposal.note ? ` · ${proposal.note}` : ""}` : "Waiting for GM"}</span>
        {returned ? <Button size="sm" disabled={!targets || !!controller.hold} onClick={() => board.openUse(proposalOpening(proposal, false,
          targets?.members.find(member => member.instanceId === proposal.intent.actor.instanceId)))}>Fix {action}</Button>
          : <Button size="sm" variant="ghost" onClick={() => setViewing(proposal.useId)}>View {action}</Button>}
      </div>;
    })}
    {applied && <div key={applied.useId} className={styles.request} role="status">
      <span><strong>{proposalAction(applied)}</strong> · Applied</span>
      <Button size="sm" variant="ghost" onClick={() => { dismiss(); controller.showActivity(); }}>Activity</Button>
      <Button size="sm" variant="ghost" onClick={dismiss}>Dismiss</Button>
    </div>}
    {viewed && <Waiting proposal={viewed} where={where} members={controller.visibleEntities} close={() => setViewing(undefined)} />}
  </div>;
}

/** A request that left the list may have been applied. Its receipt says so, the same for a request as for any use.
 * Only the latest keeps a line. A fight's worth of them would push the board and the sheet off a phone, and Activity lists them all. */
function useApplied({ encounterId, runId }: ProposalBoard, own: ActionProposal[], fresh: boolean) {
  const seen = useRef(new Map<string, ActionProposal>());
  const [applied, setApplied] = useState<ActionProposal>();
  const run = useRef(runId);
  /** Kept after a dismissal: receipts can arrive out of order, and an older one never takes the line back. */
  const latest = useRef(-1);
  useEffect(() => {
    if (run.current !== runId) {
      run.current = runId;
      seen.current.clear();
      latest.current = -1;
      setApplied(undefined);
    }
    if (!runId || !fresh) return;
    const open = new Set(own.map(row => row.useId));
    for (const [useId, row] of seen.current) {
      if (open.has(useId)) continue;
      seen.current.delete(useId);
      void getUseReceipt(encounterId, runId, useId).then(receipt => {
        if (!receipt.saved || !receipt.isEffective || run.current !== runId || receipt.version <= latest.current) return;
        latest.current = receipt.version;
        setApplied(row);
      }, () => {});
    }
    for (const row of own) seen.current.set(row.useId, row);
  }, [encounterId, runId, own, fresh]);
  return { applied, dismiss: () => setApplied(undefined) };
}

function Waiting({ proposal, where, members, close }: {
  proposal: ActionProposal; where: ProposalBoard; members: DnD5eEntity[]; close: () => void;
}) {
  const send = useSendProposal(where);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const { intent } = proposal;
  const name = (instanceId: number) => {
    const member = members.find(row => row.instanceId === instanceId);
    return member ? memberLabel(member, false) : "Unavailable target";
  };
  const action = proposalAction(proposal);
  const withdraw = async () => {
    if (busy) return;
    setBusy(true);
    setProblem(undefined);
    const answer = await send({ kind: "withdraw", useId: proposal.useId, revision: proposal.revision });
    setBusy(false);
    if (!answer.ok) return setProblem(answer.message);
    close();
  };
  return <Dialog isOpen title={action} hideHeader className={styles.dialog} onClose={close}>
    <ActionReview actor={name(intent.actor.instanceId)} action={action} icon={<FiZap />} source="Sent to the GM" subtitle={proposalLine(proposal)}
      mode="waiting" targets={intent.targets.map(target => ({ instanceId: target.instanceId, name: name(target.instanceId) }))}
      alert={problem} reason={intent.payment.kind !== "slot" ? undefined : intent.payment.marked
        ? "Your slot is already marked." : "Your slot stays available until the GM applies it."} submit={busy ? "Withdrawing…" : "Withdraw"}
      blocked={busy ? "Withdrawing…" : undefined} onSubmit={() => void withdraw()} onClose={close} />
  </Dialog>;
}

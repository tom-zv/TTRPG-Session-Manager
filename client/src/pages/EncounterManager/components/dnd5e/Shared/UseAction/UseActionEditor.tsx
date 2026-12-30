import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { FiZap } from "react-icons/fi";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { controlsEntity } from "shared/domain/encounters/dnd5e/view.js";
import { selfOnly } from "shared/domain/encounters/dnd5e/useAction/definitions.js";
import { creatureUseEntries, pcUseEntries } from "shared/domain/encounters/dnd5e/useAction/entries.js";
import type { UseEntry, UseMember } from "shared/domain/encounters/dnd5e/useAction/types.js";
import type { UseSubject } from "shared/domain/encounters/dnd5e/useAction/review.js";
import { sameJson } from "shared/domain/sameJson.js";
import { usePcSheet } from "src/pages/Compendium/api/query/usePcSheet.js";
import { useSheetWatch } from "src/pages/Compendium/components/pcSheet/host/useSheetWatch.js";
import { Button } from "src/components/Button/Button.js";
import { getUseReceipt } from "../../../../api/dnd5e/encounters/historyApi.js";
import { useProposals, useSendProposal } from "../../../../api/dnd5e/encounters/query/useProposals.js";
import type { CombatTargets } from "../../../../hooks/useCombatTargets.js";
import { memberLabel, type Board } from "../Effects/useEffectPicker.js";
import { actionKind } from "./actionKinds.js";
import { ReviewUse } from "./ReviewUse.js";
import { privateReview, returnCommand } from "./returnRequest.js";
import { SaveReview } from "./SaveReview.js";
import { ThresholdReview } from "./ThresholdReview.js";
import { actionChoice } from "src/app/contexts/SheetActionContext.js";
import s from "./ActionReview.module.css";

export interface EditorProps {
  board: Board;
  targets: CombatTargets;
}

type ActorProps = EditorProps & { actor: DnD5eEntity };
export type ChoiceProps = ActorProps & { subject: UseSubject; entry: UseEntry };

const copyOf = ({ instanceId, templateId }: UseMember) => ({ instanceId, templateId });

function Panel({ targets, board, closed, children }: EditorProps & { closed?: boolean; children: ReactNode }) {
  return <section className={s.surface} aria-label="Use a spell or ability">
    <header className={s.head}><FiZap /><h2>Use a spell or ability</h2></header>
    <div className={s.scroll}>{children}</div>
    <footer className={s.foot}>
      <Button variant="ghost" onClick={targets.cancel}>Close</Button>
      {!closed && targets.draft?.use?.proposal && !targets.draft.unconfirmed && <SendBack board={board} targets={targets} />}
    </footer>
  </section>;
}

/** A request that cannot be reviewed as it stands can still go back, with the GM's answers kept. */
function SendBack({ board, targets }: EditorProps) {
  const draft = targets.draft!;
  const use = draft.use!;
  const send = useSendProposal({ campaignId: board.viewer.campaignId, encounterId: board.encounterId, runId: board.reads.run });
  const [problem, setProblem] = useState<string>();
  return <>
    <Button disabled={draft.pending} onClick={() => void targets.handOff(async () => {
      const review = use.proposal!.review;
      const chosen = targets.ids.flatMap(id => targets.members.filter(member => member.instanceId === id));
      const kept = privateReview(use.proposal!, chosen, use, draft.input);
      const { useId, revision } = use.proposal!;
      const answer = await send(board.viewer.isGm
        ? returnCommand(use.proposal!, "", review && !chosen.length ? review : kept)
        : { kind: "withdraw", useId, revision });
      if (!answer.ok) setProblem(answer.message);
      return answer.ok;
    })}>{board.viewer.isGm ? "Send back" : "Withdraw"}</Button>
    {problem && <p role="alert">{problem}</p>}
  </>;
}

function Recover(props: EditorProps) {
  const { board, targets } = props;
  const sent = targets.draft!.use!.submitted!;
  const [answer, setAnswer] = useState<"saved" | "undone" | "absent" | "checking" | "failed">();
  async function check() {
    setAnswer("checking");
    try {
      const result = await getUseReceipt(board.encounterId, sent.runId, sent.useId);
      setAnswer(!result.saved ? "absent" : result.isEffective ? "saved" : "undone");
      if (!targets.checked) targets.reread();
    } catch { setAnswer("failed"); }
  }
  return <Panel {...props}>
    <p role="status" className={s.line}>{answer === "saved" ? "Saved. See Activity for the result." :
      answer === "undone" ? "Saved, then undone. See Activity to redo it." :
      answer === "absent" ? "No saved action found. Review it before trying again." :
      answer === "failed" ? "Could not check the action. Reconnect and check again." :
      targets.draft?.use?.retryId ? "Check whether the original action was saved before trying again." :
      "No reply. Check whether the action was saved before trying again."}</p>
    {answer === "saved" || answer === "undone" ?
      <Button onClick={() => { targets.cancel(); targets.showActivity?.(); }}>Activity</Button> :
      answer === "absent" && targets.checked ? <Button onClick={targets.review}>Review action</Button> :
        <Button disabled={answer === "checking"} onClick={() => void check()}>Check saved action</Button>}
  </Panel>;
}

function Choices({ subject, ...props }: ActorProps & { subject: UseSubject }) {
  const { actor, targets, board } = props;
  const { use } = targets.draft!;
  const [search, setSearch] = useState("");
  const entries = subject.kind === "pc" ? pcUseEntries(subject.sheet) : creatureUseEntries(subject.creature);
  const options = entries.filter(entry => entry.applies && entry.definition && entry.fingerprint);
  // A request names its source. Any other draft names the row that was pressed.
  const sent = use?.proposal?.intent;
  const selected = options.find(entry => sent ? sameJson(entry.source, sent.source) && entry.fingerprint === sent.fingerprint
    : entry.key === use?.key && entry.fingerprint === use.fingerprint);
  if (selected) {
    const kind = actionKind(selected.definition!.key);
    if (kind === "threshold") return <ThresholdReview {...props} entry={selected} subject={subject} />;
    return kind === "save" || kind === "attackSave"
      ? <SaveReview {...props} entry={selected} subject={subject} /> : <ReviewUse {...props} entry={selected} subject={subject} />;
  }
  const name = memberLabel(actor, board.viewer.isGm);
  const choose = (entry: UseEntry) => {
    targets.editUse({
      retryId: use?.retryId, actor: { ...copyOf(actor), controllerRevision: actor.controllerRevision ?? 0 },
      ...actionChoice(entry),
    }, "");
    if (selfOnly(entry.definition?.key)) targets.replace([actor.instanceId]);
  };
  const query = search.trim().toLowerCase();
  if (sent) {
    const now = entries.find(entry => sameJson(entry.source, sent.source));
    return <Panel {...props}>
      <p role="alert" className={s.line}>The action changed since this was sent. It can no longer be applied.
        {now?.coverage.status === "manual" && ` ${now.coverage.reason.message}`}</p>
    </Panel>;
  }
  const filtered = entries.filter(entry => entry.name.toLowerCase().includes(query));
  return <Panel {...props}>
    <div className={s.heading}><strong>{name}</strong>
      <Button variant="ghost" onClick={() => targets.editUse({ retryId: use?.retryId }, "")}>Change actor</Button>
    </div>
    {use?.key && <p role="alert" className={s.warn}>The action changed. Choose it again.</p>}
    {entries.length > 4 && <div className={s.line}><input type="search" aria-label="Search actions" placeholder="Search actions"
      value={search} onChange={event => setSearch(event.target.value)} /></div>}
    {filtered.filter(entry => options.includes(entry)).map(entry => <button key={entry.key} type="button" className={s.choice}
      onClick={() => choose(entry)}><span className={s.identity}><strong>{entry.name}</strong>
        <span>{entry.timing}{entry.source.kind === "pcSpell" && subject.kind === "pc" &&
          " · " + spellSource(subject.sheet, entry.source.sourceId)}</span></span></button>)}
    {!options.length && <p className={s.line}>No supported actions for this combatant. Use the sheet or the board’s manual tools.</p>}
    {filtered.some(entry => !options.includes(entry)) && <details open={!!query} className={s.line}>
      <summary>Resolve manually</summary>
      {filtered.filter(entry => !options.includes(entry)).map(entry => <p className={s.line} key={entry.key}>
        <strong>{entry.name}</strong> · {entry.coverage.status === "manual" ? entry.coverage.reason.message : "Use the existing tools for this action."}
      </p>)}
    </details>}
    {!filtered.length && query && <p className={s.line}>No matching action.</p>}
  </Panel>;
}

function spellSource(sheet: Extract<UseSubject, { kind: "pc" }>["sheet"], id: string) {
  return sheet.build.spellSources.find(source => source.id === id)?.origin.name ?? "Spell";
}

function SheetChoices(props: ActorProps) {
  const { actor, board, targets } = props;
  const sheet = usePcSheet(board.viewer, actor.templateId);
  const watch = useSheetWatch(board.viewer, actor.templateId, board.viewer.isGm ? "gm" : "owner");
  const binding = sheet.data?.context.authority;
  if (!watch.ready || !sheet.data || sheet.isError || binding?.kind !== "live" ||
    binding.instanceId !== actor.instanceId || binding.encounterId !== board.encounterId) {
    const retry = sheet.isError || watch.error;
    return <Panel {...props}>
      <p className={s.line} role="status">{retry ? "Could not refresh the character sheet." :
        sheet.data === null || watch.ready ? "Use the copy linked to the character sheet." : "Checking the character sheet…"}</p>
      {retry && <Button onClick={watch.restart}>Retry</Button>}
      <Button variant="ghost" onClick={() => targets.editUse({ retryId: targets.draft?.use?.retryId }, "")}>Change actor</Button>
    </Panel>;
  }
  return <Choices {...props} subject={{ kind: "pc", sheet: sheet.data, evidence: { from: "sheet" } }} />;
}

export function UseActionEditor(props: EditorProps) {
  const { targets, board } = props;
  const draft = targets.draft!;
  const root = useRef<HTMLDivElement>(null);
  const { use, source } = draft;
  const gm = board.viewer.isGm;
  const actors = targets.members.filter(member => !member.inGrave && !member.inReserve &&
    (gm || (member.role === "pc" && !member.hidden && controlsEntity(board.viewer, member))));
  const selected = use ? use.actor?.instanceId : source?.kind === "combatant" ? source.instanceId : undefined;
  const proposal = use?.proposal;
  // A request keeps its actor whoever runs it now. The server checks the submitter.
  const actor = actors.find(member => member.instanceId === selected &&
    (!use?.actor || (use.actor.templateId === member.templateId && (!!proposal || use.actor.controllerRevision === (member.controllerRevision ?? 0))))) ??
    (!use && actors.length === 1 ? actors[0] : undefined);
  const open = useProposals({ campaignId: board.viewer.campaignId, encounterId: board.encounterId, runId: proposal ? board.reads.run : undefined });
  const now = proposal && open.proposals.find(row => row.useId === proposal.useId);
  // Somebody else decided it first. Only a list read since the last change says so.
  const superseded = !!proposal && !draft.pending && !draft.unconfirmed && open.fresh &&
    (!now || now.revision !== proposal.revision || now.status !== (gm ? "pending" : "returned"));
  const reviewNeeded = !!(draft.failed || targets.missing.length || targets.outdated);
  useLayoutEffect(() => {
    if (!draft.pending) root.current?.focus({ preventScroll: true });
  }, [use?.key, use?.picking, actor?.instanceId, draft.pending, reviewNeeded]);
  let body: ReactNode;
  if (draft.unconfirmed && use?.submitted) body = <Recover {...props} />;
  else if (reviewNeeded) body = <Panel {...props}>
    <p role="status" className={s.line}>{targets.missing.length ? "A target left play." :
      draft.failed ? "Could not apply this action. Check the sheet and board." : "The board changed. Check the targets and timing."}</p>
    <Button onClick={targets.review}>{targets.missing.length ? "Remove unavailable" : "Review current board"}</Button>
  </Panel>;
  else if (superseded) body = <Panel {...props} closed>
    <p role="status" className={s.line}>{!now ? "This request is no longer open." : "This request has changed. Open it again."}</p>
  </Panel>;
  else if (!actor && proposal) body = <Panel {...props}><p className={s.line} role="status">The actor is not available.</p></Panel>;
  else if (!actor) body = <Panel {...props}>
    <p className={s.line}>{actors.length ? "Who is acting?" : "No available combatants."}</p>
    {actors.map(member => <button key={member.instanceId} className={s.choice} type="button"
      onClick={() => targets.editUse({ retryId: use?.retryId, actor: { ...copyOf(member), controllerRevision: member.controllerRevision ?? 0 } }, "")}>
      {memberLabel(member, gm)}</button>)}
  </Panel>;
  else if (actor.role === "pc") body = <SheetChoices key={actor.instanceId} {...props} actor={actor} />;
  else body = <Choices {...props} actor={actor} subject={{ kind: "creature", creature: actor }} />;
  return <div className={s.editor} tabIndex={-1} ref={root} inert={!!draft.pending} aria-busy={!!draft.pending}>
    {body}
  </div>;
}

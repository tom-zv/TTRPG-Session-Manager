import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { castIssue } from "shared/domain/dnd5e/featureUse.js";
import { castListOf, heldUses, type HeldUse } from "shared/domain/encounters/dnd5e/useAction/bind.js";
import { listedSpell } from "shared/domain/encounters/dnd5e/useAction/creatureSpells.js";
import type { ItemRecord } from "shared/domain/encounters/dnd5e/inventory.js";
import { carriedSpell, carriedUses } from "shared/domain/encounters/dnd5e/useAction/itemUses.js";
import { sameJson } from "shared/domain/sameJson.js";
import { controlsEntity } from "shared/domain/encounters/dnd5e/view.js";
import { useEffectSuggestions } from "src/pages/Compendium/api/query/useEffectQueries.js";
import { useSpell } from "src/pages/Compendium/api/query/useSpellQueries.js";
import { useSpellResolver } from "src/pages/Compendium/hooks/useSpellResolver.js";
import { usePcSheet } from "src/pages/Compendium/api/query/usePcSheet.js";
import { useSpellSearch } from "src/pages/Compendium/components/pcSheet/host/compendiumBindings.js";
import { useSheetWatch } from "src/pages/Compendium/components/pcSheet/host/useSheetWatch.js";
import { Button } from "src/components/Button/Button.js";
import { getUseReceipt } from "../../../../api/dnd5e/encounters/historyApi.js";
import { useProposals, useSendProposal } from "../../../../api/dnd5e/encounters/query/useProposals.js";
import type { CombatTargets } from "../../../../hooks/useCombatTargets.js";
import { memberLabel, type Board } from "../Effects/useEffectPicker.js";
import { Panel } from "./Panel.js";
import { newDraft, recordOf, sourceOf, type FeaturePick, type ReadRecords, type UsePick } from "./useDraft.js";
import { entriesOf, SpellPicker, UsePicker } from "./UsePicker.js";
import { UseForm } from "./UseForm.js";
import s from "./UseAction.module.css";

interface EditorProps {
  board: Board;
  targets: CombatTargets;
}
type ActorProps = EditorProps & { actor: DnD5eEntity };

/** Something in the form's place: a wait, a refusal, a choice before it. A request can still go back or be withdrawn from here. */
function Notice({ targets, board, closed, children }: EditorProps & { closed?: boolean; children: ReactNode }) {
  const proposal = targets.draft?.use?.proposal;
  const send = useSendProposal({ campaignId: board.viewer.campaignId, encounterId: board.encounterId, runId: board.reads.run });
  const [problem, setProblem] = useState<string>();
  const { isGm } = board.viewer;
  // One without an answer cannot be dropped. It is checked first, or waits aside.
  return <Panel close={targets.unanswered ? undefined : targets.cancel} aside={targets.unanswered && !targets.held &&
    <Button variant="ghost" size="sm" onClick={() => targets.dismiss(undefined, true)}>Set aside</Button>} footer={proposal && !closed && !targets.draft?.unconfirmed && <>
    {problem && <p role="alert" className={s.warn}>{problem}</p>}
    <Button disabled={targets.draft?.pending} onClick={() => void targets.handOff(async () => {
      const { useId, revision, intent: { rows, totals, effect, added }, review = { rows, totals, effect, added } } = proposal;
      const answer = await send(isGm ? { kind: "return", useId, revision, note: "Check the action and send it again.", review } : { kind: "withdraw", useId, revision });
      if (!answer.ok) setProblem(answer.message);
      return answer.ok;
    })}>{isGm ? "Send back" : "Withdraw"}</Button></>}>{children}</Panel>;
}

/** No answer came, so it may be saved. Its own ID says whether it is. */
function Recover(props: EditorProps) {
  const { board, targets } = props;
  const { submitted, receipt } = targets.draft!.use!, sent = submitted!;
  const [asking, setAsking] = useState<"checking" | "failed">();
  const answer = asking ?? receipt;
  async function check() {
    setAsking("checking");
    try {
      const result = await getUseReceipt(board.encounterId, sent.runId, sent.useId);
      setAsking(undefined);
      targets.noteReceipt(sent.useId, !result.saved ? "absent" : result.isEffective ? "saved" : "undone");
      if (!targets.checked) targets.reread();
    } catch { setAsking("failed"); }
  }
  return <Notice {...props}>
    <p role="status" className={s.line}>{answer === "saved" ? "Saved. See Activity for the result." :
      answer === "undone" ? "Saved, then undone. See Activity to redo it." :
      answer === "absent" ? "No saved action found. Review it before trying again." :
      answer === "failed" ? "Could not check the action. Reconnect and check again." :
      "No reply. Check whether the action was saved before trying again."}</p>
    <div className={s.line}>{answer === "saved" || answer === "undone"
      ? <Button onClick={() => { targets.cancel(); targets.showActivity?.(); }}>Activity</Button>
      : answer === "absent" && targets.checked ? <Button onClick={targets.review}>Review action</Button>
      : <Button disabled={answer === "checking"} onClick={() => void check()}>Check saved action</Button>}</div>
  </Notice>;
}

function Failed({ retry, children, ...props }: EditorProps & { retry: () => void; children: ReactNode }) {
  return <Notice {...props}><p role="alert" className={s.line}>{children}</p><div className={s.line}><Button onClick={retry}>Retry</Button></div></Notice>;
}

/** An item that names its spell and no more follows the Compendium's index, as its own page does. */
function ItemSpellUse({ sheet, pick, ...props }: ActorProps & { sheet: PcSheet; pick: Extract<UsePick, { kind: "itemSpell" }>; back?: () => void }) {
  const { spell, item } = carriedSpell(sheet, pick) ?? {};
  const { resolve, isLoading, error, retry } = useSpellResolver({ enabled: !!spell && spell.spellId === undefined });
  if (isLoading) return <Notice {...props}><p role="status" className={s.line}>Reading the spell…</p></Notice>;
  if (error) return <Failed {...props} retry={() => void retry()}>Could not read the spell.</Failed>;
  const found = spell && spell.spellId === undefined ? resolve(spell) : undefined;
  return <SpellUse {...props} sheet={sheet} pick={pick} item={item} spellId={spell?.spellId ?? (found?.name.toLowerCase() === spell?.name.toLowerCase() ? found?.id : undefined)} />;
}

function SpellUse({ sheet, pick, spellId, item, more, back, ...props }: ActorProps & { sheet?: PcSheet; pick: UsePick; spellId: number | undefined; item?: ItemRecord; more?: ReadRecords; back?: () => void }) {
  const { data, isError, isFetching, isFetchedAfterMount, refetch } = useSpell(spellId ?? null);
  // A cached spell can be older than the one the server checks the cast against.
  const linked = spellId !== undefined;
  useEffect(() => { if (linked && !isFetchedAfterMount) void refetch(); }, [linked, isFetchedAfterMount, refetch]);
  if (linked && isError && !isFetching) return <Failed {...props} retry={() => void refetch()}>Could not read the spell.</Failed>;
  if (linked && !isFetchedAfterMount) return <Notice {...props}><p role="status" className={s.line}>Reading the spell…</p></Notice>;
  return <ReadUse {...props} sheet={sheet} pick={pick} noun="spell" records={{ ...more, spell: data ?? null, item }} back={back} />;
}

/** A use that casts any spell of its class's list: first the choice, from what this viewer may read in the Compendium, then the form on that spell. */
function ListedCast({ held, pick, records, sheet, back, ...props }: ActorProps & { held: HeldUse; pick: FeaturePick; records: ReadRecords; sheet: PcSheet; back?: () => void }) {
  const { targets } = props, casts = held.use.casts!, list = castListOf(sheet, held.feature);
  const listed = useSpellSearch({ q: "", listOptionId: list, limit: Infinity }, { enabled: list !== undefined }), all = useSpellSearch({ q: "", limit: Infinity }, { enabled: !!casts.also });
  if (list === undefined) return <Notice {...props}><p role="alert" className={s.line}>Choose the class that {held.use.name} follows on the sheet.</p></Notice>;
  const waiting = [listed, ...casts.also ? [all] : []], failed = waiting.find(({ status }) => status === "error");
  if (failed) return <Failed {...props} retry={() => failed.retry()}>Could not read the spell list.</Failed>;
  if (waiting.some(({ status }) => status === "loading")) return <Notice {...props}><p role="status" className={s.line}>Reading the spell list…</p></Notice>;
  const ids = new Set(listed.data?.map(({ id }) => id));
  const { kind, featureId, use } = pick;
  const choose = (spell?: number) => targets.editUse({ ...newDraft(), actor: targets.draft!.use!.actor, pick: { kind, featureId, use, ...(spell !== undefined && { spell }) } });
  if (pick.spell !== undefined) return <SpellUse key={pick.spell} {...props} sheet={sheet} pick={pick} spellId={pick.spell} more={{ ...records, lists: ids.has(pick.spell) ? [list] : [] }} back={back && (() => choose())} />;
  const spells = [...new Map([...listed.data ?? [], ...casts.also ? all.data ?? [] : []].map(spell => [spell.id, spell])).values()]
    .filter(spell => !castIssue(casts, spell, ids.has(spell.id))).toSorted((a, b) => a.level - b.level || a.name.localeCompare(b.name));
  return <Notice {...props}>
    <div className={s.heading}><h3>{held.use.name}</h3>{back && <Button variant="ghost" size="sm" onClick={back}>Change</Button>}</div>
    {spells.length ? <SpellPicker spells={spells} choose={choose} /> : <p role="status" className={s.line}>No spell of this list is in the Compendium.</p>}
  </Notice>;
}

/** The form on the spell, option, item or action as it is now, unless the draft was filled in on something else. */
function ReadUse({ noun, records, pick, ...props }: ActorProps & { sheet?: PcSheet; pick: UsePick; noun: string; records: ReadRecords; back?: () => void }) {
  const { targets, board } = props, use = targets.draft!.use!;
  const now = recordOf(sourceOf(pick, records, undefined, props.actor));
  // Amounts and marks belong to the steps they were given for. A request under review is refused by its own source.
  const changed = use.pins && !(board.viewer.isGm && use.proposal) && !sameJson(use.pins.record, now);
  const asked = use.proposal && recordOf(use.proposal.intent.source);
  // The GM was asked about one spell, feature or item, and another in its place is another request.
  if (changed && asked && asked.id !== now?.id) return <Notice {...props}><p role="alert" className={s.line}>The sheet has another {noun} here than the one that was sent. Withdraw this and use it anew.</p></Notice>;
  if (changed) return <Notice {...props}><p role="alert" className={s.line}>This {noun} changed since this was filled in.</p><div className={s.line}>
    <Button onClick={() => targets.editUse({ ...newDraft(), useId: use.useId, retried: use.retried, proposal: use.proposal, actor: use.actor, pick })}>Start again</Button></div></Notice>;
  return <UseForm {...props} pick={pick} records={records} />;
}

/** Every option on the sheet that has uses, with that of this feature first. */
function options({ featureCatalog = {} }: PcSheet, id: number | undefined) {
  return Object.entries(featureCatalog).flatMap(([key, entry]) => entry ? [{ id: Number(key), revision: entry.revision, uses: entry.uses }] : [])
    .filter(option => option.uses || option.id === id).toSorted((a, b) => Number(b.id === id) - Number(a.id === id));
}

function Choices({ sheet, ...props }: ActorProps & { sheet?: PcSheet }) {
  const { actor, targets, board } = props;
  const use = targets.draft!.use ?? newDraft();
  const { pick } = use;
  const links = useEffectSuggestions(board.viewer, !pick && !sheet && board.viewer.isGm ? actor.templateId : undefined, actor.controllerRevision, 0);
  const back = use.proposal ? undefined : () => targets.editUse({ ...newDraft(), actor: use.actor });
  if (pick?.kind === "spell" && sheet) return <SpellUse key={`${pick.sourceId}:${pick.entryId}`} {...props} sheet={sheet} pick={pick} back={back}
    spellId={sheet.calculated.spells.find(row => row.sourceId === pick.sourceId && row.id === pick.entryId)?.spellId} />;
  if (pick?.kind === "creatureSpell") return <SpellUse key={JSON.stringify(pick)} {...props} pick={pick} back={back} spellId={listedSpell(actor, pick)?.entry.spellId} />;
  if (pick?.kind === "itemSpell" && sheet) return <ItemSpellUse key={JSON.stringify(pick)} {...props} sheet={sheet} pick={pick} back={back} />;
  if (pick?.kind === "item" && sheet) {
    const item = carriedUses(sheet).find(({ row, use: held }) => row.rowId === pick.rowId && held.key === pick.use)?.item;
    return <ReadUse key={`${pick.rowId}:${pick.use}`} {...props} sheet={sheet} pick={pick} noun="item" records={{ item }} back={back} />;
  }
  if (pick?.kind === "feature" && sheet) {
    // The sheet was read as this opened, and with it the options its features come from.
    const id = sheet.build.features.find(row => row.id === pick.featureId)?.source.catalogId;
    const records = { options: options(sheet, id) }, held = heldUses(sheet).find(({ feature, use: { key } }) => feature.id === pick.featureId && key === pick.use);
    if (held?.use.casts) return <ListedCast {...props} held={held} sheet={sheet} pick={pick} records={records} back={back} />;
    return <ReadUse key={`${pick.featureId}:${pick.use}`} {...props} sheet={sheet} pick={pick} noun="feature" records={records} back={back} />;
  }
  if (pick) return <ReadUse key={JSON.stringify(pick)} {...props} sheet={sheet} pick={pick} noun="action" records={{}} back={back} />;
  return <Notice {...props}>
    <div className={s.heading}><h3>{memberLabel(actor, board.viewer.isGm)}</h3>
      <Button variant="ghost" size="sm" onClick={() => targets.editUse(newDraft())}>Change</Button></div>
    <UsePicker entries={[...entriesOf(actor, board, sheet), ...(links.isFetchedAfterMount ? links.data ?? [] : [])
      .filter(({ effect }) => effect.kind === "library").map(link => ({ pick: link, name: link.effect.preset.name, detail: "Effect" }))]}
      choose={chosen => {
        if ("effect" in chosen) {
          board.setEditor({ source: actor.instanceId, search: "", pick: { installed: chosen.effect, moved: true, overrides: {} } });
          targets.chooseEffect(actor.instanceId);
        } else targets.editUse({ ...use, pick: chosen,
          actor: { instanceId: actor.instanceId, templateId: actor.templateId, controllerRevision: actor.controllerRevision ?? 0 } });
      }} />
  </Notice>;
}

function SheetChoices(props: ActorProps) {
  const { actor, board } = props;
  const sheet = usePcSheet(board.viewer, actor.templateId);
  const watch = useSheetWatch(board.viewer, actor.templateId, board.viewer.isGm ? "gm" : "owner");
  const authority = sheet.data?.context.authority;
  if (sheet.isError || watch.error) return <Failed {...props} retry={watch.restart}>Could not read the character sheet.</Failed>;
  if (!watch.ready || !sheet.data) return <Notice {...props}><p className={s.line} role="status">{sheet.data === null ? "This character has no sheet to use." : "Reading the character sheet…"}</p></Notice>;
  if (authority?.kind !== "live" || authority.instanceId !== actor.instanceId || authority.encounterId !== board.encounterId) {
    return <Notice {...props}><p className={s.line} role="status">Use the copy linked to the character sheet.</p></Notice>;
  }
  return <Choices {...props} sheet={sheet.data} />;
}

/** A later step of a character. The sheet only says what changes their attacks now, so where it cannot be read the step is there without that. */
function CharacterLater(props: ComponentProps<typeof UseForm>) {
  const { actor, board } = props, { data, isError } = usePcSheet(board.viewer, actor.templateId);
  const watch = useSheetWatch(board.viewer, actor.templateId, board.viewer.isGm ? "gm" : "owner");
  const unread = isError || !!watch.error || data === null, authority = data?.context.authority;
  if (!unread && (!watch.ready || !data)) return <Notice {...props}><p className={s.line} role="status">Reading the character sheet…</p></Notice>;
  const now = !unread && authority?.kind === "live" && authority.instanceId === actor.instanceId && authority.encounterId === board.encounterId;
  return <UseForm {...props} reasonsOf={now ? data : undefined} />;
}

export function UseActionEditor(props: EditorProps) {
  const { targets, board } = props;
  const draft = targets.draft!;
  const root = useRef<HTMLDivElement>(null);
  const { use, source } = draft;
  const { isGm } = board.viewer;
  const actors = targets.members.filter(member => !member.inGrave && !member.inReserve &&
    (isGm || (member.role === "pc" && !member.hidden && controlsEntity(board.viewer, member))));
  // Until somebody was picked, the board's own source acts.
  const chosen = use?.actor?.instanceId ?? (!use?.pick && source?.kind === "combatant" && !draft.dirty ? source.instanceId : undefined);
  const { proposal } = use ?? {};
  // A request keeps its actor whoever runs it now. The server checks the submitter.
  const actor = actors.find(member => member.instanceId === chosen && (!use?.actor || use.actor.templateId === member.templateId &&
    (!!proposal || use.actor.controllerRevision === (member.controllerRevision ?? 0)))) ?? (actors.length === 1 && !use?.actor && !proposal ? actors[0] : undefined);
  const watched = !!proposal || !!use?.pick && !isGm;
  const open = useProposals({ campaignId: board.viewer.campaignId, encounterId: board.encounterId, runId: watched ? board.reads.run : undefined });
  const now = use && open.proposals.find(row => row.useId === use.useId);
  const settled = !draft.pending && !draft.unconfirmed && open.fresh;
  // Somebody else decided it first. Only a list read since the last change says so.
  const superseded = settled && !!proposal && (!now || now.revision !== proposal.revision || now.status !== (isGm ? "pending" : "returned"));
  const sent = settled && !proposal && !!now;
  const lost = targets.missing.length > 0;
  useLayoutEffect(() => {
    if (draft.pending) return;
    // A refusal is read where it is said.
    (root.current?.querySelector<HTMLElement>("[data-refused]") ?? root.current)?.focus({ preventScroll: true });
    if (use?.refused) document.activeElement?.scrollIntoView?.({ block: "nearest" });
  }, [use?.pick, use?.refused, use?.returning, actor?.instanceId, draft.pending, lost]);
  let body: ReactNode;
  if (draft.unconfirmed && use?.submitted) body = <Recover key={use.useId} {...props} />;
  else if (sent) body = <Notice {...props} closed><p role="status" className={s.line}>This is with the GM already.</p></Notice>;
  else if (superseded) body = <Notice {...props} closed><p role="status" className={s.line}>{now ? "This request has changed. Open it again." : "This request is no longer open."}</p></Notice>;
  else if (lost) body = <Notice {...props}><p role="status" className={s.line}>A target left play.</p><div className={s.line}><Button onClick={targets.review}>Go on without them</Button></div></Notice>;
  else if (!actor) body = <Notice {...props}>
    <p className={s.line} role={proposal ? "status" : undefined}>{proposal ? "The actor is not available." : use?.pick ? "Whoever this was filled in for cannot act now. Start again with somebody else, or set this aside." : actors.length ? "Who is acting?" : "No available combatants."}</p>
    {!proposal && actors.map(member => <button key={member.instanceId} className={s.choice} type="button" onClick={() => targets.editUse({ ...newDraft(),
      actor: { instanceId: member.instanceId, templateId: member.templateId, controllerRevision: member.controllerRevision ?? 0 } })}>{memberLabel(member, isGm)}</button>)}
  </Notice>;
  // The effect has all that a later step needs, also when the sheet or the Compendium cannot be read.
  else if (use?.pick?.kind === "laterStep") {
    const Later = actor.role === "pc" ? CharacterLater : UseForm;
    body = <Later key={JSON.stringify(use.pick)} {...props} actor={actor} pick={use.pick} records={{}} />;
  }
  else if (actor.role === "pc") body = <SheetChoices key={actor.instanceId} {...props} actor={actor} />;
  else body = <Choices key={actor.instanceId} {...props} actor={actor} />;
  return <div className={s.editor} tabIndex={-1} ref={root} inert={!!draft.pending} aria-busy={!!draft.pending}>{body}</div>;
}

import { useId, useRef, useState, type ReactNode } from "react";
import type { PcAcquireRequest, PcBuild, PcBuildOrigin, PcBuildSave, PcClassId } from "shared/DTO/pcSheets/types.js";
import { clampScore } from "shared/domain/encounters/dnd5e/pcAcquire/scores.js";
import { pcBuildOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { applyPcBackgroundCustom, withoutPcBackgroundCustom } from "shared/domain/encounters/dnd5e/pcAcquire/background.js";
import { validatePcBuild } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { validatePcBuildSave } from "shared/domain/encounters/dnd5e/pcSheetValidation.js";
import { pcAdjustedMaximum, pcMaximumBonus } from "shared/domain/encounters/dnd5e/pcVitals.js";
import { useConstitutionVitals, useReleasedIncreases, useSavedVitals } from "./useConstitutionVitals.js";
import { VitalsPreview, withRestoredFeats } from "./VitalsPreview.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { isBound, usePcSheetAdapter, type PcSheetAdapter } from "../adapter.js";
import { usePcCatalogAdapter, type PcCatalogDetails } from "../catalogAdapter.js";
import { CommandNote } from "../CommandNote.js";
import { acquireItemId, changedAcquisitions, NO_ANSWERS, refusedLines, type AcquireAnswers } from "../features/acquireDraft.js";
import { AcquirePlanList } from "../features/AcquirePlanList.js";
import { sameJson } from "../features/buildChanges.js";
import { PcOptionPicker } from "../features/PcOptionPicker.js";
import { useAcquirePreview, usePickRefusal } from "../features/useAcquirePreview.js";
import { useCommand } from "../useCommand.js";
import { heldItems, type BuildStatus, type StopKey } from "./buildStatus.js";
import { placingAt } from "./FinishedStop.js";
import { useOtherGrants, useStandardParts } from "./BackgroundCustom.js";
import { withCustomParts, withoutCustomPart, withoutNote, type BackgroundPart, type CustomPart, type CustomMark } from "./marks.js";
import styles from "./CustomChoices.module.css";

const noDetails = (): PcCatalogDetails => ({ options: new Map(), failed: new Set(), loading: false, refresh: () => {} });

const KIND_WORDS: Record<CustomMark["kind"], string> = {
  custom: "Typed", customized: "Customized", outsideList: "Outside the list", ruleAside: "Left out", typedValue: "Typed value", counter: "Counter of your own", moved: "Changed in the Compendium",
};

type CustomChoicesListProps = {
  status: Pick<BuildStatus, "marks">;
  /** Shows the stop that holds a mark's decision. */
  onShow: (stop: StopKey) => void;
  /** Shows the stop with the decision's standard chooser again (nothing changes until a standard answer is saved). */
  onReopen: (decision: string, stop: StopKey) => void;
  /** Why saving waits (another draft holds the build). */
  blocked?: string;
};

/**
 * Everything the build decided away from the standard, in one place with its kind (design §5, D14):
 * typed origins, set-aside rules, answers from outside a list, typed hit points, counters made manual,
 * and entries the Compendium changed. Each has "Reset to standard". Open decisions are never listed here.
 */
export function CustomChoicesList({ status, onShow, onReopen, blocked }: CustomChoicesListProps) {
  const headingId = useId();
  const [asking, setAsking] = useState<CustomMark>();
  const rootRef = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  if (status.marks.length === 0) return null;
  /** After a way back closes, focus goes to the mark's own row, or the list's heading when the mark is gone, or the open stop's heading when no mark is left. */
  const closeAsking = () => {
    const decision = asking?.decision;
    setAsking(undefined);
    setTimeout(() => {
      const row = [...(rootRef.current?.querySelectorAll<HTMLElement>("[data-mark]") ?? [])].find(el => el.dataset.mark === decision);
      ([...(row?.querySelectorAll<HTMLElement>("button:not(:disabled)") ?? [])].at(-1) ?? headingRef.current ?? document.querySelector<HTMLElement>("[data-stop-heading]"))?.focus();
    }, 0);
  };
  return (
    <section aria-labelledby={headingId} ref={rootRef}>
      <h3 id={headingId} ref={headingRef} tabIndex={-1} className="visually-hidden">Custom choices</h3>
      <ul className={styles.list}>
        {status.marks.map(mark => (
          <li key={`${mark.kind}:${mark.decision}`} className={styles.mark} data-mark={mark.decision}>
            <span className={styles.label}>{mark.label}</span>
            <span className={styles.kind}>{mark.back.kind === "review" && mark.back.state === "removed" ? "Removed from the Compendium" : KIND_WORDS[mark.kind]}</span>
            <span className={styles.actions}>
              {/* A changed entry's review is at its stop: one button goes there, not two. */}
              {!(mark.back.kind === "review" && mark.back.state === "changed") && (
                <Button size="sm" variant="ghost" aria-label={`Show ${mark.label}`} onClick={() => onShow(mark.stop)}>Show</Button>
              )}
              <BackButton mark={mark} blocked={blocked} onAsk={() => setAsking(mark)} onReopen={onReopen} onShow={onShow} />
            </span>
            {mark.back.kind === "derive" && mark.back.total === undefined && <p className={styles.muted}>Record hit points at each level to derive the total.</p>}
            {blocked && <p className={styles.muted}>{blocked}</p>}
          </li>
        ))}
      </ul>
      {asking && <ResetDialog key={asking.decision} mark={status.marks.find(mark => mark.decision === asking.decision) ?? asking} onClose={closeAsking} />}
    </section>
  );
}

/**
 * A yes/no question of a mark's way back. Like ConfirmDialog, but its message sits in a `div` (it holds lists
 * and notes) and its controls are tall enough for a touch.
 */
function MarkDialog({ title, message, confirmLabel, onConfirm, onCancel, disabled }: {
  title: string; message: ReactNode; disabled?: boolean; confirmLabel: string; onConfirm: () => void; onCancel: () => void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  return (
    <Dialog isOpen title={title} onClose={onCancel} initialFocusRef={cancelRef} className={styles.dialog}>
      <div className={styles.dialogBody}>{message}</div>
      <div className={styles.dialogActions}>
        <Button ref={cancelRef} onClick={onCancel}>Cancel</Button>
        <Button variant="primary" disabled={disabled} onClick={onConfirm}>{confirmLabel}</Button>
      </div>
    </Dialog>
  );
}

function BackButton({ mark, blocked, onAsk, onReopen, onShow }: {
  mark: CustomMark; blocked?: string; onAsk: () => void; onReopen: CustomChoicesListProps["onReopen"]; onShow: CustomChoicesListProps["onShow"];
}) {
  const { back } = mark;
  if (back.kind === "extra") return null;
  const label = `${back.kind === "link" ? "Link to a Compendium entry" : back.kind === "derive" ? "Derive" : back.kind === "follow" ? "Follow the class again" : "Reset to standard"} for ${mark.label}`;
  if (back.kind === "derive" && back.total === undefined) return null;
  if (back.kind === "review") {
    if (back.state === "removed") return null;
    return <Button size="sm" variant="secondary" aria-label={`Review update for ${mark.label}`} onClick={() => onShow(mark.stop)}>Review update</Button>;
  }
  if (back.kind === "reopen") {
    return <Button size="sm" variant="secondary" aria-label={label} disabled={blocked !== undefined} onClick={() => onReopen(mark.decision, mark.stop)}>Reset to standard</Button>;
  }
  const words = back.kind === "link" ? "Link to a Compendium entry…" : back.kind === "derive" ? "Derive" : back.kind === "follow" ? "Follow the class again" : "Reset to standard";
  return <Button size="sm" variant="secondary" aria-label={label} disabled={blocked !== undefined} onClick={onAsk}>{words}</Button>;
}

/** The question behind a way back that saves: what it will do, then Confirm (or Cancel, which sends nothing). */
function ResetDialog({ mark, onClose }: { mark: CustomMark; onClose: () => void }) {
  const { back } = mark;
  if (back.kind === "link") return <LinkToCompendium part={back.part} classId={back.classId} onClose={onClose} />;
  if (back.kind === "standard") return <StandardPart part={back.part} onClose={onClose} />;
  if (back.kind === "derive" && back.total !== undefined) return <DeriveHitPoints mark={mark} total={back.total} onClose={onClose} />;
  if (back.kind === "drop") return <DropNote mark={mark} onClose={onClose} />;
  if (back.kind === "clear" || back.kind === "follow") return <AcquireAgain mark={mark} follow={back.kind === "follow"} onClose={onClose} />;
  return null;
}

/** Saves one build change from a mark and closes on success; the command's note says what failed. */
function useMarkSave(onClose: () => void) {
  const adapter = usePcSheetAdapter();
  const command = useCommand();
  const [issues, setIssues] = useState<string[]>([]);
  const save = async (change: PcBuildSave, through: PcSheetAdapter = adapter, confirm?: (change: PcBuildSave) => PcBuildSave) => {
    const decoded = validatePcBuildSave(change);
    const invalid = decoded.ok ? validatePcBuild(change.build).map(issue => issue.message) : decoded.issues.map(issue => issue.message);
    setIssues(invalid);
    if (invalid.length > 0 || !decoded.ok) return undefined;
    const outcome = await command.submit(() => through.saveBuild(confirm ? confirm(decoded.value) : decoded.value), { describe: () => "Reset to standard." });
    if (outcome?.kind === "ok") onClose();
    return outcome;
  };
  return { adapter, command, issues, save };
}

function DeriveHitPoints({ mark, total, onClose }: { mark: CustomMark; total: number; onClose: () => void }) {
  const { adapter, command, issues, save } = useMarkSave(onClose);
  const { sheet } = adapter;
  const bound = isBound(adapter.context);
  const credit = pcMaximumBonus(sheet.build, sheet.entity.abilityScores.con, sheet.inventory.items);
  const maximum = pcAdjustedMaximum(total, credit);
  return (
    <MarkDialog
      title="Derive maximum hit points"
      message={(
        <div className={styles.dialogBody}>
          {bound ? <p>The encounter controls hit points. Derive maximum HP after the encounter.</p>
            : <p>Maximum HP {sheet.entity.hp} → {maximum} ({total} recorded{credit !== 0 && ` ${credit > 0 ? "+" : "−"} ${Math.abs(credit)} from benefits`}).</p>}
          {issues.length > 0 && <ul className={styles.error} role="alert">{issues.map(text => <li key={text}>{text}</li>)}</ul>}
          <CommandNote command={command} />
        </div>
      )}
      confirmLabel="Confirm"
      disabled={bound || command.locked}
      onConfirm={() => void save({
        expectedRevision: sheet.revisions.build, build: withoutNote(sheet.build, mark.decision),
        entity: { hp: maximum }, typedMaximum: true, confirmedMaximum: { maximum, credit },
      })}
      onCancel={onClose}
    />
  );
}

/** Reset to standard for a set-aside choice: the note goes in one save, and the choice is open on its stop again. */
function DropNote({ mark, onClose }: { mark: CustomMark; onClose: () => void }) {
  const { adapter, command, issues, save } = useMarkSave(onClose);
  const { sheet } = adapter;
  return (
    <MarkDialog
      title="Reset to standard"
      message={(
        <>
          {mark.label}: the rule applies again, and the choice is open on its stop.
          {issues.length > 0 && <ul className={styles.error} role="alert">{issues.map(text => <li key={text}>{text}</li>)}</ul>}
          <CommandNote command={command} />
        </>
      )}
      confirmLabel="Confirm"
      onConfirm={() => void save({ expectedRevision: sheet.revisions.build, build: withoutNote(sheet.build, mark.decision) })}
      onCancel={onClose}
    />
  );
}

/** The request for one plan line a mark's decision names, found by reading the options the build holds. */
function useLineRequest(decision: string) {
  const { sheet } = usePcSheetAdapter();
  const catalog = usePcCatalogAdapter();
  const items = heldItems(sheet.build);
  const { preview } = useAcquirePreview(catalog, { build: sheet.build, entity: sheet.entity }, items, NO_ANSWERS);
  const lineKey = decision.slice(decision.indexOf(":line:") + ":line:".length);
  const node = preview.nodes.find(candidate => candidate.depth === 0 && candidate.lines.some(view => view.line.key === lineKey && view.state === "add"));
  const item = node && items.find(entry => acquireItemId(entry) === node.id);
  const request: PcAcquireRequest | undefined = node && item ? {
    optionId: node.option.id, ...(item.classId ? { classId: item.classId } : {}), ...(item.featureId ? { featureId: item.featureId } : {}), keys: [lineKey],
  } : undefined;
  return { request, loading: preview.loading, line: node?.lines.find(view => view.line.key === lineKey) };
}

/** A confirmed pool line restores the class rule in place, keeping the manual counter's links valid. */
function AcquireAgain({ mark, follow, onClose }: { mark: CustomMark; follow: boolean; onClose: () => void }) {
  const { adapter, command, issues, save } = useMarkSave(onClose);
  const { sheet } = adapter;
  const found = useLineRequest(mark.decision);
  const level = /^level:(\d+):/.exec(mark.decision);
  const label = found.line?.line.label ?? mark.label;
  const [answers, setAnswers] = useState(NO_ANSWERS);
  const increase = found.line?.line.apply?.kind === "abilityIncrease" ? found.line.line.apply : undefined;
  const { con } = sheet.entity.abilityScores;
  const { vitals } = useSavedVitals(sheet, { counted: con, loading: false, unread: false }, {
    build: withRestoredFeats(sheet.build, found.line ? [found.line] : []),
    entity: { ...sheet.entity, abilityScores: { ...sheet.entity.abilityScores, con: increase?.ability === "con" ? clampScore(con + increase.amount) : con } },
  }, answers);
  const gone = found.request === undefined && !found.loading;
  return (
    <MarkDialog
      title={follow ? "Follow the class again" : "Reset to standard"}
      message={(
        <div className={styles.dialogBody}>
          {!found.loading && !gone && <VitalsPreview sheet={sheet} vitals={vitals} answers={answers} onAnswers={setAnswers} disabled={command.locked} />}
          <p>{gone ? `${label} can no longer be added from the Compendium.`
            : follow ? `The class counts ${label} again${level ? ` from level ${level[1]}` : ""}, and your own counter goes.`
              : `${label} is added${level ? ` at level ${level[1]}` : ""}, as the standard choice.`}</p>
          {issues.length > 0 && <ul className={styles.error} role="alert">{issues.map(text => <li key={text}>{text}</li>)}</ul>}
          <CommandNote command={command} />
        </div>
      )}
      confirmLabel="Confirm"
      onConfirm={() => {
        if (!found.request || found.loading) return;
        const placed = level ? placingAt(adapter, Number(level[1])) : adapter;
        void save({ expectedRevision: sheet.revisions.build, build: withoutNote(sheet.build, mark.decision), acquire: [found.request] }, placed, vitals.confirm);
      }}
      onCancel={onClose}
    />
  );
}

/**
 * Reset to standard for a customized part of the background (O6): the custom part goes and the standard one
 * comes back in one save. The granted feat and proficiencies are acquired again; the increases are open again
 * at Origin, among the background's three abilities.
 */
function StandardPart({ part, onClose }: { part: BackgroundPart; onClose: () => void }) {
  const { adapter, command, issues, save } = useMarkSave(onClose);
  const { sheet } = adapter;
  const catalog = usePcCatalogAdapter();
  const background = sheet.build.background;
  const optionId = background?.catalogId;
  const next: PcBuild = background ? { ...sheet.build, background: withCustomParts(background, withoutCustomPart(background.custom, part)) } : sheet.build;
  const details = (catalog?.useDetails ?? noDetails)(optionId === undefined ? [] : [optionId]);
  const option = optionId === undefined ? undefined : details.options.get(optionId);
  // The plan is read over the build as the save leaves it, so what comes back is what the server adds.
  const { others, options, loading } = useOtherGrants(sheet.build);
  const prepared = applyPcBackgroundCustom(sheet.build, next, sheet.entity, option, others, options);
  const standard = useStandardParts({ build: prepared.build, entity: { ...sheet.entity, ...prepared.entity } }, optionId, [part]);
  const { lines } = standard;
  const [answers, setAnswers] = useState(NO_ANSWERS);
  const { vitals, loading: vitalsLoading } = useConstitutionVitals(sheet, {
    build: withRestoredFeats(prepared.build, lines), scores: prepared.entity.abilityScores,
  }, answers);
  const custom = background?.custom;
  const gone = part === "abilities" ? (custom?.abilities ?? []).map(({ ability, amount }) => `${ability.toUpperCase()} +${amount}`)
    : part === "feat" ? sheet.build.features.filter(feature => feature.id === custom?.feat && !prepared.build.features.some(kept => kept.id === feature.id)).map(feature => feature.name)
      : [...custom?.skills ?? [], ...custom?.tools ?? []];
  const back = part === "abilities" ? `${background?.name ?? "The background"} offers its three abilities again; the increases are open at Origin.`
    : lines.length > 0 ? `${lines.map(view => view.line.label).join(", ")} ${lines.length === 1 ? "comes" : "come"} back.` : "The standard part comes back.";
  return (
    <MarkDialog
      title="Reset to standard"
      message={(
        <div className={styles.dialogBody}>
          {!standard.loading && !loading && <VitalsPreview sheet={sheet} vitals={vitals} answers={answers} onAnswers={setAnswers} disabled={command.locked} />}
          <p>{back}{gone.length > 0 ? ` ${gone.join(", ")} ${gone.length === 1 ? "goes" : "go"}.` : ""}</p>
          {issues.length > 0 && <ul className={styles.error} role="alert">{issues.map(text => <li key={text}>{text}</li>)}</ul>}
          <CommandNote command={command} />
        </div>
      )}
      confirmLabel="Confirm"
      onConfirm={() => {
        if (standard.loading || loading || vitalsLoading || optionId === undefined) return;
        void save({ expectedRevision: sheet.revisions.build, build: next, ...(standard.request ? { acquire: [standard.request] } : {}) }, adapter, vitals.confirm);
      }}
      onCancel={onClose}
    />
  );
}

function withoutLineage({ lineage: _lineage, ...build }: PcBuild): PcBuild {
  return build;
}

/**
 * Reset to standard for a typed class, subclass, species or background (J4 case 3): pick the Compendium entry,
 * then see what the plan would add against what the character holds. A line named like a feature the
 * player typed starts unticked (the preview's own rule), so nothing is held twice.
 */
function LinkToCompendium({ part, classId, onClose }: { part: CustomPart; classId?: PcClassId; onClose: () => void }) {
  const { adapter, command, issues, save } = useMarkSave(onClose);
  const { sheet } = adapter;
  const catalog = usePcCatalogAdapter();
  const [picked, setPicked] = useState<PcBuildOrigin>();
  // A species whose choice asks its lineage holds the lineage as the feature picked there: a lineage typed beside the
  // typed species goes with it (10cut-R1).
  const [asksLineage, setAsksLineage] = useState(false);
  const [answers, setAnswers] = useState<AcquireAnswers>(NO_ANSWERS);
  const [refused, setRefused] = useState<Record<string, string>>({});
  // A typed background's own parts (increases, feat, proficiencies) go with it.
  // What another source still gives stays (p4e-R3).
  const { others, loading: othersLoading } = useOtherGrants(sheet.build);
  const cleared = part === "background" ? withoutPcBackgroundCustom(sheet.build, sheet.entity, others) : { build: sheet.build, entity: sheet.entity };
  const previous = cleared.build;
  const owner = previous.classes.find(entry => entry.id === classId);
  const next: PcBuild = !picked ? previous : part === "class"
    ? { ...previous, classes: previous.classes.map(entry => entry.id === classId ? { ...entry, origin: picked } : entry) }
    : part === "subclass"
      ? { ...previous, classes: previous.classes.map(entry => entry.id === classId ? { ...entry, subclass: picked } : entry) }
      : { ...(part === "species" && asksLineage ? withoutLineage(previous) : previous), [part]: picked };
  const items = picked ? changedAcquisitions(previous, next) : [];
  // The scores sent have everything that goes taken off once: the background's own split, then the points of its feat (B-R7).
  const released = useReleasedIncreases(sheet, { build: next, sent: cleared.entity.abilityScores });
  const { scores } = released;
  const scoresMoved = !sameJson(scores, sheet.entity.abilityScores);
  const { preview, refresh } = useAcquirePreview(catalog, { build: released.build, entity: { ...sheet.entity, abilityScores: scores }, previous }, items, answers);
  const { vitals, loading: vitalsLoading } = useSavedVitals(sheet, released, preview, answers);
  const refusal = usePickRefusal(preview);
  const title = `Link ${part === "subclass" ? "subclass" : part} to the Compendium`;
  if (!picked) {
    return (
      <PcOptionPicker
        isOpen
        presentation="modal"
        title={title}
        filter={part === "subclass" ? { kind: "subclass", parentId: owner?.origin.catalogId } : { kind: part }}
        onClose={onClose}
        onPick={option => {
          setPicked(pcBuildOrigin(option));
          setAsksLineage(option.choices.some(choice => choice.kind === "lineage"));
        }}
      />
    );
  }
  return (
    <Dialog isOpen title={title} onClose={onClose} className={styles.dialog}>
      <div className={styles.dialogBody}>
        <p>{picked.name} replaces the typed entry{part === "background" && sheet.build.background?.custom ? ", and the typed background's increases, feat and proficiencies go" : ""}. Lines named like something you already have start unticked.</p>
        {refusal.message && <p role="alert">{refusal.message}</p>}
        {!preview.loading && <VitalsPreview sheet={sheet} vitals={vitals} answers={answers} onAnswers={setAnswers} disabled={command.locked} />}
        <AcquirePlanList preview={preview} answers={answers} onAnswers={setAnswers} refused={refused} disabled={command.locked} />
        {issues.length > 0 && <ul className={styles.error} role="alert">{issues.map(text => <li key={text}>{text}</li>)}</ul>}
        <CommandNote command={command} />
        <div className={styles.dialogActions}>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            disabled={!!refusal.message || preview.loading || vitalsLoading || othersLoading || preview.invalid || command.locked}
            loading={command.pending}
            onClick={() => void save({
              expectedRevision: sheet.revisions.build, build: next, ...(scoresMoved ? { entity: { abilityScores: scores } } : {}),
              ...(preview.requests.length > 0 ? { acquire: preview.requests } : {}),
            }, adapter, vitals.confirm).then(outcome => {
              if (outcome?.kind === "invalid") {
                refusal.record(outcome.issues, preview.requests);
                setRefused(refusedLines(preview, outcome.issues).lines);
                refresh();
              } else if (outcome?.kind === "conflict") refresh();
            })}
          >Link and confirm</Button>
        </div>
      </div>
    </Dialog>
  );
}

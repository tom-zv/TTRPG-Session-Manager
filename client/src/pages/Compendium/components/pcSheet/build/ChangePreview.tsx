import { pcOwnMaximum } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { VitalsPreview } from "./VitalsPreview.js";
import { Fragment, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { PcChange, PcChangeRemoval } from "shared/DTO/pcSheets/changePlan.js";
import type { PcClassId, PcOrigin } from "shared/DTO/pcSheets/types.js";
import { pcTotalLevel } from "shared/domain/encounters/dnd5e/pcLevels.js";
import { pcCatalogOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { Button } from "src/components/Button/Button.js";
import { usePcSheetAdapter } from "../adapter.js";
import { CommandNote } from "../CommandNote.js";
import { NO_ANSWERS, refusedLines } from "../features/acquireDraft.js";
import { PcOptionPicker } from "../features/PcOptionPicker.js";
import { usePaladinOath } from "../features/PaladinOath.js";
import type { CommandState } from "../useCommand.js";
import { BuildLayoutContext, useStopEffects, type ChangeHost, StopShell, type DecisionFocus, type StopDecision } from "./BuildShell.js";
import { choiceDecisions, SlotTablesNote } from "./choiceDecisions.js";
import { droppedNames, removalNotes, useChangePlan, useLineageChange, type LineageTarget } from "./useChangePlan.js";
import styles from "./ChangePreview.module.css";

export type ChangeTarget =
  | Extract<PcChange, { kind: "removeLevels" }>
  | { kind: "class"; level: number }
  | { kind: "subclass"; classId: PcClassId }
  | { kind: "background" | "species" };

type Props = {
  host: ChangeHost;
  target: ChangeTarget;
  heading: string;
  rows: StopDecision[];
  focus: DecisionFocus;
  command: CommandState;
  blocked?: string;
  onClose: (saved: boolean) => void;
};

function List({ title, children }: { title: string; children: ReactNode[] }) {
  return (
    <section aria-label={title} className={styles.group}>
      <h5>{title}</h5>
      {children.length ? <ul>{children}</ul> : <p>Nothing</p>}
    </section>
  );
}

function keptReason(row: PcChangeRemoval, old: string) {
  if (row.kept === "unattributed") return `The sheet can't tell whether this came from ${old}. You can remove it yourself.`;
  if (row.kept === "customText") return "You changed the wording.";
  if (row.kept === "custom") return "Your own entry.";
  if (row.what === "training") return "Still granted by another answer.";
  if (row.what === "abilityIncrease") return "The original increase is unclear.";
  return undefined;
}

/** The stop stays mounted with its own draft while this decision has the workspace and foot bar. */
export function ChangePreview({ host, target, heading, rows, focus, command, blocked, onClose }: Props) {
  const adapter = usePcSheetAdapter();
  const { sheet } = adapter;
  const { build } = sheet;
  useStopEffects([
    ...(build.classes.length ? [{ label: "Level", now: String(pcTotalLevel(build)) }] : []),
    { label: "Max HP before saving", now: String(pcOwnMaximum(sheet.vitals)) },
  ]);
  const inPlace = useContext(BuildLayoutContext) === "wide";
  const { touch, report } = host;
  const undo = target.kind === "removeLevels";
  const rowKey = undo ? "class" : target.kind;
  const [chosen, setChange] = useState<Exclude<PcChange, { kind: "removeLevels" }>>();
  const change = undo ? target : chosen;
  const [answers, setAnswers] = useState(NO_ANSWERS);
  const oath = usePaladinOath(sheet, target.kind === "subclass" ? target.classId : undefined, chosen?.kind === "subclass" ? chosen.to : undefined);
  const { plan, preview, vitals, loading, save, error, refresh } = useChangePlan(oath.atoning && target.kind === "subclass" ? target : change, answers);
  const [refused, setRefused] = useState<{ id?: string; label: string; message: string }[]>([]);
  const title = useRef<HTMLHeadingElement>(null);
  const level = target.kind === "class" ? target.level : undo ? target.fromLevel : undefined;
  const classId = target.kind === "subclass" ? target.classId : build.levels?.find(record => record.level === level)?.classId;
  const entry = build.classes.find(candidate => candidate.id === classId);
  const old = undo || target.kind === "class" ? entry?.origin : target.kind === "subclass" ? entry?.subclass : build[target.kind];
  const replacement = chosen?.kind === "class" ? build.classes.find(candidate => candidate.id === chosen.toClassId)?.origin : chosen?.to;
  const label = undo ? `Level ${level}` : replacement?.name;
  const ready = plan && !loading;
  const touched = ready ? plan.touchedLevels.join(",") : "";
  useEffect(() => {
    touch(touched ? touched.split(",").map(Number) : []);
    return () => touch([]);
  }, [touch, touched]);
  useEffect(() => {
    if (ready) title.current?.focus();
  }, [ready]);
  const close = (saved: boolean) => {
    command.dismiss();
    focus.returnTo(saved && target.kind === "class" ? `level:${target.level}:hp` : rowKey);
    onClose(saved);
  };
  const submit = async () => {
    if (!save || !plan || reason || command.locked || !old || !label) return;
    const result = await command.submit(() => adapter.saveBuild(oath.confirm(save)), {
      describe: () => undo ? `Undid ${label}.` : oath.atoning ? `Began the trial for ${label}.` : `Changed ${old.name} to ${label}.`,
    });
    if (result?.kind === "ok") {
      report(droppedNames(sheet, result.sheet, plan.drops));
      close(true);
    } else if (result?.kind === "invalid") {
      // A refresh can hide the refused option itself. Keep the name from the submitted preview.
      const { lines, other } = refusedLines(preview, result.issues);
      setRefused([
        ...Object.entries(lines).map(([id, message]) => ({
          id, message, label: adds.find(view => view.id === id)?.line.label ?? label,
        })),
        ...other.map(message => ({ message, label })),
      ]);
      refresh();
    } else if (result?.kind === "conflict") {
      setRefused([]);
    }
  };

  const pick = (to: PcOrigin) => {
    if (!undo && target.kind !== "class") setChange({ ...target, to });
  };
  const chooser = undo ? null : target.kind === "class" ? (
    <div className={styles.choices}>
      <p>Move level {level} to another class you have.</p>
      {build.classes.filter(candidate => candidate.id !== classId).map(candidate => (
        <Button key={candidate.id} onClick={() => setChange({ ...target, toClassId: candidate.id })}>{candidate.origin.name}</Button>
      ))}
    </div>
  ) : (
    <PcOptionPicker
      isOpen
      presentation={inPlace ? "inline" : "modal"}
      title={target.kind === "subclass" ? `Choose ${entry?.origin.name} subclass` : `Choose ${target.kind}`}
      filter={{ kind: target.kind, ...(target.kind === "subclass" ? { parentId: entry?.origin.catalogId } : {}) }}
      excludeIds={old?.catalogId !== undefined && target.kind !== "background" ? new Set([old.catalogId]) : undefined}
      onPick={option => pick(pcCatalogOrigin(option))}
      onCustom={name => pick({ name })}
      onClose={() => close(false)}
    />
  );
  const adds = preview.nodes.flatMap(node => node.lines.filter(view => view.state === "add" && view.ticked));
  const lost = refused.filter(issue => !adds.some(view => view.id === issue.id));
  const removed = removalNotes(plan?.removes ?? [], build);
  const workspace = !change ? chooser : !ready ? <p role="status">Reading the Compendium…</p> : (
    <div className={styles.preview}>
      <h4 ref={title} tabIndex={-1}>Change preview</h4>
      {undo ? <p>Undo {label} · {old?.name}</p>
        : <p>{old?.name} → {replacement?.name}</p>}
      {oath.panel}
      <VitalsPreview sheet={sheet} vitals={vitals} answers={answers} onAnswers={setAnswers} disabled={command.locked} />
      <List title="Removes">
        {plan.removes.map((row, i) => <li key={i}>{row.label}{removed[i] && <small>{removed[i]}</small>}</li>)}
      </List>
      <List title="Adds">
        {[
          ...adds.map(({ id, line, detail }) => (
            <li key={id}>
              {line.label}
              {detail && <small>{detail}</small>}
              {refused.filter(issue => issue.id === id).map(issue => <span key={issue.message} role="alert">{issue.message}</span>)}
            </li>
          )),
          ...lost.map(({ label, message }, i) => <li key={i}>{label}<span role="alert">{message}</span></li>),
        ]}
      </List>
      <List title="Keeps">
        {plan.keeps.map((row, i) => (
          <li key={i}>{row.label}<small>{keptReason(row, old?.name ?? "the old answer")}</small></li>
        ))}
      </List>
      {plan.pending.length > 0 && (
        <List title="Checked on save">
          {plan.pending.map((row, i) => <li key={i}>{row.label}</li>)}
        </List>
      )}
      <SlotTablesNote tables={preview.tables} />
      {!undo && <Button size="sm" variant="ghost" disabled={command.locked} onClick={() => {
        setChange(undefined);
        setAnswers(NO_ANSWERS);
        setRefused([]);
        command.dismiss();
      }}>Choose a different {target.kind}</Button>}
    </div>
  );
  const unavailable = !old || (change && !label) || (change?.kind === "class" && classId === change.toClassId)
    || (!undo && change && change.kind !== "class" && change.kind !== "background" && old.catalogId !== undefined && old.catalogId === replacement?.catalogId);
  const reason = blocked ?? oath.issue ?? (unavailable ? "This answer has changed. Cancel and choose again." : error);
  return (
    <StopShell
      label={undo ? "Undo level" : `Change ${target.kind}`}
      heading={heading}
      headingNote={undo ? "Undo this level" : `Changing ${target.kind}`}
      decisions={rows.map(row => row.key === rowKey
        ? { ...row, answer: replacement ? `${old?.name} → ${replacement.name}` : row.answer, actions: undefined, workspace, panelHeading: false }
        : { ...row, actions: undefined, workspace: undefined })}
      focus={focus}
      changing={rowKey}
      onSubmit={() => void submit()}
      after={<CommandNote command={command} />}
      hint={reason ?? "Only this change will be saved. You can finish open choices afterwards."}
      actions={(
        <>
          <Button variant="ghost" disabled={command.pending} onClick={() => close(false)}>Cancel change</Button>
          {change && <Button type="submit" variant="primary" loading={command.pending} disabled={!save || command.locked || Boolean(reason)}>Confirm change</Button>}
        </>
      )}
    />
  );
}

/** Keep the Origin draft mounted behind this single-answer change, including on refusal. */
export function LineageChangePreview({ target, command, focus, blocked, onClose }: {
  target: LineageTarget;
  command: CommandState;
  focus: DecisionFocus;
  blocked?: string;
  onClose: () => void;
}) {
  const adapter = usePcSheetAdapter();
  const { sheet } = adapter;
  const [answers, setAnswers] = useState(NO_ANSWERS);
  const [attempt, setAttempt] = useState(0);
  const { preview, refresh, vitals, save, error, adds, removes, keeps, pending, loading, unavailable, stale } = useLineageChange(target, answers);
  const rows = choiceDecisions({
    preview, answers, onAnswers: next => {
      command.dismiss();
      setAnswers(next);
    },
    scores: sheet.entity.abilityScores, disabled: command.locked,
    keep: (choice, node) => node.depth > 0 || choice.key === target.key,
  });
  const [root, ...children] = rows;
  const decisions = root && !stale
    ? [{
      ...root, key: target.rowKey, answer: <>{target.current} → {root.answer}</>,
      workspace: <Fragment key={attempt}>{root.workspace}</Fragment>,
    }, ...children] : [];
  const unfinished = children.find(row => row.state === "open");
  const reason = blocked ?? error ?? (unfinished && target.kind === "trait" ? `Complete ${unfinished.label}.` : undefined);
  const close = () => {
    command.dismiss();
    onClose();
  };
  const retry = () => {
    refresh();
    // Clear the rejected option's search too, so the refreshed alternatives are visible.
    setAttempt(value => value + 1);
    setAnswers(NO_ANSWERS);
    focus.returnTo(target.rowKey);
  };
  const submit = async () => {
    if (!save || reason || command.locked) return;
    const result = await command.submit(() => adapter.saveBuild(save), { describe: () => `Changed Custom Lineage ${target.kind}.` });
    if (result?.kind === "ok") close();
    else if (result?.kind === "invalid" || result?.kind === "conflict") retry();
  };
  return (
    <StopShell
      label={`Change ${target.kind}`}
      heading="Origin"
      headingNote={`Changing Custom Lineage ${target.kind}`}
      decisions={decisions}
      focus={focus}
      onSubmit={() => void submit()}
      after={(
        <>
          <CommandNote command={command} />
          {!loading && unavailable && !stale && <Button size="sm" disabled={command.locked} onClick={retry}>Refresh choices</Button>}
          {save && (
            <div className={styles.preview}>
              <h4>Change preview</h4>
              <VitalsPreview sheet={sheet} vitals={vitals} answers={answers} onAnswers={setAnswers} disabled={command.locked} />
              <List title="Removes">{removes.map((label, i) => <li key={i}>{label}</li>)}</List>
              <List title="Adds">{adds.map(({ id, line, detail }) => <li key={id}>{line.label}{detail && <small>{detail}</small>}</li>)}</List>
              <List title="Keeps">{keeps.map((label, i) => <li key={i}>{label}</li>)}</List>
              {pending.length > 0 && <List title="Checked on save">{pending.map((label, i) => <li key={i}>{label}</li>)}</List>}
              <SlotTablesNote tables={preview.tables} />
            </div>
          )}
        </>
      )}
      hint={reason ?? "Only this change will be saved."}
      actions={(
        <>
          <Button variant="ghost" disabled={command.pending} onClick={close}>Cancel change</Button>
          <Button type="submit" variant="primary" loading={command.pending} disabled={!save || command.locked || Boolean(reason)}>Confirm change</Button>
        </>
      )}
    />
  );
}

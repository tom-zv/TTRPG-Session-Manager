import { useState } from "react";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuildSave, PcClassId, PcOrigin, PcSheet } from "shared/DTO/pcSheets/types.js";
import type { PaladinOathDecision } from "shared/DTO/pcSheets/paladin.js";
import { EVIL_ALIGNMENTS, OTHER_ALIGNMENTS, needsOathApproval, oathAlignment, oathChoice } from "shared/domain/encounters/dnd5e/pcPaladin/oath.js";
import { deathKnight, paladinOf } from "shared/domain/encounters/dnd5e/pcPaladin/traits.js";
import { usePcCatalogAdapter } from "../catalogAdapter.js";
import styles from "./PaladinOath.module.css";

interface Answers {
  mode?: "correct" | "atone";
  deity?: string;
  alignment?: string;
  approved?: boolean;
  demonstrated?: boolean;
  completed?: boolean;
  mistaken?: boolean;
}

/** Fill a new oath, change one or correct a previous answer. The table decisions travel with that same Build save. */
export function usePaladinOath(sheet: PcSheet, classId?: PcClassId, chosen?: PcOrigin, level?: number) {
  const catalog = usePcCatalogAdapter();
  const pc = paladinOf(sheet.build);
  const owner = classId && pc?.entry.id === classId ? pc : undefined;
  const held = sheet.build.classes.find(row => row.id === classId);
  const earlier = !owner?.oath && chosen ? held?.subclass?.catalogId : undefined;
  const history = classId && !(held && deathKnight(held)) && (owner || classId === sheet.build.paladinAtonement?.classId)
    ? sheet.build.paladinAtonement : undefined;
  const id = chosen?.catalogId;
  const trial = history?.trial;
  const [correction, setCorrection] = useState<{ revision: number; option: number }>();
  const replace = trial && !chosen && correction?.revision === sheet.revisions.build ? correction.option : undefined;
  const details = catalog?.useDetails([...new Set([id, trial, replace, earlier].filter((key): key is number => typeof key === "number"))]);
  const option = id !== undefined ? details?.options.get(id) : undefined;
  const pending = typeof trial === "number" ? details?.options.get(trial) : undefined;
  const goal = !pending?.placement?.hidden ? pending : undefined;
  const replacement = replace ? details?.options.get(replace) : undefined;
  const leaving = !!chosen && (owner?.oath === "oathbreaker" || earlier !== undefined && needsOathApproval(details?.options.get(earlier)));
  const selecting = needsOathApproval(option);
  const cancel = selecting && trial !== undefined;
  const key = `${classId}:${id}:${chosen?.name}:${sheet.revisions.build}:${replace}`;
  const [draft, setDraft] = useState<{ key: string; answers: Answers }>();
  const answers: Answers = draft?.key === key ? draft.answers : {};
  const set = (fields: Answers) => setDraft({ key, answers: { ...answers, ...fields } });
  const mode = leaving ? answers.mode : undefined;
  const atoning = mode === "atone";
  const old = sheet.build.story.alignment ?? sheet.entity.alignment;
  const alignments: readonly string[] = selecting ? EVIL_ALIGNMENTS : OTHER_ALIGNMENTS;
  const prior = oathAlignment(old);
  const alignment = answers.alignment ?? (prior && alignments.includes(prior) ? prior : "");
  const needsAlignment = selecting || atoning || trial !== undefined && !!chosen;
  let decision: PaladinOathDecision | undefined;
  let issue = oathChoice(option, level ?? held?.level);
  if (owner && id !== undefined && !option) issue = details?.loading ? "Reading this oath…" : "This oath is unavailable. Choose another.";
  if (!issue && trial !== undefined && chosen && id !== trial && !cancel) issue = "Choose the oath agreed for this trial.";
  if (!issue && needsAlignment && !alignment) issue = selecting ? "Choose the evil alignment to save in Story." : "Choose a non-evil alignment to save in Story.";
  if (!issue && replace) {
    if (!replacement || replacement.placement?.hidden || !replacement.metadata.paladin || needsOathApproval(replacement) || oathChoice(replacement)) {
      issue = "Choose an available Sacred Oath.";
    } else if (!answers.approved) issue = "Confirm the DM’s approval of the new trial oath.";
    else decision = { kind: "replaceTrial", approved: true, replacement: replace };
  } else if (!issue && cancel) {
    if (!answers.approved || !answers.mistaken) issue = "Confirm the mistaken trial and your DM’s approval.";
    else decision = { kind: "cancelTrial", approved: true, mistaken: true };
  } else if (!issue && trial !== undefined && chosen) {
    if (!answers.completed) issue = "Confirm that you completed the DM’s trial.";
    else decision = { kind: "trial", completed: true };
  } else if (!issue && selecting) {
    if (!answers.approved) issue = "Confirm the DM’s approval.";
    else decision = { kind: "fall", approved: true };
  } else if (!issue && leaving) {
    if (atoning && id && !history && answers.demonstrated && answers.approved && answers.deity?.trim()) {
      decision = { kind: "atone", demonstrated: true, approved: true, replacement: id, deity: answers.deity.trim() };
    } else if (mode === "correct" && answers.mistaken) decision = { kind: "correct", mistaken: true };
    else issue = atoning ? "Choose the deity and confirm the requirements for atonement." : "Choose why you are replacing Oathbreaker.";
  }
  const confirm = (save: PcBuildSave): PcBuildSave => decision ? {
    ...save, paladinOath: decision,
    ...(needsAlignment && { build: { ...save.build, story: { ...save.build.story, alignment } } }),
  } : save;
  const panel = selecting || leaving || trial !== undefined ? <div className={styles.panel}>
    {leaving && <>
      <label>Reason for changing Oathbreaker
        <select value={mode ?? ""} onChange={event => setDraft({ key, answers: { mode: event.target.value as Answers["mode"] } })}>
          <option value="">Choose the change</option>
          {!history && <option value="atone" disabled={!id}>Begin atonement</option>}
          <option value="correct">Correct a mistaken selection</option>
        </select>
      </label>
      {history && <p>A second fall cannot be atoned for.</p>}
      {mode === "correct" && <label className={styles.check}>
        <input type="checkbox" checked={!!answers.mistaken} onChange={e => set({ mistaken: e.target.checked })} />
        I selected Oathbreaker in error. This corrects the sheet without an atonement.
      </label>}
    </>}
    {selecting && <>
      <strong>Oathbreaker · Paladin 3+</strong>
      {cancel ? <label className={styles.check}>
        <input type="checkbox" checked={!!answers.mistaken} onChange={e => set({ mistaken: e.target.checked })} />
        I started this trial in error. Restore Oathbreaker without recording an atonement.
      </label> : <p>Replaces the previous oath’s spells and features. {history && "After this second fall, no further atonement is possible."}</p>}
    </>}
    {trial !== undefined && !cancel && <>
      <strong>Trial · {goal?.name ?? "Awaiting the chosen oath"}</strong>
      {!chosen && <p>Started in error? Choose Oathbreaker under Change trial oath to correct it with your DM.</p>}
      {!goal && !details?.loading && <p>This oath is unavailable. Ask the DM to restore it or agree on another oath and change it at Paladin level 3.</p>}
      <p>Deity · {history?.deity}. Until you complete the trial, you have the Paladin class benefits and no oath benefits.</p>
      {replacement && !replacement.placement?.hidden && <label className={styles.check}>
        <input type="checkbox" checked={!!answers.approved} onChange={e => set({ approved: e.target.checked })} />
        My DM approved changing the pending oath to {replacement.name}. The trial is still required.
      </label>}
      {chosen && id === trial && <label className={styles.check}>
        <input type="checkbox" checked={!!answers.completed} onChange={e => set({ completed: e.target.checked })} />
        I completed the quest or trial set by my DM.
      </label>}
    </>}
    {needsAlignment && <label>Save in Story · current alignment {old?.trim() || "unset"}
      <select value={alignment} onChange={e => set({ alignment: e.target.value })}>
        <option value="">Choose alignment</option>
        {alignments.map(value => <option key={value}>{value}</option>)}
      </select>
    </label>}
    {atoning && <>
      <p>Lose Oathbreaker now. {chosen?.name} grants its benefits only after your quest or trial. Return to Paladin level 3 to finish it.</p>
      <label>Chosen deity
        <input maxLength={80} value={answers.deity ?? ""} onChange={event => set({ deity: event.target.value })} />
      </label>
      <label className={styles.check}><input type="checkbox" checked={!!answers.demonstrated} onChange={e => set({ demonstrated: e.target.checked })} />
        I have shown my change of alignment in words and deeds.
      </label>
    </>}
    {(selecting || atoning) && <label className={styles.check}>
      <input type="checkbox" checked={!!answers.approved} onChange={e => set({ approved: e.target.checked })} />
      {atoning ? "My DM approved atonement, including my chosen deity and oath." : "My DM approved this choice."}
    </label>}
  </div> : undefined;
  const changeTrial = (next?: PcCatalogOptionDetail) => {
    setCorrection(next && { revision: sheet.revisions.build, option: next.id });
    setDraft(undefined);
  };
  // Keep focus on the outstanding trial without presenting it as a skipped subclass.
  const inProgress = trial && !chosen && !replace ? {
    label: "Oath trial", stateLabel: "In progress", answer: goal?.name ?? "Awaiting the chosen oath",
  } : undefined;
  return { atoning, issue, confirm, panel, trial, goal, replace, changeTrial, inProgress };
}

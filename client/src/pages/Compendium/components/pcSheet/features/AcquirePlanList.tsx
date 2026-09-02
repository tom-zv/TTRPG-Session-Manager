import type { PcAcquireLine, PcBuild } from "shared/DTO/pcSheets/types.js";
import { CATALOG_KIND_LABELS } from "./buildChanges.js";
import { ChoiceFields } from "./ChoiceFields.js";
import type { AcquireAnswers, AcquireLineView, AcquireNode, AcquirePreview } from "./acquireDraft.js";
import styles from "./AcquirePlanList.module.css";

const GROUPS: { label: string; kinds: PcAcquireLine["kind"][] }[] = [
  { label: "Class", kinds: ["hitDie", "classRules"] },
  { label: "Features", kinds: ["feature"] },
  { label: "Limited uses", kinds: ["pool"] },
  { label: "Spells", kinds: ["spellSource", "spell"] },
  { label: "Proficiencies", kinds: ["save", "skill", "training"] },
  { label: "Ability scores", kinds: ["abilityIncrease"] },
  { label: "Speed and senses", kinds: ["speed", "sense"] },
];

type AcquirePlanListProps = {
  preview: AcquirePreview;
  answers: AcquireAnswers;
  onAnswers: (next: AcquireAnswers) => void;
  /** Line IDs the server refused on the last save, with its message. */
  refused?: Record<string, string>;
  disabled?: boolean;
  /** Says which options can no longer be read. Off where the host says so itself. */
  showUnavailable?: boolean;
};

/** The names the build gives the options it links by ID. */
function linkedName(build: PcBuild, optionId: number): string | undefined {
  const origins = [
    ...build.classes.flatMap(entry => [entry.origin, entry.subclass]),
    build.species, build.background,
    ...build.features.map(feature => feature.source),
  ];
  return origins.find(origin => origin?.catalogId === optionId)?.name;
}

/**
 * What acquiring options adds, as a tick list per option (design §6): one section per option and per
 * feature it grants, its open choices, and its lines grouped by kind. A line the character holds reads
 * as held; one that waits for a choice is unticked with the reason.
 */
export function AcquirePlanList({ preview, answers, onAnswers, refused = {}, disabled = false, showUnavailable = true }: AcquirePlanListProps) {
  const tick = (line: AcquireLineView, ticked: boolean) => onAnswers({ ...answers, ticks: { ...answers.ticks, [line.id]: ticked } });
  const answer = (node: AcquireNode, drafts: AcquireAnswers["choices"][string]) =>
    onAnswers({ ...answers, choices: { ...answers.choices, [node.id]: drafts } });

  return (
    <div className={styles.plan}>
      {preview.loading && <p className={styles.muted} role="status">Reading the Compendium…</p>}
      {showUnavailable && preview.unavailable.map(optionId => (
        <p key={optionId} className={styles.muted} role="status">
          No longer available: {linkedName(preview.build, optionId) ?? "an option"} was hidden or removed in the Compendium, so it adds nothing.
        </p>
      ))}
      {preview.nodes.filter(node => !isQuiet(node)).map(node => (
        <section key={node.id} className={styles.node} data-depth={Math.min(node.depth, 2)} aria-label={`What ${node.option.name} adds`}>
          <h5 className={styles.nodeHeading}>
            {node.option.name}
            <span className={styles.kind}>{CATALOG_KIND_LABELS[node.option.kind]}</span>
          </h5>
          {node.choices.length > 0 && (
            <ChoiceFields definitions={node.choices} value={node.drafts} onChange={drafts => answer(node, drafts)} errors={node.errors} />
          )}
          {node.earlierChoices.length > 0 && (
            <details className={styles.earlier}>
              <summary>Open choices from earlier levels ({node.earlierChoices.length})</summary>
              <ChoiceFields definitions={node.earlierChoices} value={node.drafts} onChange={drafts => answer(node, drafts)} errors={node.errors} />
            </details>
          )}
          <PlanLines lines={node.lines.filter(line => !line.earlier && !tucked(node, line))} onTick={tick} refused={refused} disabled={disabled} />
          {node.lines.some(line => !line.earlier && tucked(node, line)) && (
            <details className={styles.earlier}>
              <summary>{`Already has (${node.lines.filter(line => !line.earlier && tucked(node, line)).length})`}</summary>
              <PlanLines lines={node.lines.filter(line => !line.earlier && tucked(node, line))} onTick={tick} refused={refused} disabled={disabled} />
            </details>
          )}
          {node.lines.some(line => line.earlier) && (
            <details className={styles.earlier}>
              <summary>Offered at an earlier level ({node.lines.filter(line => line.earlier).length})</summary>
              <PlanLines lines={node.lines.filter(line => line.earlier)} onTick={tick} refused={refused} disabled={disabled} />
            </details>
          )}
          {node.lines.length === 0 && node.choices.length === 0 && <p className={styles.muted}>Nothing new.</p>}
        </section>
      ))}
      {!preview.loading && preview.unavailable.length === 0 && preview.nodes.length > 0 && preview.nodes.every(isQuiet) && (
        <p className={styles.muted}>Nothing new.</p>
      )}
    </div>
  );
}

/**
 * On a level-up the lines the character already holds fold away, so what the level adds stands out.
 * A first acquisition keeps them in place: there they explain why a line adds nothing.
 */
const tucked = (node: AcquireNode, line: AcquireLineView) => !node.fresh && line.state === "held";

/**
 * A held option with nothing new to add or answer, such as most features on a level-up, or a granted
 * option with nothing of its own: its parent already lists it as a feature line.
 */
const isQuiet = (node: AcquireNode) => node.choices.length === 0 && node.earlierChoices.length === 0
  && (node.depth > 0 && node.lines.length === 0 || !node.fresh && node.lines.every(line => line.state === "held" || line.state === "fixed"));

function PlanLines({ lines, onTick, refused, disabled }: {
  lines: AcquireLineView[];
  onTick: (line: AcquireLineView, ticked: boolean) => void;
  refused: Record<string, string>;
  disabled: boolean;
}) {
  return GROUPS.map(group => {
    const shown = lines.filter(line => group.kinds.includes(line.line.kind));
    if (shown.length === 0) return null;
    return (
      <fieldset key={group.label} className={styles.group}>
        <legend className={styles.groupHeading}>{group.label}</legend>
        <ul className={styles.lines}>
          {shown.map(line => <PlanLine key={line.id} line={line} onTick={onTick} refusal={refused[line.id]} disabled={disabled} />)}
        </ul>
      </fieldset>
    );
  });
}

function PlanLine({ line, onTick, refusal, disabled }: {
  line: AcquireLineView; onTick: (line: AcquireLineView, ticked: boolean) => void; refusal?: string; disabled: boolean;
}) {
  const note = line.state === "held" ? "Already has it." : line.reason;
  return (
    <li className={styles.line} data-state={line.state}>
      <label className={styles.lineLabel}>
        <input
          type="checkbox"
          checked={line.ticked}
          disabled={disabled || line.state !== "add"}
          onChange={event => onTick(line, event.target.checked)}
        />
        <span className={styles.lineText}>
          <span>{line.line.label}</span>
          {line.detail && <span className={styles.detail}>{line.detail}</span>}
          {note && <span className={styles.reason}>{note}</span>}
        </span>
      </label>
      {refusal && <p className={styles.error} role="alert">{refusal}</p>}
    </li>
  );
}

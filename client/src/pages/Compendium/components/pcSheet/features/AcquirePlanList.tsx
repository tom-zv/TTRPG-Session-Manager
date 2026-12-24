import type { PcAcquireLine, PcBuild } from "shared/DTO/pcSheets/types.js";
import { pcUnavailableFeat } from "shared/domain/encounters/dnd5e/pcAcquire/branches.js";
import { CATALOG_KIND_LABELS } from "./buildChanges.js";
import { PendingOptionTag } from "./choosers/OptionChooser.js";
import { choiceEligibility, RemovesNote, SlotTablesNote } from "../build/choiceDecisions.js";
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
  { label: "Speed, senses and defenses", kinds: ["speed", "sense", "defense"] },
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

/** What a node draws: its lines, the folded ones, and its choices. */
type NodeView = {
  node: AcquireNode;
  lines: AcquireLineView[];
  held: AcquireLineView[];
  earlierLines: AcquireLineView[];
  earlierChoices: AcquireNode["choices"];
};

/**
 * On a level-up the lines the character already holds fold away, so what the level adds stands out.
 * A first acquisition keeps them in place: there they explain why a line adds nothing.
 */
const tucked = (node: AcquireNode, line: AcquireLineView) => !node.fresh && line.state === "held";

function viewOf(node: AcquireNode): NodeView {
  const current = node.lines.filter(line => !line.earlier);
  return {
    node,
    lines: current.filter(line => !tucked(node, line)),
    held: current.filter(line => tucked(node, line)),
    earlierLines: node.lines.filter(line => line.earlier),
    earlierChoices: node.earlierChoices,
  };
}

/** Says that a feat a background just taken prints is not here; one held from before says so on Origin. */
const missing = (node: AcquireNode) => node.fresh ? pcUnavailableFeat(node.option) : undefined;

/**
 * A node with nothing to draw: a held option with nothing new to add or answer, such as most features on a level-up, or a granted
 * option with nothing of its own: its parent already lists it as a feature line.
 */
function isQuiet({ node, earlierChoices }: NodeView): boolean {
  if (missing(node)) return false;
  if (node.choices.length > 0 || earlierChoices.length > 0) return false;
  return node.depth > 0 && node.lines.length === 0 || !node.fresh && node.lines.every(line => line.state === "held" || line.state === "fixed");
}

/**
 * What acquiring options adds (design §6): one section per option and per feature it grants, its open
 * choices, and its lines grouped by kind. What is granted is taken, so the lines read as a plain list;
 * it becomes a tick list only while a line is unticked or refused. A line that waits for a choice, or one the character holds, says so.
 */
export function AcquirePlanList({
  preview, answers, onAnswers, refused = {}, disabled = false, showUnavailable = true,
}: AcquirePlanListProps) {
  const views = preview.nodes.map(viewOf);
  const shown = views.filter(view => !isQuiet(view));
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
      {shown.map(view => (
        <PlanNode
          key={view.node.id}
          view={view}
          build={preview.build}
          answers={answers}
          onAnswers={onAnswers}
          onChoices={drafts => answer(view.node, drafts)}
          refused={refused}
          disabled={disabled}
        />
      ))}
      {!preview.loading && <SlotTablesNote tables={preview.tables} />}
      {!preview.loading && preview.unavailable.length === 0 && preview.nodes.length > 0 && shown.length === 0 && (
        <p className={styles.muted}>Nothing new.</p>
      )}
    </div>
  );
}

function PlanNode({ build, view, answers, onAnswers, onChoices, refused, disabled }: {
  build: PcBuild;
  view: NodeView;
  answers: AcquireAnswers;
  onAnswers: (next: AcquireAnswers) => void;
  onChoices: (drafts: AcquireAnswers["choices"][string]) => void;
  refused: Record<string, string>;
  disabled: boolean;
}) {
  const { node, lines, held, earlierLines, earlierChoices } = view;
  // An unticked or refused line is always in view: the tick list opens by itself for it (nothing offers to untick).
  const ticking = lines.some(line => line.state === "add" && !line.ticked) || lines.some(line => refused[line.id] !== undefined);
  const tick = (line: AcquireLineView, ticked: boolean) =>
    onAnswers({ ...answers, ticks: { ...answers.ticks, [line.id]: ticked } });
  const tag = ({ line }: AcquireLineView) => {
    const target = line.apply?.kind === "feature" ? line.apply.optionId : undefined;
    if (!target) return;
    const choice = node.reached.find(entry => line.key === `${node.option.id}:feature:choice.${entry.key}.${target}`);
    const eligibility = choice && choiceEligibility(build, node, choice);
    const pick = choice && node.drafts[choice.key]?.picks.find(entry => entry.catalogId === target);
    return eligibility && pick ? <PendingOptionTag eligibility={eligibility} picks={[pick]} /> : null;
  };
  const lineProps = { onTick: tick, refused, disabled, tag };

  return (
    <section className={styles.node} data-depth={Math.min(node.depth, 2)} aria-label={`What ${node.option.name} adds`}>
      <div className={styles.nodeHead}>
        <h5 className={styles.nodeHeading}>
          {node.option.name}
          <span className={styles.kind}>{CATALOG_KIND_LABELS[node.option.kind]}</span>
        </h5>
      </div>
      {node.choices.length > 0 && (
        <ChoiceFields node={node} proposed={build} definitions={node.choices} value={node.drafts} onChange={onChoices} errors={node.errors} owner={node.option} review={node.review} />
      )}
      {earlierChoices.length > 0 && (
        <details className={styles.earlier}>
          <summary>Open choices from earlier levels ({earlierChoices.length})</summary>
          <ChoiceFields node={node} proposed={build} definitions={earlierChoices} value={node.drafts} onChange={onChoices} errors={node.errors} owner={node.option} review={node.review} />
        </details>
      )}
      <RemovesNote names={node.removes} checks={node.checks} />
      {missing(node) && <p className={styles.muted}>{missing(node)}</p>}
      <div className={styles.groups}>
        <PlanLines lines={lines} ticking={ticking} {...lineProps} />
      </div>
      {held.length > 0 && (
        <details className={styles.earlier}>
          <summary>{`Already has (${held.length})`}</summary>
          <PlanLines lines={held} ticking={ticking} {...lineProps} />
        </details>
      )}
      {earlierLines.length > 0 && (
        <details className={styles.earlier}>
          <summary>Offered at an earlier level ({earlierLines.length})</summary>
          <PlanLines lines={earlierLines} ticking {...lineProps} />
        </details>
      )}
      {node.lines.length === 0 && node.choices.length === 0 && !missing(node) && <p className={styles.muted}>Nothing new.</p>}
    </section>
  );
}

function PlanLines({ lines, ticking, onTick, refused, disabled, tag }: {
  tag: (line: AcquireLineView) => React.ReactNode;
  lines: AcquireLineView[];
  /** Draws each line with its tick box; otherwise a plain list of what is added. */
  ticking: boolean;
  onTick: (line: AcquireLineView, ticked: boolean) => void;
  refused: Record<string, string>;
  disabled: boolean;
}) {
  return GROUPS.map(group => {
    const shown = lines.filter(line => group.kinds.includes(line.line.kind));
    if (shown.length === 0) return null;
    const items = (
      <ul className={styles.lines} data-ticking={ticking || undefined}>
        {shown.map(line => (
          <PlanLine tag={tag(line)} key={line.id} line={line} ticking={ticking} onTick={onTick} refusal={refused[line.id]} disabled={disabled} />
        ))}
      </ul>
    );
    // A tick list is a group of controls; a plain list is read under its small heading.
    return ticking ? (
      <fieldset key={group.label} className={styles.group}>
        <legend className={styles.groupHeading}>{group.label}</legend>
        {items}
      </fieldset>
    ) : (
      <div key={group.label} className={styles.group}>
        <h6 className={styles.groupHeading}>{group.label}</h6>
        {items}
      </div>
    );
  });
}

/** Why a line adds nothing or waits, said as a state word with its colour. */
function lineNote(line: AcquireLineView): { text: string; tone: "muted" | "waiting" } | undefined {
  if (line.state === "held") return { text: "Already has it.", tone: "muted" };
  if (!line.reason) return undefined;
  return { text: line.reason, tone: line.state === "open" ? "waiting" : "muted" };
}

function PlanLine({ line, ticking, onTick, refusal, disabled, tag }: {
  tag: React.ReactNode;
  line: AcquireLineView; ticking: boolean; onTick: (line: AcquireLineView, ticked: boolean) => void; refusal?: string; disabled: boolean;
}) {
  const note = lineNote(line);
  // Plain, a line left out (ticked off) is never drawn: the list is open whenever one is.
  const text = (
    <span className={styles.lineText}>
      <span className={styles.lineName}>{line.line.label}{tag}</span>
      {line.detail && <span className={styles.detail}>{line.detail}</span>}
      {note && <span className={styles.reason} data-tone={note.tone}>{note.text}</span>}
    </span>
  );
  return (
    <li className={styles.line} data-state={line.state}>
      {ticking ? (
        <label className={styles.lineLabel}>
          <input
            type="checkbox"
            checked={line.ticked}
            disabled={disabled || line.state !== "add"}
            onChange={event => onTick(line, event.target.checked)}
          />
          {text}
        </label>
      ) : <span className={styles.lineLabel}>{text}</span>}
      {refusal && <p className={styles.error} role="alert">{refusal}</p>}
    </li>
  );
}

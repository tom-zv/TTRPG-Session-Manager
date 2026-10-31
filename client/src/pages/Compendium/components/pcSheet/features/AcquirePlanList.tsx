import { useId, useState } from "react";
import type { PcCatalogChoice, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcAcquireLine, PcBuild } from "shared/DTO/pcSheets/types.js";
import { isPcOriginKind } from "shared/domain/encounters/dnd5e/pcAcquire.js";
import { Button } from "src/components/Button/Button.js";
import { heldOrigin, originChoicesAnswered } from "../build/buildStatus.js";
import { CATALOG_KIND_LABELS } from "./buildChanges.js";
import { ChoiceFields, type ChoiceDraft } from "./ChoiceFields.js";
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
  /**
   * `level`: a Level stop. Only what this level adds is drawn: no held lines, nothing offered at an
   * earlier level, and an option that adds nothing and asks nothing at this level gets no section.
   * `acquire` (default): an option acquired now, where a held line still explains why it adds nothing.
   */
  stage?: "acquire" | "level";
  /**
   * At a Level stop: whether a held class, species or background's earlier choice is answered, judged
   * over every option the build holds (`originChoicesAnswered`). Without it only the preview's options are.
   */
  originAnswered?: OriginAnswered;
};

type OriginAnswered = (option: PcCatalogOptionDetail, choice: PcCatalogChoice) => boolean;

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

const drafted = (draft: ChoiceDraft | undefined) =>
  draft !== undefined && (draft.picks.length > 0 || draft.distribution !== undefined || Boolean(draft.text?.trim()));

function viewOf(node: AcquireNode, stage: "acquire" | "level", answered: OriginAnswered): NodeView {
  const current = node.lines.filter(line => !line.earlier);
  if (stage === "level") {
    return {
      node,
      lines: current.filter(line => line.state !== "held"),
      held: [],
      earlierLines: [],
      // A held class, species or background stores no answers, so its earlier choices come back on every
      // level (X35): only those the build does not hold an answer to are offered, and one answered here
      // stays while its answer is given.
      earlierChoices: isPcOriginKind(node.option.kind)
        ? node.earlierChoices.filter(choice => drafted(node.drafts[choice.key]) || !answered(node.option, choice))
        : node.earlierChoices,
    };
  }
  return {
    node,
    lines: current.filter(line => !tucked(node, line)),
    held: current.filter(line => tucked(node, line)),
    earlierLines: node.lines.filter(line => line.earlier),
    earlierChoices: node.earlierChoices,
  };
}

/**
 * A node with nothing to draw. At a Level stop: nothing added and nothing asked at this level. Otherwise
 * a held option with nothing new to add or answer, such as most features on a level-up, or a granted
 * option with nothing of its own: its parent already lists it as a feature line.
 */
function isQuiet({ node, lines, earlierChoices }: NodeView, stage: "acquire" | "level"): boolean {
  if (node.choices.length > 0 || earlierChoices.length > 0) return false;
  if (stage === "level") return lines.length === 0;
  return node.depth > 0 && node.lines.length === 0 || !node.fresh && node.lines.every(line => line.state === "held" || line.state === "fixed");
}

/**
 * What acquiring options adds (design §6): one section per option and per feature it grants, its open
 * choices, and its lines grouped by kind. What is granted is taken, so the lines read as a plain list;
 * "Leave something out…" turns an option's lines into a tick list, which stays open while a line is
 * unticked or refused. A line that waits for a choice, or one the character holds, says so.
 */
export function AcquirePlanList({
  preview, answers, onAnswers, refused = {}, disabled = false, showUnavailable = true, stage = "acquire", originAnswered,
}: AcquirePlanListProps) {
  const answered = originAnswered ?? originChoicesAnswered(
    preview.nodes.filter(node => node.depth === 0 && isPcOriginKind(node.option.kind)).map(heldOrigin), preview.build);
  const views = preview.nodes.map(node => viewOf(node, stage, answered));
  const shown = views.filter(view => !isQuiet(view, stage));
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
          answers={answers}
          onAnswers={onAnswers}
          onChoices={drafts => answer(view.node, drafts)}
          refused={refused}
          disabled={disabled}
        />
      ))}
      {!preview.loading && preview.unavailable.length === 0 && preview.nodes.length > 0 && shown.length === 0 && (
        <p className={styles.muted}>Nothing new.</p>
      )}
    </div>
  );
}

function PlanNode({ view, answers, onAnswers, onChoices, refused, disabled }: {
  view: NodeView;
  answers: AcquireAnswers;
  onAnswers: (next: AcquireAnswers) => void;
  onChoices: (drafts: AcquireAnswers["choices"][string]) => void;
  refused: Record<string, string>;
  disabled: boolean;
}) {
  const { node, lines, held, earlierLines, earlierChoices } = view;
  const linesId = useId();
  // Opened by the player; it stays open once they tick or untick something, until Done.
  const [expanded, setExpanded] = useState(false);
  const optional = lines.filter(line => line.state === "add");
  // An unticked or refused line is always in view, so the tick list opens by itself for it.
  const mustShow = optional.some(line => !line.ticked) || lines.some(line => refused[line.id] !== undefined);
  const ticking = expanded || mustShow;
  const tick = (line: AcquireLineView, ticked: boolean) => {
    setExpanded(true);
    onAnswers({ ...answers, ticks: { ...answers.ticks, [line.id]: ticked } });
  };
  const lineProps = { onTick: tick, refused, disabled };

  return (
    <section className={styles.node} data-depth={Math.min(node.depth, 2)} aria-label={`What ${node.option.name} adds`}>
      <div className={styles.nodeHead}>
        <h5 className={styles.nodeHeading}>
          {node.option.name}
          <span className={styles.kind}>{CATALOG_KIND_LABELS[node.option.kind]}</span>
        </h5>
        {optional.length > 0 && !(ticking && mustShow) && (
          <Button
            size="sm"
            variant="ghost"
            className={styles.leaveOut}
            aria-expanded={ticking}
            aria-controls={linesId}
            onClick={() => setExpanded(!expanded)}
          >
            {ticking ? "Done" : "Leave something out…"}
          </Button>
        )}
      </div>
      {node.choices.length > 0 && (
        <ChoiceFields definitions={node.choices} value={node.drafts} onChange={onChoices} errors={node.errors} />
      )}
      {earlierChoices.length > 0 && (
        <details className={styles.earlier}>
          <summary>Open choices from earlier levels ({earlierChoices.length})</summary>
          <ChoiceFields definitions={earlierChoices} value={node.drafts} onChange={onChoices} errors={node.errors} />
        </details>
      )}
      <div id={linesId} className={styles.groups}>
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
      {node.lines.length === 0 && node.choices.length === 0 && <p className={styles.muted}>Nothing new.</p>}
    </section>
  );
}

function PlanLines({ lines, ticking, onTick, refused, disabled }: {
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
          <PlanLine key={line.id} line={line} ticking={ticking} onTick={onTick} refusal={refused[line.id]} disabled={disabled} />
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

function PlanLine({ line, ticking, onTick, refusal, disabled }: {
  line: AcquireLineView; ticking: boolean; onTick: (line: AcquireLineView, ticked: boolean) => void; refusal?: string; disabled: boolean;
}) {
  const note = lineNote(line);
  // Plain, a line left out (ticked off) is never drawn: the list is open whenever one is.
  const text = (
    <span className={styles.lineText}>
      <span className={styles.lineName}>{line.line.label}</span>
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

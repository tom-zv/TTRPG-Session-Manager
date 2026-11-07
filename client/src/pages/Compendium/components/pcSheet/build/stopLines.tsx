import { useId, useMemo, type ReactNode } from "react";
import type { PcCatalogChoice, PcCatalogOptionDetail, PcCatalogSuggestion } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcClassId } from "shared/DTO/pcSheets/types.js";
import { isPcOriginKind, pcAcquireOwner, pcOriginAt } from "shared/domain/encounters/dnd5e/pcAcquire.js";
import { Button } from "src/components/Button/Button.js";
import type { PcCatalogAdapter } from "../catalogAdapter.js";
import type { AcquireAnswers, AcquireLineView, AcquireNode, AcquirePreview } from "../features/acquireDraft.js";
import { removeFeature } from "../features/buildChanges.js";
import { useAcquirePreview, type AcquirePreviewBase } from "../features/useAcquirePreview.js";
import type { StopDecision } from "./BuildShell.js";
import styles from "./stopLines.module.css";

// The lines of a Level or finished stop that start unticked (p4d-R1), each with one place: what a pick made
// at the stop gives is taken by default, the spells of an alternative package come with the package picked
// on the choice's row, a line that would duplicate something the player typed is a tick row of its own,
// and a line offered at an earlier level is left to that level.

const ORIGIN_ONLY = new Set(["species", "lineage", "background"]);

/**
 * The lines a stop takes by default: the ability increases of a feat, subclass or feature that is new at
 * the stop (Durable's CON +1), and the spells of the package picked (`packageTickIds`). One the character
 * already holds is `held` (an increase's `applied` mark, a spell in its source), so it is never sent twice;
 * one the player turned off stays off.
 */
export function standardTickIds(preview: AcquirePreview, answers: AcquireAnswers): string[] {
  const increases = preview.nodes.flatMap(node => !node.fresh || ORIGIN_ONLY.has(node.option.kind) ? [] : node.lines
    .filter(view => view.state === "add" && !view.ticked && !view.earlier && view.line.unticked === "abilityIncrease" && answers.ticks[view.id] === undefined)
    .map(view => view.id));
  return [...increases, ...packageTickIds(preview, answers)];
}

/** The acquire preview with the stop's standard lines ticked (`standardTickIds`). */
export function useStandardPreview(catalog: PcCatalogAdapter | null, base: AcquirePreviewBase, items: Parameters<typeof useAcquirePreview>[2], answers: AcquireAnswers) {
  const probe = useAcquirePreview(catalog, base, items, answers);
  const key = standardTickIds(probe.preview, answers).join("\n");
  const taken = useMemo(() => key === "" ? answers
    : { ...answers, ticks: { ...answers.ticks, ...Object.fromEntries(key.split("\n").map(id => [id, true])) } }, [answers, key]);
  const standard = useAcquirePreview(catalog, base, items, taken);
  return key === "" ? probe : standard;
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** A Compendium feature the stop would add while the player has one typed by hand under the same name. */
export type TypedTwin = { node: AcquireNode; view: AcquireLineView; name: string };

export function typedTwins(nodes: readonly AcquireNode[], build: PcBuild): TypedTwin[] {
  return nodes.flatMap(node => node.lines.flatMap(view => {
    const { apply } = view.line;
    // A line waiting on something else (a choice, the class it follows) is not a twin's to answer.
    if (view.state !== "add" || view.earlier || view.unavailable || view.line.unticked !== undefined || apply?.kind !== "feature") return [];
    const typed = build.features.find(feature => feature.source.catalogId === undefined && sameName(feature.name, apply.name));
    return typed ? [{ node, view, name: typed.name }] : [];
  }));
}

/** The build without the typed features a ticked twin replaces: the Compendium's comes with the save's acquire. */
export function withoutReplacedTwins(build: PcBuild, twins: readonly TypedTwin[]): PcBuild {
  const names = twins.filter(twin => twin.view.ticked).map(twin => twin.name);
  if (names.length === 0) return build;
  return build.features
    .filter(feature => feature.source.catalogId === undefined && names.some(name => sameName(name, feature.name)))
    .reduce((current, feature) => removeFeature(current, feature.id), build);
}

/** A small row whose one control is a tick on the row itself, off by default; its panel says what the tick does. */
export function tickRow({ key, label, checked, onChange, answer, explain, disabled }: {
  key: string;
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  answer: string;
  explain: ReactNode;
  disabled?: boolean;
}): StopDecision {
  return {
    key,
    label,
    state: "done",
    answer,
    actions: (
      <label className={styles.tick}>
        <input type="checkbox" checked={checked} disabled={disabled} aria-label={label} onChange={event => onChange(event.target.checked)} />
      </label>
    ),
    workspace: <p className={styles.muted}>{explain}</p>,
  };
}

/** One tick row per typed twin, after the rows of the option that brings it. */
export function twinRows(twins: readonly TypedTwin[], answers: AcquireAnswers, onAnswers: (answers: AcquireAnswers) => void, disabled?: boolean): StopDecision[] {
  return twins.map(({ view, name }) => tickRow({
    key: `twin:${view.id}`,
    label: `Replace your typed ${name} with the Compendium's`,
    checked: view.ticked,
    onChange: checked => onAnswers({ ...answers, ticks: { ...answers.ticks, [view.id]: checked } }),
    answer: view.ticked ? "Replaced" : "Your typed one stays",
    explain: `Ticked, the Compendium's ${view.line.label} is added and the ${name} you typed is removed. Left as it is, your typed ${name} stays and nothing is added for it.`,
    disabled,
  }));
}

/**
 * Lines a save was refused for (the Compendium changed since the stop opened), each with a way to go on
 * without it: "Leave it out" turns its tick off, and the next Confirm sends the rest.
 */
export function RefusedLines({ preview, lines, onLeaveOut, disabled }: {
  preview: AcquirePreview;
  lines: Record<string, string>;
  onLeaveOut: (lineId: string) => void;
  disabled?: boolean;
}) {
  const entries = Object.entries(lines);
  if (entries.length === 0) return null;
  const views = new Map(preview.nodes.flatMap(node => node.lines.map(view => [view.id, view] as const)));
  return (
    <div className={styles.refused} role="alert">
      <p>The Compendium changed since this opened. Check these and try again, or leave them out:</p>
      <ul className={styles.refusedLines}>
        {entries.map(([lineId, message]) => {
          const view = views.get(lineId);
          const label = view?.line.label ?? "A line";
          return (
            <li key={lineId} className={styles.refusedLine}>
              <span>{label}: {message}</span>
              {view?.ticked && (
                <Button size="sm" variant="ghost" disabled={disabled} aria-label={`Leave out ${label}`} onClick={() => onLeaveOut(lineId)}>Leave it out</Button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

const NOUNS: Record<string, [string, string]> = {
  Features: ["feature", "features"],
  Proficiencies: ["proficiency", "proficiencies"],
  Cantrips: ["cantrip", "cantrips"],
  Spells: ["spell", "spells"],
  Increases: ["ability increase", "ability increases"],
};

/**
 * The gist of a summary in words, for its closed disclosure: "3 features, 2 proficiencies, 2 cantrips".
 * `cantrips` of the Spells group are counted as cantrips. Groups without a noun (class rules, speed) stay inside.
 */
export function summaryGist(groups: readonly { label: string; lines: string[] }[], cantrips = 0): string {
  const counts = groups.flatMap(({ label, lines }) => label === "Spells"
    ? [["Cantrips", Math.min(cantrips, lines.length)] as const, ["Spells", lines.length - Math.min(cantrips, lines.length)] as const]
    : [[label, lines.length] as const]);
  return counts.flatMap(([label, count]) => {
    const noun = NOUNS[label];
    return noun && count > 0 ? [`${count} ${count === 1 ? noun[0] : noun[1]}`] : [];
  }).join(", ");
}

// ─── Alternative spell packages (p4d-R1) ──────────────────────────────────────

/** The importer's manual choice of an option whose spells come in alternative packages (a land's circle spells). */
export const PACKAGE_CHOICE = "spell-package";

export type SpellPackage = {
  /** The Compendium's name for it; none when it has none. */
  name?: string;
  /** How it is shown and answered: its name, or its spells in level order. */
  label: string;
  /** The plan line keys of its spells (`<option>:spell:<group>|<name>|<source>`, as `resolveAcquirePlan` makes them). */
  lineKeys: ReadonlySet<string>;
};

/**
 * The option's alternative spell packages, by the group its spell suggestions carry. Packages the
 * Compendium does not name cannot be told apart (their spells share one group), so an option with
 * none named has no packages here and its spells are ticked one by one instead.
 */
export function spellPackages(option: PcCatalogOptionDetail): SpellPackage[] {
  if (!option.choices.some(choice => choice.key === PACKAGE_CHOICE)) return [];
  const groups = new Map<string, PcCatalogSuggestion[]>();
  for (const spell of option.metadata.spellSuggestions ?? []) {
    if (spell.mode === "expanded") continue;
    const group = spell.group ?? "";
    groups.set(group, [...groups.get(group) ?? [], spell]);
  }
  const packages = [...groups].map(([group, spells]): SpellPackage => {
    const name = group.trim() || undefined;
    const inOrder = [...spells].sort((a, b) => (a.level ?? 0) - (b.level ?? 0)).map(spell => spell.name);
    return {
      ...(name !== undefined ? { name } : {}),
      label: name ?? [...new Set(inOrder)].join(", "),
      lineKeys: new Set(spells.map(spell => `${option.id}:spell:${[spell.group, spell.name, spell.source].filter(Boolean).join("|").toLowerCase()}`)),
    };
  });
  return packages.some(entry => entry.name !== undefined) ? packages : [];
}

/** A spell that waits for the package it belongs to. */
const isPackageLine = (view: AcquireLineView) => view.line.kind === "spell" && view.line.unticked === "choice";

/** The text a held class, subclass, species or background kept for its package (`choice.spell-package.<text>`). */
function heldPackageText(node: AcquireNode, build: PcBuild): string | undefined {
  if (!isPcOriginKind(node.option.kind)) return undefined;
  const classId = node.id.split(">")[0].split("@")[1] as PcClassId | undefined;
  const owner = pcAcquireOwner(node.option, { build, classId });
  const prefix = `choice.${PACKAGE_CHOICE}.`;
  return ((owner && pcOriginAt(build, owner)?.applied) ?? []).filter(mark => mark.startsWith(prefix)).at(-1)?.slice(prefix.length);
}

/**
 * The package a node takes: answered at this stop (`here`), or held from before (the feature's stored answer,
 * an origin's mark). `text` is the answer as given, also one that names no package.
 */
export function chosenPackage(node: AcquireNode, answers: AcquireAnswers, build: PcBuild): { chosen?: SpellPackage; here: boolean; text?: string } {
  const here = answers.choices[node.id]?.[PACKAGE_CHOICE]?.text?.trim() || undefined;
  const text = here ?? (node.drafts[PACKAGE_CHOICE]?.text?.trim() || heldPackageText(node, build));
  const chosen = text === undefined ? undefined
    : spellPackages(node.option).find(entry => sameName(entry.label, text) || (entry.name !== undefined && sameName(entry.name, text)));
  return { ...(chosen ? { chosen } : {}), here: here !== undefined, ...(text !== undefined ? { text } : {}) };
}

/**
 * The spells the picked package sends: those it has not given yet. A package picked here sends all it is
 * due (also what an earlier level left unsent); one held from before sends only what is new at this level.
 */
export function packageTickIds(preview: AcquirePreview, answers: AcquireAnswers): string[] {
  return preview.nodes.flatMap(node => {
    const { chosen, here } = chosenPackage(node, answers, preview.build);
    if (!chosen) return [];
    return node.lines.filter(view => view.state === "add" && !view.ticked && isPackageLine(view) && chosen.lineKeys.has(view.line.key)
      && (here || !view.earlier) && answers.ticks[view.id] === undefined).map(view => view.id);
  });
}

/** The package spells the save sends, for the summary: also those due from an earlier level. */
export const packageSpellsTaken = (preview: AcquirePreview): string[] =>
  preview.nodes.flatMap(node => node.lines.filter(view => view.state === "add" && view.ticked && isPackageLine(view)).map(view => view.line.label));

type PackageProps = {
  node: AcquireNode;
  choice: PcCatalogChoice;
  answers: AcquireAnswers;
  onAnswers: (answers: AcquireAnswers) => void;
  build: PcBuild;
  disabled?: boolean;
};

const withPackageText = (answers: AcquireAnswers, node: AcquireNode, text: string): AcquireAnswers => ({
  ...answers, choices: { ...answers.choices, [node.id]: { ...answers.choices[node.id], [PACKAGE_CHOICE]: { picks: [], text, dirty: true } } },
});

/** One choice among the packages, each by its name: the pick is the answer, and its spells come with it. */
function SpellPackageChooser({ node, choice, answers, onAnswers, build, disabled }: PackageProps) {
  const id = useId();
  const { chosen, text } = chosenPackage(node, answers, build);
  return (
    <fieldset className={styles.packages} disabled={disabled}>
      <legend className="visually-hidden">{choice.label}</legend>
      {spellPackages(node.option).map(entry => (
        <label key={entry.label} className={styles.package}>
          <input type="radio" name={`${id}-package`} checked={entry.label === chosen?.label} onChange={() => onAnswers(withPackageText(answers, node, entry.label))} />
          <span>{entry.label}</span>
        </label>
      ))}
      {text !== undefined && !chosen && <p className={styles.muted}>Typed earlier: {text}</p>}
    </fieldset>
  );
}

/** Packages the Compendium does not name: their spells as tick rows, off by default, under the choice's own text. */
function PackageSpellTicks({ node, choice, answers, onAnswers, disabled, lines }: PackageProps & { lines: AcquireLineView[] }) {
  const tick = (view: AcquireLineView, on: boolean) => {
    const ticks = { ...answers.ticks, [view.id]: on };
    // The ticked spells are the answer, kept as the choice's text (an origin's mark), so the choice is not asked again.
    const text = lines.filter(line => line.id === view.id ? on : line.ticked).map(line => line.line.label).join(", ");
    onAnswers({ ...withPackageText(answers, node, text), ticks });
  };
  return (
    <fieldset className={styles.packages} disabled={disabled}>
      <legend className={styles.muted}>{choice.kind === "manual" ? choice.text : choice.label}</legend>
      {lines.map(view => (
        <label key={view.id} className={styles.package}>
          <input type="checkbox" checked={view.ticked} onChange={event => tick(view, event.target.checked)} />
          <span>{view.line.label}</span>
        </label>
      ))}
    </fieldset>
  );
}

/**
 * The decision of an option's "Spell package" choice: a choice among its packages (or, when none is named,
 * its spells to tick), in place of the typed answer. Undefined for any other choice.
 */
export function packageDecision(props: PackageProps): { answer: string; done: boolean; workspace: ReactNode } | undefined {
  const { node, choice, answers, build } = props;
  if (choice.key !== PACKAGE_CHOICE || choice.kind !== "manual") return undefined;
  if (spellPackages(node.option).length > 0) {
    const { chosen } = chosenPackage(node, answers, build);
    return { answer: chosen?.label ?? "Not chosen", done: chosen !== undefined, workspace: <SpellPackageChooser {...props} /> };
  }
  const lines = node.lines.filter(view => view.state === "add" && isPackageLine(view));
  if (lines.length === 0) return undefined;
  const ticked = lines.filter(view => view.ticked).map(view => view.line.label);
  return { answer: ticked.length > 0 ? ticked.join(", ") : "Not chosen", done: ticked.length > 0, workspace: <PackageSpellTicks {...props} lines={lines} /> };
}

/** `choiceDecisions` rows with each "Spell package" row answered by its packages (`packageDecision`). */
export function withPackageChoices(rows: StopDecision[], { preview, answers, onAnswers, disabled }: {
  preview: AcquirePreview;
  answers: AcquireAnswers;
  onAnswers: (answers: AcquireAnswers) => void;
  disabled?: boolean;
}): StopDecision[] {
  return rows.map(row => {
    const node = preview.nodes.find(entry => row.key === `${entry.id}:${PACKAGE_CHOICE}`);
    const choice = node && [...node.choices, ...node.earlierChoices].find(entry => entry.key === PACKAGE_CHOICE);
    const decision = node && choice && packageDecision({ node, choice, answers, onAnswers, build: preview.build, disabled });
    return decision ? { ...row, answer: decision.answer, state: decision.done ? "done" : "open", workspace: decision.workspace } : row;
  });
}

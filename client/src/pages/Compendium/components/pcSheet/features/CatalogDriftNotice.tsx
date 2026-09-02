import { useId, useState } from "react";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcClassId, PcFeatureId, PcOrigin, PcOriginRef, PcSheet } from "shared/DTO/pcSheets/types.js";
import { parsePcOriginRef, pcBuildOrigins, refreshPcOrigin, resolveAcquirePlan } from "shared/domain/encounters/dnd5e/pcAcquire.js";
import { classCasting } from "shared/domain/encounters/dnd5e/pcClassRules.js";
import { Button } from "src/components/Button/Button.js";
import { canRun, usePcSheetAdapter } from "../adapter.js";
import { usePcCatalogAdapter, type PcCatalogAdapter } from "../catalogAdapter.js";
import { CommandNote } from "../CommandNote.js";
import { useCommand } from "../useCommand.js";
import { characterLevelOf, keepRules, lostRules } from "./acquireDraft.js";
import { castingText, scalingText } from "./rulesText.js";
import styles from "./CatalogDriftNotice.module.css";

/** Origins a player reviews: a pool or spell source follows the option that brought it. */
const REVIEWED = new Set(["class", "subclass", "species", "background", "feature"]);

type Drift = { ref: PcOriginRef; origin: PcOrigin; state: "changed" | "removed" };

export function driftedOrigins(sheet: PcSheet): Drift[] {
  const states = sheet.catalogStates ?? {};
  return pcBuildOrigins(sheet.build).flatMap(({ ref, origin }) => {
    const state = states[ref];
    return (state === "changed" || state === "removed") && REVIEWED.has(parsePcOriginRef(ref).kind) ? [{ ref, origin, state }] : [];
  });
}

/**
 * Notices for held origins the Compendium changed or removed since they were acquired (design §2 step 8,
 * §6 "Drift"). The sheet keeps its copy until the player reviews an update; a removed option has nothing to
 * update to. The review shows the differences worked out locally; `refreshOrigin` itself is never predicted.
 */
export function CatalogDriftNotice() {
  const { sheet } = usePcSheetAdapter();
  const catalog = usePcCatalogAdapter();
  const drifts = driftedOrigins(sheet);
  if (drifts.length === 0) return null;
  return (
    <section className={styles.notices} aria-label="Compendium changes">
      {drifts.map(drift => <DriftRow key={drift.ref} drift={drift} catalog={catalog} />)}
    </section>
  );
}

function DriftRow({ drift, catalog }: { drift: Drift; catalog: PcCatalogAdapter | null }) {
  const { sheet, context } = usePcSheetAdapter();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const canRefresh = drift.state === "changed" && catalog !== null && canRun(context, "refreshOrigin");
  return (
    <div className={styles.notice} data-state={drift.state}>
      <p className={styles.message}>
        {drift.state === "changed"
          ? <><strong>{drift.origin.name}</strong> changed in the Compendium. {sheet.entity.name} keeps the earlier version until you update it.</>
          : <><strong>{drift.origin.name}</strong> was removed from the Compendium. {sheet.entity.name} keeps its copy.</>}
      </p>
      {canRefresh && (
        <Button size="sm" variant="secondary" aria-expanded={open} aria-controls={open ? panelId : undefined} onClick={() => setOpen(value => !value)}>
          {open ? "Close review" : "Review update"}
        </Button>
      )}
      {open && catalog && <DriftReview id={panelId} drift={drift} catalog={catalog} onClose={() => setOpen(false)} />}
    </div>
  );
}

type Difference = { label: string; before: string; after: string };

function differences(before: PcBuild, after: PcBuild, ref: PcOriginRef): Difference[] {
  const changes: Difference[] = [];
  const add = (label: string, was: string | undefined, now: string | undefined) => {
    if ((was ?? "") !== (now ?? "")) changes.push({ label, before: was || "none", after: now || "none" });
  };
  const { kind, id } = parsePcOriginRef(ref);
  const origin = (build: PcBuild) => pcBuildOrigins(build).find(entry => entry.ref === ref)?.origin;
  add("Name", origin(before)?.name, origin(after)?.name);
  if (kind === "class" || kind === "subclass") {
    const was = before.classes.find(entry => entry.id === id);
    const now = after.classes.find(entry => entry.id === id);
    if (was && now) {
      add("Hit Die", `d${was.hitDie}`, `d${now.hitDie}`);
      const casting = (entry: typeof was) => entry.rules
        ? castingText(kind === "class" ? entry.rules.spellcasting : entry.rules.subclassSpellcasting)
        : classCasting(entry).maxSpellLevel >= 0 ? "Spellcasting by class name" : "No spellcasting";
      add("Spellcasting", casting(was), casting(now));
    }
  }
  if (kind === "feature") {
    const text = (build: PcBuild) => {
      const feature = build.features.find(entry => entry.id === id);
      return (feature?.sourceParagraphs ?? feature?.paragraphs)?.join("\n");
    };
    if (text(before) !== text(after)) changes.push({ label: "Rules text", before: "earlier text", after: "updated text" });
  }
  for (const pool of after.pools) {
    const was = before.pools.find(entry => entry.id === pool.id);
    if (!was || was === pool) continue;
    const limit = (entry: typeof pool) => entry.scaling ? scalingText(entry.scaling, after.classes) : `${entry.capacity}`;
    add(`${pool.label} uses`, limit(was), limit(pool));
    if (JSON.stringify(was.recovery) !== JSON.stringify(pool.recovery)) {
      changes.push({ label: `${pool.label} recovery`, before: "yours", after: "the Compendium's" });
    }
  }
  for (const source of after.spellSources) {
    const was = before.spellSources.find(entry => entry.id === source.id);
    if (was && was !== source) add(`${source.origin.name} spell ability`, was.ability?.toUpperCase(), source.ability?.toUpperCase());
  }
  return changes;
}

function DriftReview({ id, drift, catalog, onClose }: { id: string; drift: Drift; catalog: PcCatalogAdapter; onClose: () => void }) {
  const adapter = usePcSheetAdapter();
  const { sheet } = adapter;
  const command = useCommand();
  const catalogId = drift.origin.catalogId;
  const details = catalog.useDetails(catalogId === undefined ? [] : [catalogId]);
  const option: PcCatalogOptionDetail | undefined = catalogId === undefined ? undefined : details.options.get(catalogId);
  const [ticks, setTicks] = useState<Record<string, boolean>>({});
  const [keep, setKeep] = useState<Record<string, boolean>>({});
  const [dropped, setDropped] = useState<string[]>([]);

  if (!option) {
    return (
      <div id={id} className={styles.review} role="status">
        {details.loading || catalogId === undefined ? "Reading the Compendium…" : "This option is not available to you now."}
      </div>
    );
  }
  const refreshed = refreshPcOrigin(sheet.build, drift.ref, option);
  if (!refreshed) return <div id={id} className={styles.review} role="status">This entry no longer links the option.</div>;

  const { kind, id: localId } = parsePcOriginRef(drift.ref);
  const changes = differences(sheet.build, refreshed, drift.ref);
  const lost = lostRules(sheet.entity, sheet.build, refreshed);
  const plan = resolveAcquirePlan(option, {
    build: refreshed, entity: sheet.entity, characterLevel: characterLevelOf(refreshed),
    ...(kind === "class" || kind === "subclass" ? { classId: localId as PcClassId } : {}),
    ...(kind === "feature" ? { featureId: localId as PcFeatureId } : {}),
  });
  // Lines the update could also add. They start unticked: the player may have left them out on purpose.
  const extra = plan.lines.filter(line => line.apply && !line.alreadyPresent && !line.unticked && line.key !== `${option.id}:feature:${option.id}`);

  const confirm = async () => {
    let expected = sheet.revisions.build;
    const kept = lost.filter(rule => keep[rule.label]);
    if (kept.length > 0) {
      // Keeping a rule the update removes is the player's own change, saved first.
      const saved = await command.submit(() => adapter.saveBuild({ expectedRevision: expected, build: keepRules(sheet.build, kept) }));
      if (saved?.kind !== "ok") return;
      expected = saved.sheet.revisions.build;
    }
    const keys = extra.filter(line => ticks[line.key]).map(line => line.key);
    const outcome = await command.submit(
      { kind: "refreshOrigin", originRef: drift.ref, ...(keys.length > 0 ? { keys } : {}), expected: { build: expected } },
      { describe: () => `${option.name} updated from the Compendium.` },
    );
    if (outcome?.kind === "ok") {
      const issues = outcome.sheet.refreshIssues ?? [];
      if (issues.length > 0) setDropped(issues.map(issue => issue.message));
      else onClose();
    }
  };

  return (
    <div id={id} className={styles.review} role="region" aria-label={`Update ${drift.origin.name}`}>
      {changes.length > 0 ? (
        <ul className={styles.changes}>
          {changes.map(change => (
            <li key={change.label}>
              <span className={styles.changeLabel}>{change.label}</span> {change.before} → <strong>{change.after}</strong>
            </li>
          ))}
        </ul>
      ) : <p className={styles.muted}>Only details the sheet does not show changed.</p>}
      <p className={styles.muted}>Your own text and the answers that still fit are kept.</p>
      {lost.map(rule => (
        <label key={rule.label} className={styles.check}>
          <input type="checkbox" checked={keep[rule.label] ?? false} onChange={event => setKeep({ ...keep, [rule.label]: event.target.checked })} />
          <span>{rule.label} came from the class's name and goes with this update. Keep it as your own {rule.poolId ? "counter" : "setting"}.</span>
        </label>
      ))}
      {extra.length > 0 && (
        <fieldset className={styles.extra}>
          <legend className={styles.changeLabel}>Also add</legend>
          {extra.map(line => (
            <label key={line.key} className={styles.check}>
              <input type="checkbox" checked={ticks[line.key] ?? false} onChange={event => setTicks({ ...ticks, [line.key]: event.target.checked })} />
              <span>{line.label}</span>
            </label>
          ))}
        </fieldset>
      )}
      {dropped.length > 0 && (
        <div role="alert" className={styles.dropped}>
          <p>Updated. These answers no longer fit and were dropped:</p>
          <ul>{dropped.map((message, index) => <li key={index}>{message}</li>)}</ul>
          <Button size="sm" onClick={onClose}>Done</Button>
        </div>
      )}
      <CommandNote command={command} />
      {dropped.length === 0 && (
        <div className={styles.actions}>
          <Button size="sm" variant="primary" disabled={command.locked} loading={command.pending} onClick={() => void confirm()}>
            Update {drift.origin.name}
          </Button>
          <Button size="sm" onClick={onClose}>Not now</Button>
        </div>
      )}
    </div>
  );
}

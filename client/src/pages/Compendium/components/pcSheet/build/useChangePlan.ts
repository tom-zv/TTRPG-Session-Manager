import { previewVitals } from "./VitalsPreview.js";
import { useMemo } from "react";
import type { PcChange, PcChangePlan } from "shared/DTO/pcSheets/changePlan.js";
import type { PcBuildSave, PcSheet } from "shared/DTO/pcSheets/types.js";
import { pcAcquiredTrim, pcPlanUnprepared, resolveChangePlan } from "shared/domain/encounters/dnd5e/pcChangePlan.js";
import { validatePcBuildSave } from "shared/domain/encounters/dnd5e/pcSheetValidation.js";
import { isBound, usePcSheetAdapter } from "../adapter.js";
import { usePcCatalogAdapter, type PcCatalogDetails } from "../catalogAdapter.js";
import { changedAcquisitions, NO_ANSWERS, type AcquireAnswers, type AcquireItem } from "../features/acquireDraft.js";
import { useAcquirePreview } from "../features/useAcquirePreview.js";
import { heldItems } from "./buildStatus.js";

const noDetails = (): PcCatalogDetails => ({ options: new Map(), failed: new Set(), loading: false, refresh: () => {} });

/** A moved level acquires only its new class level. A replacement takes the whole option anew, even the same background. */
function additions(sheet: PcSheet, plan: PcChangePlan, change: PcChange): AcquireItem[] {
  if (change.kind === "class") return changedAcquisitions(sheet.build, plan.build);
  if (change.kind === "removeLevels" || change.to?.catalogId === undefined) return [];
  return [{ optionId: change.to.catalogId, ...(change.kind === "subclass" ? { classId: change.classId } : {}) }];
}

/** Report the old names, after checking which ids really are gone from the saved sheet or kept there unprepared (Q69). */
export function droppedNames(before: PcSheet, after: PcSheet, drops: PcChangePlan["drops"]) {
  const kept = (id: string) => after.build.spellSources.some(source => source.spells.some(entry => entry.id === id));
  const spells = before.build.spellSources.flatMap(source => source.spells)
    .filter(spell => drops.preparedSpellIds.includes(spell.id) && (!kept(spell.id) || !after.play.preparedSpellIds.includes(spell.id)));
  const pools = before.calculated.pools.filter(pool => drops.spentPoolIds.includes(pool.id) && !after.calculated.pools.some(entry => entry.id === pool.id));
  return [
    spells.length ? `No longer prepared: ${spells.map(spell => spell.name).join(", ")}.` : "",
    pools.length ? `Spent uses removed: ${pools.map(pool => pool.label).join(", ")}.` : "",
  ].filter(Boolean).join(" ");
}

/** Keep only the intended replacement in state. A new sheet (including a 409) always gets a new plan and revision. */
export function useChangePlan(change: PcChange | undefined, answers: AcquireAnswers = NO_ANSWERS) {
  const { sheet, context } = usePcSheetAdapter();
  const catalog = usePcCatalogAdapter();
  const replacementId = change?.kind === "class" || change?.kind === "removeLevels" ? undefined : change?.to?.catalogId;
  const ids = useMemo(() => {
    const options = new Set(heldItems(sheet.build).map(item => item.optionId));
    if (replacementId !== undefined) options.add(replacementId);
    return [...options];
  }, [sheet.build, replacementId]);
  const details = (catalog?.useDetails ?? noDetails)(ids);
  const planned = useMemo(() => change ? resolveChangePlan(sheet, change, details.options) : undefined, [change, sheet, details.options]);
  const items = change && planned ? additions(sheet, planned, change) : [];
  const base = {
    build: planned?.build ?? sheet.build, entity: { ...sheet.entity, ...planned?.entity },
    stored: sheet.build, previous: change?.kind === "class" ? sheet.build : undefined,
  };
  const { preview, refresh } = useAcquirePreview(catalog, base, items, NO_ANSWERS, { takeIncreases: true });
  const loading = details.loading || preview.loading;
  const undo = change?.kind === "removeLevels";
  // A level change shows and confirms the trim of the build its save stores, after the acquisitions it sends (19-R3).
  const levels = undo || change?.kind === "class";
  const settled = levels && !loading;
  const { build: acquiredBuild, entity: acquiredEntity } = preview;
  const plan = useMemo(() => planned && settled ? pcAcquiredTrim(sheet, planned, { build: acquiredBuild, entity: acquiredEntity }) : planned,
    [sheet, planned, settled, acquiredBuild, acquiredEntity]);
  const vitals = previewVitals(sheet, preview, answers, plan?.entity.hp);
  const bound = isBound(context);
  const refusal = plan?.keeps.find(row => row.what === "level")?.label;
  const unavailable = preview.unavailable.length > 0 || preview.nodes.some(node => node.lines.some(view => view.unavailable));
  const problem = refusal ?? (undo && change.fromLevel !== sheet.build.levels?.at(-1)?.level ? "The last level changed. Cancel and choose again."
    : bound && (undo || (plan && plan.entity.hp < sheet.entity.hp)) ? "The encounter controls hit points. Change this level after the encounter."
    : unavailable ? "An option is no longer available in this campaign. Choose another." : undefined);
  let save: PcBuildSave | undefined;
  let error = problem;
  if (plan && !loading && !problem) {
    const entity: NonNullable<PcBuildSave["entity"]> = { ...plan.entity };
    if (bound) delete entity.hp;
    // A level change names what it unprepares, so the save refuses a trim this preview did not show (19-R3).
    const decoded = validatePcBuildSave({
      expectedRevision: sheet.revisions.build, build: plan.build, entity,
      ...(preview.requests.length ? { acquire: preview.requests } : {}),
      ...(levels ? { unprepared: pcPlanUnprepared(plan) } : {}),
    });
    if (decoded.ok) save = vitals.confirm(decoded.value);
    else error = decoded.issues.map(issue => issue.message).join(" ");
  }
  return { plan, preview, vitals, loading, save, error, refresh };
}

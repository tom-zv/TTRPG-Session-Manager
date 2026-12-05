import { useId, useLayoutEffect, useRef, useState } from "react";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { Button } from "src/components/Button/Button.js";
import { usePcSheetAdapter } from "../adapter.js";
import { CommandNote } from "../CommandNote.js";
import { replaceFeature, useBuildSave } from "./buildChanges.js";
import { featureEntries, type FeatureEntry } from "./featureGroups.js";
import { hasAward, placeFeature, readerPlacement } from "./featurePlacement.js";
import styles from "./FeaturesTab.module.css";

export function FeaturePlacementForm({ entry, defaultLevel, onClose }: {
  entry: FeatureEntry; defaultLevel?: number; onClose: () => void;
}) {
  const { feature } = entry;
  const { sheet } = usePcSheetAdapter();
  const save = useBuildSave();
  const levelId = useId();
  const groupId = useId();
  const levelRef = useRef<HTMLSelectElement>(null);
  const structured = sheet.build.features.some(other => other.id === feature.id);
  const placement = readerPlacement(sheet.build, feature);
  const automaticLevel = hasAward(feature) || feature.acquiredAtLevel === undefined
    ? defaultLevel
    : featureEntries({
      ...sheet,
      build: {
        ...sheet.build,
        features: sheet.build.features.map(other => other.id === feature.id
          ? { ...other, acquiredAtLevel: undefined }
          : other),
      },
    }).find(other => other.feature.id === feature.id)?.timelineLevel;
  const [opening] = useState({
    level: (placement?.level ?? (hasAward(feature) ? undefined : feature.acquiredAtLevel))?.toString() ?? "",
    group: feature.combatManeuver?.toString() ?? "",
  });
  const [level, setLevel] = useState(opening.level);
  const [group, setGroup] = useState(opening.group);
  const levelChanged = level !== opening.level;
  const groupChanged = group !== opening.group;

  useLayoutEffect(() => {
    levelRef.current?.focus();
  }, []);

  return (
    <form
      className={styles.placementForm}
      aria-label={`Placement for ${feature.name}`}
      onSubmit={async event => {
        event.preventDefault();
        if (!levelChanged && !groupChanged) return;
        const outcome = await save.save(build => {
          const placed = levelChanged ? placeFeature(build, feature, { level: level ? Number(level) : null }) : build;
          return groupChanged ? replaceFeature(placed, feature.id, current => ({
            ...current, combatManeuver: group ? group === "true" : undefined,
          })) : placed;
        }, { describe: () => `Placement saved for ${feature.name}.` });
        if (outcome?.kind === "ok") onClose();
      }}
    >
      <div className={styles.placementFields}>
        <label htmlFor={levelId}>Acquired at character level</label>
        <select ref={levelRef} id={levelId} value={level} onChange={event => setLevel(event.target.value)}>
          <option value="">{automaticLevel === undefined ? "No known acquisition level" : `Known acquisition level (${automaticLevel})`}</option>
          {Array.from({ length: PC_LIMITS.level }, (_, index) => (
            <option key={index + 1} value={index + 1}>Level {index + 1}</option>
          ))}
        </select>
        {structured && (
          <>
            <label htmlFor={groupId}>Group</label>
            <select id={groupId} value={group} onChange={event => setGroup(event.target.value)}>
              <option value="">Automatic</option>
              <option value="true">Combat maneuvers</option>
              <option value="false">Original source</option>
            </select>
          </>
        )}
      </div>
      <CommandNote command={save.command} />
      {save.localIssues.map(issue => <p key={issue.path} role="alert" className={styles.error}>{issue.message}</p>)}
      <div className={styles.actions}>
        <Button size="sm" type="submit" variant="primary" disabled={save.command.locked || (!levelChanged && !groupChanged)}
          loading={save.command.pending}>Save placement</Button>
        <Button size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
      </div>
    </form>
  );
}

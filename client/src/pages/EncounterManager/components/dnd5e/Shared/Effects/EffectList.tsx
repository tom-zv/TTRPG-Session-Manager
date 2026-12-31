import { useEffect, useRef, useState } from "react";
import { effectKey, type EffectOffer, type EffectSuggestion } from "shared/DTO/effects/library.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { STANDARD_CONDITIONS } from "shared/domain/dnd5e/effects/conditionRules.js";
import { ConditionIcon } from "src/components/CombatEffects/ConditionIcon.js";
import { CONDITION_REMINDERS } from "src/components/CombatEffects/conditionIcons.js";
import { EffectEmblem } from "src/pages/Compendium/components/effects/EffectIcon.js";
import type { CombatTargets } from "../../../../hooks/useCombatTargets.js";
import { once } from "../PlayerActions/PlayerDraftParts.js";
import { CustomizeEffects } from "./CustomizeEffects.js";
import { effectDetail, titleCase } from "./effectText.js";
import { useEffectLists } from "./effectLists.js";
import { pickedConditions } from "./EffectRecipients.js";
import { StatusBadges } from "./StatusBadges.js";
import { concerns, memberLabel, type Board, type EffectPick, type usePickerLibrary } from "./useEffectPicker.js";
import styles from "./StatusPicker.module.css";

/** Rows the whole library renders before the viewer filters or asks for more. */
const ROW_LIMIT = 60;

/** Everything that can be chosen. A choice opens its review, and nothing here applies anything. */
export function EffectList({ board, targets, actor, recipients, read, choose }: {
  board: Board; targets: CombatTargets; actor?: DnD5eEntity; recipients: DnD5eEntity[];
  read: ReturnType<typeof usePickerLibrary>; choose: (pick: EffectPick) => void;
}) {
  const { editor, setEditor, viewer } = board;
  const { search, unusable, shown = ROW_LIMIT } = editor;
  const { authorized, draftLibrary, library, suggested, loading, refreshing, failed, refresh } = read;
  const [customizing, setCustomizing] = useState(false);
  const [selected, setSelected] = useState<number>();
  const { favorites, recent } = useEffectLists(viewer.userId);
  const list = useRef<HTMLDivElement>(null);
  const sole = useRef<HTMLElement[]>([]);
  useEffect(() => { sole.current = [...list.current?.querySelectorAll<HTMLElement>("[data-option]:enabled") ?? []]; });
  const customizable = actor && (viewer.isGm || actor.role === "pc") && authorized;

  if (customizing && actor) {
    const effect = draftLibrary?.find(item => item.kind === "library" && item.id === selected);
    return <>
      <div className={styles.line}>
        <button type="button" onClick={() => setCustomizing(false)}>Back to library</button>
        <strong>Customize for {memberLabel(actor, viewer.isGm)}</strong>
        <button type="button" onClick={refresh}>Refresh</button>
      </div>
      {authorized ? <label>Catalog effect <select value={effect?.id ?? ""} onChange={e => setSelected(Number(e.target.value))}>
        <option value="" disabled>Choose an effect…</option>
        {library.filter(item => item.kind === "library").map(item => <option key={item.id} value={item.id}>{item.preset.name} · {item.origin} #{item.id}</option>)}
      </select></label> : <p role="status">{loading ? "Checking access…" : "Character preferences unavailable."}</p>}
      {effect?.kind === "library" && <CustomizeEffects key={effect.id} viewer={viewer} entityId={actor.templateId} effect={effect} confirmed={authorized} />}
    </>;
  }

  const query = search.trim();
  const matches = (name: string) => name.toLowerCase().includes(query.toLowerCase());
  const conditions = STANDARD_CONDITIONS.filter(matches);
  // What was ready for an effect the new source has no use of. A condition or a one-off still can use its timing.
  const kept = unusable?.duration ? { duration: unusable.duration } : {};
  const custom = (name: string) => choose({ custom: { name }, overrides: kept });

  const offered = new Map(library.map(effect => [effectKey(effect), effect]));
  /** How many spells go by a name. Their book tells them apart. */
  const printings = new Map<string, number>();
  for (const { kind, preset: { name } } of library) if (kind === "spell") printings.set(name, (printings.get(name) ?? 0) + 1);
  const suggestions = new Map(suggested.map(suggestion => [effectKey(suggestion.effect), suggestion]));
  const listed = new Set<string>();
  /** Each effect once, where it comes first. */
  const rows = (found: (EffectOffer | undefined)[]) => found.flatMap(effect => {
    if (!effect || listed.has(effectKey(effect)) || !matches(effect.preset.name)) return [];
    listed.add(effectKey(effect));
    return [[effect, suggestions.get(effectKey(effect))] as const];
  });
  /** So that a spell comes before all the creatures that cast it. */
  const starts = (effect: EffectOffer) => Number(effect.preset.name.toLowerCase().startsWith(query.toLowerCase()));
  const suggestedRows = rows(suggested.map(({ effect }) => effect));
  const groups: [string, (readonly [EffectOffer, EffectSuggestion | undefined])[]][] = query
    ? [["Matching effects", [...suggestedRows, ...rows([...library].sort((a, b) => starts(b) - starts(a)))]]]
    : [[`Suggested${actor ? ` for ${memberLabel(actor, viewer.isGm)}` : ""}`, suggestedRows],
      ["Favorites", rows(favorites.map(key => offered.get(key)))],
      ["Recently used", rows(recent.map(key => offered.get(key)))],
      [listed.size ? "All other effects" : "All effects", rows(library)]];
  const last = groups.at(-1)![1];
  const option = ([effect, suggestion]: readonly [EffectOffer, EffectSuggestion | undefined]) => {
    const { preset } = effect;
    const pick = { installed: effect, suggestion, variantKey: suggestion?.choice?.variantKey, overrides: suggestion?.choice?.overrides ?? {} };
    const detail = [effectDetail(preset, suggestion), effect.kind === "spell" && printings.get(preset.name)! > 1 && effect.source].filter(Boolean).join(" · ");
    return <button key={effectKey(effect)} type="button" data-option className={styles.option}
      aria-label={preset.name} aria-description={detail} onClick={once(() => choose(pick))}>
      <EffectEmblem {...preset} condition={pickedConditions(pick, board.impliedConditions)[0]} />
      <span><b>{preset.name}</b><small>{detail}</small></span>
    </button>;
  };

  return <div ref={list}>
    {unusable && <p role="alert" className={styles.warning}>{unusable.name} is not available for this source. Choose another effect, or{" "}
      <button type="button" onClick={once(() => custom(unusable.name))}>use its name and timing as a one-off</button></p>}
    {editor.again && <p role="alert" className={styles.warning}>The chosen effect could not be kept. Choose it again.</p>}
    <div className={styles.search}>
      <input type="search" data-entry autoComplete="off" aria-label="Search conditions and effects" placeholder="Search conditions and effects" value={search}
        onChange={event => setEditor({ ...editor, search: event.target.value })}
        onKeyDown={event => {
          if (event.key !== "Enter" || event.repeat || event.nativeEvent.isComposing || !query) return;
          event.preventDefault();
          if (sole.current.length === 1) sole.current[0].click();
        }} />
      <button type="button" aria-label="One-off" className={styles.secondary} onClick={once(() => custom(query))}>＋ One-off</button>
    </div>
    <div className={styles.columns}>
      <section aria-label="Conditions">
        <h4>Conditions</h4>
        <div className={styles.grid}>
          {conditions.map(code => {
            const exhaustion = code === "exhaustion";
            const name = titleCase(code);
            const preset = { name, conditions: [{ name: code }] };
            const pick: EffectPick = { custom: preset, condition: true, overrides: exhaustion ? {} : kept };
            const looks = exhaustion ? [] : recipients.flatMap(member =>
              concerns(board, member, pickedConditions(pick, board.impliedConditions)).map(note => `${memberLabel(member, viewer.isGm)} · ${note}`));
            const off = exhaustion && (!viewer.isGm ? "Only the GM sets exhaustion." : targets.ids.length !== 1 && "Choose one target for exhaustion.");
            const hint = off || [...looks, CONDITION_REMINDERS[code]].join("\n");
            return <button key={code} type="button" data-option data-attention={looks.length > 0 || undefined} aria-label={name}
              title={hint} aria-description={hint} disabled={!!off} onClick={once(() => choose(pick))}>
              <ConditionIcon code={code} size={18} decorative /><span>{name}</span>
              {looks.length > 0 && <span className={styles.mark} aria-hidden="true">⚠</span>}
            </button>;
          })}
          {!conditions.length && <span className={styles.muted}>No conditions</span>}
        </div>
        <p className={styles.muted}>Select to configure. Nothing applies before its review.</p>
      </section>
      <section aria-label="Saved effects">
        {loading || refreshing ? <p role="status" className={styles.muted}>{loading ? "Loading effects…" : "Refreshing effects…"}</p> : null}
        {failed && <p role="alert">Library unavailable. You can still add a one-off.</p>}
        {groups.map(([title, found]) => found.length > 0 && <div key={title} role="group" aria-label={title}>
          <h4>{title}</h4>
          {(found === last ? found.slice(0, shown) : found).map(option)}
        </div>)}
        {last.length > shown && <button type="button" onClick={() => setEditor({ ...editor, shown: shown + ROW_LIMIT })}>
          Show more ({last.length - shown} more, or search)</button>}
        {query && !listed.size && <p className={styles.muted}>No saved effects.</p>}
        {query && <button type="button" className={styles.link} onClick={once(() => custom(query))}>Use “{query}” as a one-off</button>}
        <div className={styles.line}>
          <button type="button" className={styles.link} onClick={refresh}>Refresh</button>
          {customizable && <button type="button" className={styles.link} onClick={() => setCustomizing(true)}>Customize for {memberLabel(actor, viewer.isGm)}</button>}
          <a href="/compendium?section=effects" target="_blank" rel="noopener noreferrer">Create, fork or share presets ↗</a>
        </div>
      </section>
    </div>
    <div className={styles.line}>
      {recipients.map(member => <StatusBadges key={member.instanceId} member={member} manage={`Manage ${memberLabel(member, viewer.isGm)}`} />)}
    </div>
  </div>;
}

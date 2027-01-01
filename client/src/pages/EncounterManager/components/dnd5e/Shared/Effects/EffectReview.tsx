import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { effectKey } from "shared/DTO/effects/library.js";
import type { EffectDuration, EffectOverrides, EffectPreset, EffectRules, EffectSave } from "shared/DTO/effects/types.js";
import { effectAnchors } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import { sameConcentration } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { EffectApplication } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { STANDARD_CONDITIONS, isStandardCondition } from "shared/domain/dnd5e/effects/conditionRules.js";
import { CHANGE_HOSTS } from "shared/domain/dnd5e/changeForm.js";
import { validStatChanges } from "shared/domain/dnd5e/statChange.js";
import { grantTexts, resolveEffectSnapshot, rulesOf } from "shared/domain/dnd5e/effects/spec.js";
import { answeredEffect, askedNumbers } from "shared/domain/encounters/dnd5e/useAction/amounts.js";
import { variantsOf } from "shared/domain/encounters/dnd5e/useAction/resolve.js";
import { asksForSlot, offeredPreset } from "shared/domain/dnd5e/spellEffect.js";
import { hasUnknownSource } from "shared/domain/encounters/dnd5e/view.js";
import { CONDITION_REMINDERS } from "src/components/CombatEffects/conditionIcons.js";
import { ConfirmDialog } from "src/components/ConfirmDialog/ConfirmDialog.js";
import { KeyHint } from "src/components/KeyboardShortcuts/KeyHint.js";
import type { useEffectWrite } from "src/pages/Compendium/api/query/useEffectQueries.js";
import { ChangesField, UNFINISHED_CHANGE } from "src/pages/Compendium/components/changes/ChangesField.js";
import { EffectEmblem } from "src/pages/Compendium/components/effects/EffectIcon.js";
import { TrackingFields } from "src/pages/Compendium/components/effects/TrackingFields.js";
import { changeDuration, NEW_SAVE } from "src/pages/Compendium/components/effects/trackingRules.js";
import type { CombatTargets } from "../../../../hooks/useCombatTargets.js";
import { once } from "../PlayerActions/PlayerDraftParts.js";
import { typedOf } from "../UseAction/formState.js";
import { CastLevel } from "./CastLevel.js";
import { rememberApplied, useEffectLists } from "./effectLists.js";
import { pickedConditions } from "./EffectRecipients.js";
import { expiryText, titleCase, type TurnOwners } from "./effectText.js";
import { concerns, memberLabel, replacedHold, shownEffectName, type Board, type EffectPick } from "./useEffectPicker.js";
import styles from "./StatusPicker.module.css";

const ABILITIES = ["str", "dex", "con", "int", "wis", "cha"] as const;

type Props = {
  board: Board; targets: CombatTargets; pick: EffectPick; choose: (next: EffectPick) => void; back: () => void;
  recipients: DnD5eEntity[]; disabled: boolean;
};

/** The frame of a review: what and on whom at the top, the send button always in sight. Enter sends from anywhere that takes no Enter itself. */
function ReviewForm({ heading, note, action, disabled, apply, children }: {
  heading: ReactNode; note?: string; action: string; disabled: boolean; apply: () => void; children: ReactNode;
}) {
  const form = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // Only a press that took its own button away hands the keyboard over. Nothing on the board does.
    if (document.activeElement === document.body) (form.current?.querySelector<HTMLElement>("[data-entry]") ?? form.current)?.focus({ preventScroll: true });
  }, []);
  const enter = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing || !(event.target instanceof HTMLElement)) return;
    if (event.target !== form.current && !event.target.matches("[data-enter]")) return;
    event.preventDefault();
    if (!event.repeat && !disabled) apply();
  };
  return <div ref={form} tabIndex={-1} data-review className={styles.details} role="group" aria-label="Review effect" onKeyDown={enter}>
    {heading}
    {children}
    <div className={`${styles.actions} ${styles.send}`}>
      <span className={styles.muted} role="status">{note}</span>
      <button type="button" className={styles.primary} disabled={disabled} onClick={once(apply)}>{action}<KeyHint keys={["Enter"]} variant="button" /></button>
    </div>
  </div>;
}

function Heading({ name, icon, names, back, edit, children }: {
  name: string; icon: ReactNode; names: string; back: () => void; edit: () => void; children?: ReactNode;
}) {
  return <div className={styles.head}>
    <button type="button" className={styles.link} aria-label="Back to library" onClick={once(back)}>Back</button>
    {icon}
    <div><h3>{name}</h3><small>{names}</small></div>
    {children}
    <button type="button" className={styles.link} onClick={once(edit)}>Edit targets</button>
  </div>;
}

export function EffectReview({ board, targets, pick, choose, back, actor, recipients, disabled, write }: Props & {
  actor?: DnD5eEntity; write: ReturnType<typeof useEffectWrite>;
}) {
  const { viewer, members, editor: { source } } = board;
  const { installed, custom, suggestion, castLevel, overrides } = pick;
  const variantKey = pick.variantKey ?? undefined;
  const printed = installed ? offeredPreset(installed, castLevel) : custom!;
  const typed = typedOf(pick.typed), preset = typed ? answeredEffect(printed, typed) : printed;
  // For a spell the same question as in its form: the effect itself or a part of it.
  const choice = installed?.kind === "spell" ? variantsOf({ steps: [], effect: preset }) : undefined;
  const unchosen = !!choice?.asked && pick.variantKey === undefined;
  const saveName = pick.saveName ?? "";
  const { favorites, toggleFavorite } = useEffectLists(viewer.userId);
  const favorite = !!installed && favorites.includes(effectKey(installed));
  const resolved = resolveEffectSnapshot(preset, { variantKey, overrides });
  const snapshot = resolved.ok ? resolved.value : undefined;
  const invalidDefaults = suggestion?.snapshot === null && !pick.usePresetDefaults;
  const base = { ...preset, ...preset.variants?.find(v => v.key === variantKey)?.rules };
  const asksFor = installed ? askedNumbers({ changes: printed.variants?.find(v => v.key === variantKey)?.rules.changes ?? printed.changes }) : [];
  const rules = overrides.saves ?? base.saves;
  // Only the character's own saves have a server-resolved preview. Edited saves require fresh input.
  const preview = suggestion?.snapshot && !pick.usePresetDefaults
    && JSON.stringify(overrides.saves) === JSON.stringify(suggestion.choice?.overrides?.saves) && variantKey === suggestion.choice?.variantKey
    ? suggestion.snapshot.saves : undefined;
  const saves = preview ?? snapshot?.saves.map((save, index) =>
    actor && rules?.[index]?.dc.kind !== "fixed" ? { ...save, dc: null } : save) ?? [];
  const missingDC = saves.some(save => save.dc === null);
  const hold = actor && replacedHold(board, source);
  const holding = !!hold || !!actor?.isConcentrating;
  // Consent to end one concentration does not carry over to whatever took its place.
  const swapped = pick.concentration === "replace" && !!pick.replaces
    && !!hold && !sameConcentration(hold.held, pick.replaces) && !targets.draft?.pending;
  const concentration = swapped ? undefined : pick.concentration;
  const needsChoice = snapshot?.concentration && (!actor || holding || concentration === "without");
  const duration = overrides.duration ?? base.duration ?? { kind: "manual" as const };
  const name = (member: DnD5eEntity) => memberLabel(member, viewer.isGm);
  const named = (instanceId: number) => {
    const member = members.find(m => m.instanceId === instanceId);
    return member && name(member);
  };
  const owners: TurnOwners = { source: actor && name(actor), target: recipients.length === 1 ? name(recipients[0]) : undefined, name: named };

  // A player learns no more of an effect from a creature they cannot know than the name shown for it: matching
  // its preset would confirm the creature.
  const isPicked = (app: EffectApplication) => hasUnknownSource(viewer, app, id => members.find(m => m.instanceId === id))
    ? shownEffectName(viewer, members, app) === preset.name
    : installed ? !!app.preset && effectKey(app.preset) === effectKey(installed) : app.snapshot.name === preset.name;
  const looks = recipients.flatMap(member => {
    const notes = concerns(board, member, pickedConditions(pick, board.impliedConditions));
    const active = member.conditions?.some(c => c.name.toLowerCase() === preset.name.toLowerCase())
      || board.effects?.applications.some(app => isPicked(app) && app.recipients.some(r => r.instanceId === member.instanceId));
    return [...notes, ...active && !notes.some(note => note.startsWith("Already")) ? [`Already has ${preset.name}`] : []]
      .map(note => `${name(member)} · ${note}`);
  });
  // Keeping them is for the lines that were read. Another one asks again.
  const kept = looks.every(line => pick.kept?.includes(line));

  const change = (patch: EffectRules) => choose({ ...pick, concentration: undefined, replaces: undefined, overrides: { ...overrides, ...patch } });
  const fixed = (list: EffectSave<number | null>[]): EffectSave[] =>
    list.map(save => ({ ...save, dc: save.dc ? { kind: "fixed", value: save.dc } : { kind: "manual" } }));
  const reset = (patch: Partial<EffectPick>) => choose({ actorScope: pick.actorScope, installed, suggestion, usePresetDefaults: true, overrides: {}, ...patch });

  const lostAnchor = effectAnchors({ duration, saves: rules }).some(id => !members.some(m => m.instanceId === id));
  const manualDC = !!custom && overrides.saves?.some(s => s.dc.kind !== "manual" && s.dc.kind !== "fixed");
  const missingSource = !actor && (saves.some(save => save.anchor === "source") || (duration.kind !== "manual" && duration.anchor === "source"));
  const problem = custom && !custom.name.trim() ? "Name the effect."
    : invalidDefaults ? "Review the character defaults."
    : unchosen ? "Choose the effect."
    : missingSource ? "Choose a source combatant or change the turn timing."
    : "count" in duration && !duration.count ? "Enter a round count."
    : lostAnchor ? "Choose an available combatant for each turn."
    : manualDC ? "Use a fixed DC for a one-off."
    : custom?.changes && !validStatChanges(custom.changes) ? UNFINISHED_CHANGE
    : !snapshot ? "Review the tracking fields."
    : missingDC ? "Enter a save DC."
    : snapshot.conditions.some(c => c.name === "exhaustion") ? "Use the Exhaustion control separately."
    : looks.length && !kept ? "Review or keep the targets."
    : needsChoice && !concentration ? "Choose concentration." : undefined;

  const [first] = saves;
  const repeat = !first ? "off" : saves.length === 1 && first.anchor === "target" ? first.boundary : "other";
  const status = custom?.conditions?.length === 1 ? custom.conditions[0].name : custom?.conditions?.length ? "several" : "";
  const imposed = pickedConditions(pick, board.impliedConditions).filter(isStandardCondition);
  const icon = <EffectEmblem {...preset} condition={snapshot?.conditions[0]?.name} />;

  const apply = () => void targets.submit(async (ids, version, key) => {
    // Freeze the reviewed actor values even if character data changes before the command arrives.
    const reviewed: EffectOverrides = preview?.length ? { ...overrides, saves: fixed(preview) } : overrides;
    const common = { source, targets: ids.map(instanceId => ({ instanceId })),
      concentration: needsChoice ? concentration : undefined, overrides: reviewed,
      ...(needsChoice && concentration === "replace" && pick.replaces && { replaces: pick.replaces }) };
    const accepted = await targets.actions!.effects.apply(version, installed
      ? { ...common, type: "preset", effect: { kind: installed.kind, id: installed.id, revision: installed.revision }, castLevel, variantKey, ...(typed && { typed }) }
      : { ...common, type: "apply", preset: custom! }, key);
    if (accepted && installed) rememberApplied(viewer.userId, installed);
    return accepted;
  });

  const nameField = custom && <label>Effect name <input data-enter data-entry={!custom.name || undefined} value={custom.name}
    placeholder="e.g. Marked by the hunt" onChange={event => choose({ ...pick, custom: { ...custom, name: event.target.value } })} /></label>;
  return <ReviewForm note={problem} action={`Apply to ${targets.ids.length}`} disabled={disabled || !!problem} apply={apply}
    heading={<Heading name={custom && !pick.condition ? "One-off effect" : preset.name} icon={icon} names={recipients.map(name).join(" · ")}
      back={() => { write.reset(); back(); }} edit={targets.chooseRecipients}>
      {installed && <button type="button" className={styles.star} aria-pressed={favorite} aria-label="Favorite"
        title={favorite ? "Remove from favorites" : "Add to favorites"} onClick={once(() => toggleFavorite(effectKey(installed)))}>
        {favorite ? "★" : "☆"}</button>}
    </Heading>}>
    {invalidDefaults && <p role="alert">Character defaults need review.{" "}
      <button type="button" onClick={() => reset({})}>Use preset defaults</button></p>}
    {(custom && !pick.condition || !!preset.variants?.length || asksForSlot(installed) || asksFor.length > 0) && <div className={styles.controls}>
      {custom && !pick.condition && <>
        {nameField}
        <label>Condition <select value={status} onChange={event => {
          const next = STANDARD_CONDITIONS.find(code => code === event.target.value);
          choose({ ...pick, custom: { ...custom, conditions: next && [{ name: next }] } });
        }}>
          <option value="">None</option>
          {status === "several" && <option value="several" disabled>Several</option>}
          {STANDARD_CONDITIONS.filter(code => code !== "exhaustion").map(code => <option key={code} value={code}>{titleCase(code)}</option>)}
        </select></label>
      </>}
      {!!preset.variants?.length && <label>{choice ? "Effect" : "Variant"} <select value={unchosen ? "" : String(preset.variants.findIndex(({ key }) => key === variantKey))} onChange={event => {
        const key = preset.variants![Number(event.target.value)]?.key;
        reset({ castLevel, typed: pick.typed, variantKey: key ?? (choice ? null : undefined), ...(choice && key === undefined && { usePresetDefaults: undefined }) });
      }}>
        {unchosen && <option value="" disabled>Choose…</option>}
        <option value="-1">{choice ? preset.name : "Base"}</option>
        {preset.variants.map((v, index) => <option key={v.key} value={index}>{v.name}</option>)}
      </select></label>}
      <CastLevel effect={installed} value={castLevel} change={next => choose({ ...pick, castLevel: next, concentration: undefined, replaces: undefined,
        overrides: { ...overrides, duration: undefined, concentration: undefined } })} />
      {asksFor.map(ask => <label key={ask} title="Left empty, the table adds it by hand">{titleCase(ask)}
        <input inputMode="numeric" data-enter placeholder="Optional" value={pick.typed?.[ask] ?? ""}
          onChange={event => choose({ ...pick, typed: { ...pick.typed, [ask]: event.target.value } })} /></label>)}
    </div>}
    {/* Only the GM makes a number up. The server refuses it from anybody else. */}
    {custom && !pick.condition && viewer.isGm && <section aria-label="Changes to numbers">
      <h4>Changes to numbers</h4>
      <ChangesField rows={custom.changes ?? []} host={CHANGE_HOSTS.board}
        change={rows => choose({ ...pick, custom: { ...custom, changes: rows.length ? rows : undefined } })} />
    </section>}
    <Timing duration={duration} owners={owners} several={recipients.length > 1} sourced={!!actor}
      change={next => change({ duration: next })} />
    <div className={styles.controls}>
      <label>Repeat save <select value={repeat} onChange={event => {
        const boundary = event.target.value;
        change({ saves: boundary === "start" || boundary === "end" ? [...fixed(first ? [first] : []), NEW_SAVE].slice(0, 1).map(save => ({ ...save, anchor: "target", boundary })) : [] });
      }}>
        <option value="off">None</option>
        <option value="start">Start of {owners.target ?? "each target"}’s turn</option>
        <option value="end">End of {owners.target ?? "each target"}’s turn</option>
        {repeat === "other" && <option value="other" disabled>As set in tracking</option>}
      </select></label>
      <label className={styles.choice}><input type="checkbox" checked={!!snapshot?.concentration || !!overrides.concentration}
        onChange={event => change({ concentration: event.target.checked })} />Concentration</label>
    </div>
    {saves.map((save, index) => {
      const edit = (patch: Partial<EffectSave<number | null>>) =>
        change({ saves: fixed(saves.map((other, place) => place === index ? { ...other, ...patch } : other)) });
      return <div key={index} className={styles.save}>
        <select aria-label="Save ability" value={save.ability} onChange={event => {
          const ability = ABILITIES.find(found => found === event.target.value);
          if (ability) edit({ ability });
        }}>{ABILITIES.map(ability => <option key={ability} value={ability}>{ability.toUpperCase()}</option>)}</select>
        <span aria-hidden="true" className={styles.muted}>DC</span>
        <input type="number" data-enter aria-label={`${save.ability.toUpperCase()} DC`} min="1" max={Number.MAX_SAFE_INTEGER} value={save.dc ?? ""}
          onChange={event => edit({ dc: Number(event.target.value) || null })} />
        <small>{save.onSuccess === "endRecipient" ? "Success ends for that target" : save.onSuccess === "endApplication" ? "Success ends for everyone" : "Success is resolved by hand"}</small>
      </div>;
    })}
    {imposed.map(code => <p key={code} className={styles.muted}>{titleCase(code)} · {CONDITION_REMINDERS[code]}</p>)}
    {grantTexts(custom && viewer.isGm ? { extraAction: snapshot?.extraAction } : snapshot).map(text => <p key={text} className={styles.muted}>{text}</p>)}
    {snapshot?.reminders?.map((r, i) => <p key={i} className={styles.muted}>{r.context} · {r.text}</p>)}
    {looks.length > 0 && <div role="alert" className={styles.warning}>
      <strong>Check targets</strong>
      {looks.map(line => <div key={line}>{line}</div>)}
      <div className={styles.line}>
        <button type="button" onClick={once(targets.chooseRecipients)}>Review targets</button>
        <button type="button" aria-pressed={kept} onClick={once(() => choose({ ...pick, kept: kept ? undefined : looks }))}>{kept && "✓ "}Keep selected</button>
      </div>
    </div>}
    {needsChoice && <div className={styles.warning}>
      {swapped && <p role="alert">Concentration changed. Choose again.</p>}
      {hold ? <p>{hold.ends}</p> : <p>{actor ? `${name(actor)} is already concentrating.` : "Nobody can concentrate on this without a source."}</p>}
      <div className={styles.line}>
        {holding && <button type="button" aria-pressed={concentration === "replace"} onClick={once(() => choose(concentration === "replace"
          ? { ...pick, concentration: undefined, replaces: undefined } : { ...pick, concentration: "replace", replaces: hold?.held }))}>
          {concentration === "replace" && "✓ "}Replace concentration</button>}
        <button type="button" aria-pressed={concentration === "without"}
          onClick={once(() => choose({ ...pick, replaces: undefined, concentration: concentration === "without" ? undefined : "without" }))}>
          {concentration === "without" && "✓ "}Apply without concentration</button>
      </div>
    </div>}
    <details open={!!board.editor.adjusting} onToggle={event => {
      const { open } = event.currentTarget;
      board.setEditor(latest => !!latest.adjusting === open ? latest : { ...latest, adjusting: open });
    }}><summary>Adjust tracking for this use</summary>
      {pick.condition && nameField}
      <TrackingFields base={base} rules={{ ...overrides, reference: overrides.reference ?? undefined }} change={change} concentration={false}
        combatants={members.map(member => ({ id: member.instanceId, name: name(member) }))} />
      {base.reference && <label><input type="checkbox" checked={overrides.reference === null}
        onChange={e => choose({ ...pick, overrides: { ...overrides, reference: e.target.checked ? null : undefined } })} />
        Clear reference</label>}
      <div className={styles.line}>
        <label>Save as <input value={saveName} placeholder="New preset name" onChange={event => { write.reset(); choose({ ...pick, saveName: event.target.value }); }} /></label>
        <button type="button" disabled={!saveName.trim() || !snapshot || write.isPending || invalidDefaults || !!snapshot.suppress.length}
          onClick={once(() => {
            const { glyph, tint, category } = preset;
            const input: EffectPreset = { name: saveName.trim(), glyph, tint, category, ...rulesOf<unknown>(snapshot!), duration,
              saves: overrides.saves ?? base.saves, reference: overrides.reference ?? undefined };
            write.mutate({ action: "create", input });
          })}>Save copy</button>
        {!!snapshot?.suppress.length && <span>Remove per-use suppressions before saving a copy.</span>}
        {write.isSuccess && <span role="status">Saved to your library.</span>}
        {/* `fetch` rejects with a TypeError when no HTTP answer came. */}
        {write.isError && <span role="alert">{write.error instanceof TypeError
          ? "No answer. The copy may have been saved. Check your presets before saving again." : "Could not save copy."}</span>}
      </div>
    </details>
  </ReviewForm>;
}

/** How long: a next turn by whose it is, until removed, or a count of rounds. The line below says what the choice does. */
function Timing({ duration, owners, several, sourced, change }: {
  duration: EffectDuration; owners: TurnOwners; several: boolean; sourced: boolean; change: (next: EffectDuration) => void;
}) {
  const count = useRef<HTMLInputElement>(null);
  const counting = useRef(false);
  useLayoutEffect(() => {
    if (counting.current) count.current?.select();
    counting.current = false;
  });
  const pair = (title: string, anchor: "target" | "source", off = false) => <div className={styles.timing} role="group" aria-label={title}>
    <b>{title}</b>
    <div>{(["start", "end"] as const).map(boundary => <button key={boundary} type="button" disabled={off}
      aria-pressed={duration.kind === "nextTurn" && duration.anchor === anchor && duration.boundary === boundary}
      onClick={() => change({ kind: "nextTurn", anchor, boundary })}>{titleCase(boundary)}</button>)}</div>
  </div>;
  const counted = duration.kind === "minutes" ? "minutes" : "rounds";
  return <section aria-label="Duration">
    <h4>Duration</h4>
    <div className={styles.times}>
      {pair(several ? "Each target’s next turn" : "Target’s next turn", "target")}
      {pair("Source’s next turn", "source", !sourced)}
      <div className={styles.timing}>
        <button type="button" aria-pressed={duration.kind === "manual"} onClick={() => change({ kind: "manual" })}>Until removed</button>
        <button type="button" aria-pressed={duration.kind === counted} onClick={() => {
          if (duration.kind === counted) return;
          counting.current = true;
          change(changeDuration(duration, counted)!);
        }}>{titleCase(counted)}</button>
        {"count" in duration && <input ref={count} type="number" data-enter aria-label={titleCase(counted)} min="1" max="999" value={duration.count || ""}
          onChange={event => change({ ...duration, count: Number(event.target.value) })} />}
      </div>
      <p className={styles.when}>{expiryText(duration, owners)}</p>
    </div>
  </section>;
}

/** Exhaustion is one level on one combatant, not an effect with a clock. */
export function ExhaustionReview({ board, targets, pick, choose, back, recipients, disabled }: Props) {
  const [lethal, setLethal] = useState<number>();
  const [member] = recipients;
  const now = member?.exhaustion ?? 0;
  const level = pick.level ?? Math.min(6, now + 1);
  // It sets a level, so a board that moved is looked at again first.
  const problem = !board.viewer.isGm ? "Only the GM sets exhaustion."
    : recipients.length !== 1 ? "Choose one target for exhaustion."
    : targets.outdated ? "Review the current level."
    : level === now ? `Already at level ${now}.` : undefined;
  const off = disabled || !!problem;
  const send = (instanceId: number) => void targets.submit((_, version, key) => targets.actions!.effects.apply(version, {
    type: "exhaustion", instanceId, level, ...(level === 6 && { confirmed: true }),
  }, key));
  const apply = () => {
    if (off) return;
    if (level === 6) setLethal(member.instanceId);
    else send(member.instanceId);
  };
  return <ReviewForm note={problem} action={`Set level ${level}`} disabled={off} apply={apply}
    heading={<Heading name="Exhaustion" icon={<EffectEmblem condition="exhaustion" />} names={recipients.map(m => memberLabel(m, board.viewer.isGm)).join(" · ")}
      back={back} edit={targets.chooseRecipients} />}>
    <div className={styles.controls}>
      <label>Exhaustion level <select value={level} onChange={event => choose({ ...pick, level: Number(event.target.value) })}>
        {[0, 1, 2, 3, 4, 5, 6].map(value => <option key={value} value={value}>{value ? `Level ${value}` : "None"}{value === now ? " · now" : ""}{value === 6 ? " · death" : ""}</option>)}
      </select></label>
    </div>
    <p className={styles.muted}>{CONDITION_REMINDERS.exhaustion}</p>
    {targets.outdated && !targets.draft?.failed && <p role="alert" className={styles.warning}>Board changed. {member && `${memberLabel(member, true)} is at level ${now} now.`}{" "}
      <button type="button" onClick={once(targets.review)}>Use current board</button></p>}
    {lethal !== undefined && <ConfirmDialog isOpen title="Lethal exhaustion?"
      message="Level six causes death. Apply this level?" danger confirmLabel="Apply level six"
      onCancel={() => setLethal(undefined)} onConfirm={() => {
        setLethal(undefined);
        if (!off && level === 6 && member?.instanceId === lethal) send(lethal);
      }} />}
  </ReviewForm>;
}

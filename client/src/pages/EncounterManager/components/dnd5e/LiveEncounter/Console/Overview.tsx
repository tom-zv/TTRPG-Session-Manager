import { useContext, useLayoutEffect, useRef, type ReactNode } from "react";
import { linked } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { EffectSnapshot } from "shared/DTO/effects/types.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import {
  causeGroups, clockOf, clockText, damageTurns, describe, effectKey, managedMember, savesText, type Cause, type CauseGroup,
} from "../../Shared/Effects/causes.js";
import { ConditionIcon } from "src/components/CombatEffects/ConditionIcon.js";
import { EffectIcon } from "src/pages/Compendium/components/effects/EffectIcon.js";
import { titleCase } from "../../Shared/Effects/effectText.js";
import { EffectBoard, shownEffectName, type Board } from "../../Shared/Effects/useEffectPicker.js";
import type { LiveEncounterController } from "../useLiveEncounterController.js";
import { EffectsLinkContext } from "./effectsLink.js";
import type { SaveRow } from "./saveRows.js";
import styles from "./Overview.module.css";

const CONCENTRATION = effectKey("Concentrating", "Concentrating");
type EffectCause = Extract<Cause, { kind: "effect" }>;
/** One combatant's part in one application, under the first condition or effect it shows as. */
type Part = { member: DnD5eEntity; key: string; group: CauseGroup; cause: EffectCause };

/** Every effect of the fight, by whom it is on or whom it comes from. Its links only move the GM's eyes: they never
 * select, inspect or touch a draft. */
export function Overview({ controller }: { controller: LiveEncounterController }) {
  const board = useContext(EffectBoard);
  const link = useContext(EffectsLinkContext);
  if (!controller.isGm || !board?.effects || !link) return null;
  return <ActiveEffects controller={controller} board={board} link={link} />;
}

function ActiveEffects({ controller, board, link }: {
  controller: LiveEncounterController; board: Board; link: NonNullable<React.ContextType<typeof EffectsLinkContext>>;
}) {
  const { place, move } = link;
  const rows = useRef<HTMLDivElement>(null);
  const goal = useRef<string>(undefined);
  useLayoutEffect(() => {
    if (rows.current) rows.current.scrollTop = place.scroll;
    // Only where the GM left off. From here on the list keeps its own place.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useLayoutEffect(() => {
    if (goal.current === undefined) return;
    const row = rows.current?.querySelector<HTMLElement>(`[data-row="${goal.current}"]`);
    goal.current = undefined;
    row?.focus({ preventScroll: true });
    row?.scrollIntoView?.({ block: "nearest" });
  });
  const show = (by: "target" | "source", row?: string) => {
    goal.current = row;
    if (rows.current) rows.current.scrollTop = 0;
    move({ by, scroll: 0 });
  };

  const { effects, basis } = board;
  const { orderedEntities, saves, nextTurnDisabled, isBootstrapping } = controller;
  const placed = new Set(orderedEntities.map(member => member.instanceId));
  const everyone = [...orderedEntities, ...(basis?.entities ?? []).filter(member => !placed.has(member.instanceId))]
    .flatMap(({ instanceId }) => managedMember(board, instanceId) ?? []);
  const byMember = everyone.map(member => ({ member, groups: causeGroups(board, member.instanceId) }));
  const manual = new Set(effects?.manualConcentration);
  const parts = new Map<number, Part[]>();
  for (const { member, groups } of byMember) for (const group of groups) for (const cause of group.causes) {
    if (cause.kind !== "effect") continue;
    const list = parts.get(cause.app.id) ?? [];
    if (!list.some(part => part.cause.recipient.id === cause.recipient.id)) list.push({ member, key: group.key, group, cause });
    parts.set(cause.app.id, list);
  }

  const name = (id: number) => describe(board, id);
  const manage = (id: number, key: string, text: string, label: string) => <button type="button" className={styles.manage}
    aria-label={`Manage ${label}`} onClick={event => board.manage(id, event.currentTarget, key)}>{text}</button>;
  const openSave = (row: SaveRow, from: string) => {
    move({ by: place.by, scroll: rows.current?.scrollTop ?? 0 });
    link.openSave(row, from);
  };
  /** The way to the saves this row waits for, or when it asks for one that is not up yet. */
  const saveLinks = (from: string, about: string, found: SaveRow[], effect?: EffectSnapshot, timing?: string[], due?: ReactNode): ReactNode => {
    const many = place.by === "source";
    const stored = found.filter(row => !row.projected), projected = found.filter(row => row.projected);
    const when = effect?.saves.length ? [...new Set(effect.saves.map(save => save.boundary === "end" ? "Turn end" : "Turn start"))].join(" · ") : "";
    return <span className={styles.end}>
      {due}
      {stored.length > 0 && <button type="button" className={styles.jump} data-return={`${from}/check`} onClick={() => openSave(stored[0], `${from}/check`)}
        aria-label={`Open pending ${stored.length === 1 ? "check" : "checks"} for ${about}`}>
        {many ? `${stored.length} ${stored.length === 1 ? "check" : "checks"}` : stored[0].prompt.status === "deferred" ? "Deferred" : "Resolve"}</button>}
      {projected.length > 0 && <button type="button" className={`${styles.jump} ${styles.soon}`} data-return={`${from}/turn`} disabled={nextTurnDisabled || isBootstrapping}
        onClick={() => openSave(projected[0], `${from}/turn`)} aria-label={`Review turn end ${projected.length === 1 ? "save" : "saves"} for ${about}`}>
        {many ? `${projected.length} at turn end` : "Turn end"}</button>}
      {!found.length && when && <small title={timing?.join(" · ")}>{when}</small>}
    </span>;
  };
  const time = (text: string, last?: boolean) => <small className={styles.time}>
    {last && <span className={styles.dot} role="img" aria-label="Last round" title="Last round" />}{text}</small>;
  const lastRound = ({ app, recipient }: EffectCause) => !recipient.dormant && clockOf(app, recipient)?.remaining === 1;
  const grave = (id: number) => managedMember(board, id)?.inGrave;
  const where = (member: DnD5eEntity | undefined) => member?.inGrave ? "In Grave" : member?.inReserve ? "In Reserves" : undefined;
  const effectName = ({ app, effect }: EffectCause) => shownEffectName(board.viewer, board.members, app, effect.name);
  const fromName = ({ app }: EffectCause) => typeof app.source === "number" ? name(app.source) : app.source === "environment" ? "Environment" : "Manual";
  const icon = (group: Pick<CauseGroup, "condition" | "glyph" | "tint">) => <span className={styles.icon}>{group.condition
    ? <ConditionIcon code={group.condition} size={16} tone="ivory" decorative /> : <EffectIcon glyph={group.glyph} tint={group.tint} />}</span>;
  const hold = <span className={styles.hold} role="img" aria-label="Concentrating" title="Concentrating">C</span>;

  /** What is on a combatant without an effect behind it. */
  const loose = (cause: Exclude<Cause, EffectCause>, group: CauseGroup) => cause.kind === "fall" ? { id: "fall", text: "Fell prone", when: "Until they stand up" }
    : cause.kind === "sheet" ? { id: `sheet/${group.key}`, text: "No source on record", when: "" }
      : { id: `legacy-${cause.fact.id}`, text: cause.fact.condition.carry ? "Lasting sheet condition" : "Older entry",
        when: cause.fact.clock ? `${cause.fact.clock.remaining} ${cause.fact.clock.remaining === 1 ? "round" : "rounds"} left` : cause.fact.condition.carry ? "" : "Until removed" };

  const targetRow = (member: DnD5eEntity, group: CauseGroup, cause: Cause) => {
    const who = name(member.instanceId);
    if (cause.kind !== "effect") {
      const { id, text, when } = loose(cause, group);
      return <div key={id} className={`${styles.row} ${styles.cause}`} data-row={`${member.instanceId}/${id}`} tabIndex={-1}>
        <div className={styles.label}>{manage(member.instanceId, group.key, text, `${group.name} on ${who}`)}</div>{time(when)}<span className={styles.end} />
      </div>;
    }
    const { app, recipient, effect, stopped } = cause;
    const shown = effectName(cause);
    const own = group.key === effectKey(effect.name, shown);
    const source = app.source;
    const twin = group.causes.some(other => other.kind === "effect" && other.app !== app && effectName(other) === shown && fromName(other) === fromName(cause));
    return <div key={recipient.id} className={`${styles.row} ${styles.cause}`} data-row={`recipient-${recipient.id}`} tabIndex={-1}>
      <div className={styles.label}>
        {!own && manage(member.instanceId, group.key, shown + (twin ? ` · #${app.id}` : ""), `${shown} on ${who}`)}
        <button type="button" className={styles.entity} onClick={() => show("source", `app-${app.id}`)}
          aria-label={`Show ${shown} under ${fromName(cause)}${linked(app, recipient) ? ", concentrating" : ""}${typeof source === "number" && grave(source) ? ", in Grave" : ""}`}>
          {linked(app, recipient) && hold}{fromName(cause)}{own && twin && ` · #${app.id}`}{typeof source === "number" && grave(source) && <small> · Grave</small>}</button>
      </div>
      {time(stopped ? `No longer gives ${group.name.toLowerCase()}` : clockText(board, app, recipient, effect), lastRound(cause))}
      {saveLinks(`recipient-${recipient.id}/${group.key}`, `${shown} on ${who}`, saves.rows.filter(({ prompt }) => prompt.recipientId === recipient.id && prompt.applicationId === app.id),
        recipient.dormant ? undefined : effect, savesText(board, app, recipient, effect),
        dueTag(member.instanceId, group.key, app, `${shown} on ${who}`, recipient.id))}
    </div>;
  };
  /** The effect asks for damage, of this recipient when one is given. It leads to the effect's own menu. */
  const dueTag = (id: number, key: string, app: EffectCause["app"], about: string, recipient?: number) =>
    damageTurns(board, app).some(({ open }) => open.some(r => recipient === undefined || r.id === recipient))
    && <button type="button" className={styles.jump} aria-label={`Damage due for ${about}`} onClick={event => board.manage(id, event.currentTarget, key, app.id)}>Damage due</button>;
  const checksOfHolder = (id: number) => saves.rows.filter(({ prompt }) => prompt.applicationId === 0 && prompt.instanceId === id);
  const byTarget = () => byMember.flatMap(({ member, groups }) => {
    const { instanceId } = member;
    if (!groups.length && !manual.has(instanceId)) return [];
    const who = name(instanceId);
    return <section key={instanceId} aria-label={who}>
      <div className={styles.group}><b>{who}</b>{where(member) && <small>{where(member)}</small>}</div>
      {groups.map(group => {
        const [first] = group.causes;
        const own = first.kind === "effect" && group.key === effectKey(first.effect.name, effectName(first));
        const count = group.causes.length;
        return <div key={group.key} className={styles.cluster}>
          <div className={styles.subject}>{icon(group)}{own ? manage(instanceId, group.key, group.name, `${group.name} on ${who}`) : <span>{group.name}</span>}
            {count > 1 && <span className={styles.count} role="img" aria-label={`${count} independent causes`} title={`${count} independent causes`}>{count}</span>}</div>
          <div className={styles.causes}>{group.causes.map(cause => targetRow(member, group, cause))}</div>
        </div>;
      })}
      {manual.has(instanceId) && <div className={styles.cluster}>
        <div className={styles.subject}>{hold}<span>Concentration</span></div>
        <div className={styles.causes}><div className={`${styles.row} ${styles.cause}`} data-row={`${instanceId}/concentration`} tabIndex={-1}>
          <div className={styles.label}>{manage(instanceId, CONCENTRATION, "Manual concentration", `concentration of ${who}`)}</div>
          {time("No linked effect")}{saveLinks(`${instanceId}/concentration`, `concentration of ${who}`, checksOfHolder(instanceId))}
        </div></div>
      </div>}
    </section>;
  });

  const target = (text: string, row: string, label: string) => <button key={row} type="button" className={styles.entity}
    aria-label={label} onClick={() => show("target", row)}>{text}</button>;
  const sourceRow = (list: Part[]) => {
    const [{ member, key, cause }] = list;
    const { app } = cause;
    const shown = shownEffectName(board.viewer, board.members, app);
    const conditions = [...new Set(byMember.flatMap(({ groups }) => groups.filter(({ condition, causes }) => condition
      && causes.some(c => c.kind === "effect" && c.app.id === app.id)).map(group => group.name)))];
    const clocks = new Set(list.map(({ cause: { recipient, effect } }) => clockText(board, app, recipient, effect)));
    const icons = list.find(({ group }) => group.condition)?.group ?? { glyph: app.snapshot.glyph, tint: app.snapshot.tint };
    const twin = effects?.applications.some(other => other !== app && other.source === app.source && shownEffectName(board.viewer, board.members, other) === shown);
    return <div key={app.id} className={`${styles.row} ${styles.source}`} data-row={`app-${app.id}`} tabIndex={-1}>
      <div className={styles.subject}>{icon(icons)}<div>
        {manage(member.instanceId, key, shown + (twin ? ` · #${app.id}` : ""), `${shown} from ${fromName(cause)}`)}
        {conditions.some(condition => condition !== shown) && <small className={styles.also}>{conditions.join(", ")}</small>}
        {app.recipients.some(r => linked(app, r)) && <small className={`${styles.also} ${styles.lav}`}>Concentration</small>}
      </div></div>
      <div className={styles.targets}>{list.map(({ member: { instanceId }, cause: { recipient } }) =>
        target(name(instanceId), `recipient-${recipient.id}`, `Show ${shown} on ${name(instanceId)}`))}</div>
      {clocks.size > 1 ? time("Varies by target", list.some(part => lastRound(part.cause))) : time([...clocks][0], lastRound(cause))}
      {saveLinks(`app-${app.id}`, `${shown} from ${fromName(cause)}`, saves.rows.filter(({ prompt }) => prompt.applicationId === app.id),
        list.some(part => !part.cause.recipient.dormant) ? app.snapshot : undefined, savesText(board, app, undefined, app.snapshot),
        dueTag(member.instanceId, key, app, `${shown} from ${fromName(cause)}`))}
    </div>;
  };
  const bySource = () => {
    const groups = new Map<number | string, Part[][]>();
    for (const app of effects?.applications ?? []) {
      const list = parts.get(app.id);
      if (list) groups.set(app.source, [...groups.get(app.source) ?? [], list]);
    }
    const order = [...everyone.map(member => member.instanceId as number | string), ...groups.keys()];
    const none = byMember.flatMap(({ member, groups: own }) => own.flatMap(group => group.causes.flatMap(cause => cause.kind === "effect" ? [] : [{ member, group, cause }])));
    return [...new Set(order)].flatMap(source => {
      const list = groups.get(source) ?? [];
      const holds = typeof source === "number" && manual.has(source);
      if (!list.length && !holds) return [];
      const title = typeof source === "number" ? name(source) : titleCase(source);
      const place = typeof source === "number" ? where(managedMember(board, source)) : undefined;
      return <section key={source} aria-label={title}>
        <div className={styles.group}><b>{title}</b>{place && <small>{place}</small>}</div>
        {list.map(sourceRow)}
        {holds && <div className={`${styles.row} ${styles.source}`} data-row={`${source}/concentration`} tabIndex={-1}>
          <div className={styles.subject}>{hold}{manage(source, CONCENTRATION, "Manual concentration", `concentration of ${title}`)}</div>
          <div className={styles.targets} />{time("No linked effect")}
          {saveLinks(`${source}/concentration`, `concentration of ${title}`, checksOfHolder(source))}
        </div>}
      </section>;
    }).concat(none.length ? <section key="none" aria-label="No source on record">
      <div className={styles.group}><b>No source on record</b></div>
      {none.map(({ member, group, cause }) => {
        const { id, text, when } = loose(cause, group);
        const row = `${member.instanceId}/${id}`;
        return <div key={row} className={`${styles.row} ${styles.source}`} data-row={`none-${row}`} tabIndex={-1}>
          <div className={styles.subject}>{icon(group)}<div>{manage(member.instanceId, group.key, group.name, `${group.name} on ${name(member.instanceId)}`)}
            {cause.kind !== "sheet" && <small className={styles.also}>{text}</small>}</div></div>
          <div className={styles.targets}>{target(name(member.instanceId), row, `Show ${group.name} on ${name(member.instanceId)}`)}</div>{time(when)}<span className={styles.end} />
        </div>;
      })}
    </section> : []);
  };

  const list = place.by === "target" ? byTarget() : bySource();
  // Going back gives the link the keyboard again. A key still held from the press that did so must not follow it.
  return <div className={styles.panel} onKeyDown={event => { if (event.key === "Enter" && event.repeat) event.preventDefault(); }}>
    <div className={styles.title}><h2>Active effects</h2><span id="effects-by">Group by</span>
      <div className={styles.tabs} role="group" aria-labelledby="effects-by">
        {(["target", "source"] as const).map(by => <button key={by} type="button" aria-pressed={place.by === by} onClick={() => { if (place.by !== by) show(by); }}>
          {by === "target" ? "Target" : "Source"}</button>)}
      </div></div>
    <div ref={rows} className={styles.rows}>{list.length ? list : <p className={styles.empty}>No active effects</p>}</div>
  </div>;
}

import { IconPicker } from "src/pages/Compendium/components/entities/art/IconPicker.js";
import { RoleFilter, matchesRole } from "./BuilderRoles.js";
import type { PrepActions } from "src/pages/EncounterManager/services/dnd5e/Actions/PrepActions.js";
import { BoardLibrary } from "./CompositionLibrary.js";
import { useRef, useState } from "react";
import type { EncounterPrepTemplate } from "shared/DTO/encounterPrep.js";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import type { PrepPick } from "shared/domain/encounters/dnd5e/combat/rosterRequest.js";
import { defaultGroupName, modifierOptions, modifiersDiffer } from "shared/domain/encounters/dnd5e/combat/rosterSharing.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { modifierName, readBoard, reviewAddition } from "../Menus/sharedTurns.js";
import { rollPrepHp } from "shared/domain/encounters/dnd5e/combat/prep.js";
import { usePrepTemplates } from "src/pages/EncounterManager/api/dnd5e/encounters/prepApi.js";
import { EntityPicker } from "../EntityPicker/EntityPicker.js";
import { NO_ANSWER_NOTICE } from "../../../../hooks/useGenericLiveEncounter.js";
import styles from "./Prep.module.css";

interface Line {
  id: number;
  template: EncounterPrepTemplate;
  quantity: string;
  affiliation: PrepPick["affiliation"];
  hidden: boolean;
  hp: "average" | "roll" | "fixed";
  fixed: string;
  labels: { publicName?: string; privateLabel?: string; icon?: string }[];
}

interface Props {
  prep?: PrepActions;
  campaignId: number;
  userId: number;
  encounter: DnD5eEncounter;
  add: (version: number, picks: PrepPick[]) => Promise<boolean>;
  /** Whether the last request got no answer, which a refusal does not mean. */
  unanswered?: () => boolean;
  close: () => void;
  settlingParty?: boolean;
  disabled: boolean;
}

function recentIds(key: string): number[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(saved) ? saved.filter(Number.isSafeInteger).slice(0, 5) : [];
  } catch { return []; }
}

export function Builder({ prep, campaignId, userId, encounter, add, unanswered, close, disabled, settlingParty = false }: Props) {
  const { data, error, refetch } = usePrepTemplates(campaignId, userId);
  const historyKey = `encounter.recent.${userId}.${campaignId}`;
  const [recent] = useState(() => recentIds(historyKey));
  const [role, setRole] = useState("");
  // Keep the search and picks, but bind them only once the opening roster is settled.
  const [version, setVersion] = useState(settlingParty ? null : encounter.version);
  if (version === null && !settlingParty && !disabled) setVersion(encounter.version);
  const [picked, setLines] = useState<Line[]>([]);
  // A refreshed template replaces the one a line was picked with; what the user entered stays.
  const lines = picked.map(line => {
    const template = data?.find(item => item.templateId === line.template.templateId);
    return template ? { ...line, template } : line;
  });
  const next = useRef(0);
  const [destination, setDestination] = useState("");
  const [name, setName] = useState("");
  const [modifier, setModifier] = useState<number>();
  const [reserve, setReserve] = useState(false);
  const [initiative, setInitiative] = useState("");
  const [total, setTotal] = useState("");
  const [failed, setFailed] = useState<"refused" | "unanswered">();
  const [busy, setBusy] = useState(false);
  const groups = encounter.roster?.groups.filter(group => encounter.entities.some(member =>
    group.memberIds.includes(member.instanceId) && !member.inGrave && !!member.inReserve === reserve)) ?? [];
  const joining = destination !== "" && destination !== "new";
  const target = groups.find(group => String(group.id) === destination);
  const copies = lines.flatMap(line => Array.from({ length: Math.min(100, Number(line.quantity)) },
    (_, index) => ({ line, index, key: `${line.id}-${index}` })));
  // A new shared turn follows the roster's rules: one bonus per creature, and no roll beside a player character.
  const facts = new Map(lines.map(({ template }) => [template.templateId, template]));
  const planned = copies.map((copy, instanceId) => ({ instanceId, templateId: copy.line.template.templateId }));
  const options = modifierOptions({ entityStates: planned }, planned.map(copy => copy.instanceId), facts);
  const rollerIndex = (options.find(option => option.templateId === modifier) ?? options[0])?.rollerId ?? 0;
  const fallback = defaultGroupName(encounter.roster?.groups ?? [], planned.map(copy => copy.templateId), facts);
  const canRoll = destination === "new" ? options.length > 0
    : copies.every(({ line }) => line.template.role !== "pc" && line.template.dexterity !== null);
  const joined = target && encounter.phase === "setup" && data ? readBoard(encounter, new Map(data.map(template => [template.templateId, template]))) : undefined;
  const arrival = joined && target && reviewAddition({ ...joined, facts: new Map([...facts, ...joined.facts]) }, target, [...facts.values()]);
  const stale = version !== null && version !== encounter.version;
  // A roll chosen earlier stays chosen after its template lost the formula.
  const unrollable = lines.some(line => line.hp === "roll" && rollPrepHp(line.template, () => 1) === null);
  const invalid = unrollable || !copies.length || copies.length > 100 || (joining && !target) || (!joining && initiative === "roll" && !canRoll);
  const update = (line: Line, patch: Partial<Line>) =>
    setLines(picked.map(entry => entry.id === line.id ? { ...entry, ...patch } : entry));

  async function submit() {
    if (busy || disabled || settlingParty || version === null || stale || invalid) return;
    const picks = copies.map(({ line, index }, i): PrepPick => {
      const labels = line.labels[index];
      const pick: PrepPick = {
        templateId: line.template.templateId, hidden: line.hidden, inReserve: reserve,
        affiliation: line.affiliation, hp: line.hp === "fixed" ? Number(line.fixed) : line.hp,
        ...(line.template.role !== "pc" && labels?.publicName?.trim() && labels.icon && { icon: labels.icon }),
        displayName: labels?.publicName?.trim() || undefined, privateLabel: labels?.privateLabel?.trim() || undefined,
      };
      if (target) pick.group = { kind: "existing", groupId: target.id };
      else if (destination === "new" && i) pick.group = { kind: "same", pickIndex: 0 };
      else {
        if (destination === "new") pick.group = { kind: "new", name: name.trim() || fallback, rollerIndex };
        if (initiative) pick.initiative = initiative === "roll" ? "roll" : Number(total);
      }
      return pick;
    });
    setBusy(true);
    const ok = await add(version, picks);
    setBusy(false);
    if (!ok) return setFailed(unanswered?.() ? "unanswered" : "refused");
    const ids = [...new Set([...lines.map(line => line.template.templateId).reverse(), ...recent])];
    try { localStorage.setItem(historyKey, JSON.stringify(ids.slice(0, 5))); } catch { /* Optional shortcut. */ }
    close();
  }

  return <>
    {prep && <BoardLibrary campaignId={campaignId} userId={userId} encounter={encounter} prep={prep}
      disabled={disabled || busy || settlingParty} afterApply={close} />}
    {settlingParty && <p role="status">Adding campaign party… Search now and add when the roster is ready.</p>}
    {error && <p role="alert">{error.message}{data && <> <button type="button" className="btn btn-secondary" onClick={() => void refetch()}>Retry</button></>}</p>}
    {!data ? (error ? null : <p>Loading templates…</p>) :
    <form onSubmit={event => { event.preventDefault(); void submit(); }}>
    <fieldset className={styles.builder} disabled={busy || disabled}>
      <div>
        <RoleFilter value={role} onChange={setRole} />
        <EntityPicker templates={data.filter(template => matchesRole(template, role))} roleFilter={role} recent={recent} onSelect={template => setLines([...picked, {
          id: next.current++, template, quantity: "1", hidden: false, hp: "average", fixed: "", labels: [],
          affiliation: template.partyMember ? "party" : "enemy",
        }])} />
      </div>
      <div className={styles.stack}>
        {!lines.length && <p>Choose one or more entries. Each copy gets its own turn unless you choose a group.</p>}
        {lines.map(line => {
          const { template } = line;
          const rollable = rollPrepHp(template, () => 1) !== null;
          return <fieldset key={line.id} className={styles.card}>
            <legend>{template.name}</legend>
            <div className={styles.row}>
              <label>Quantity<input type="number" required min={1} max={100} value={line.quantity}
                onChange={e => update(line, { quantity: e.target.value })} /></label>
              <label>Affiliation<select value={line.affiliation}
                onChange={e => update(line, { affiliation: e.target.value as Line["affiliation"] })}>
                {["party", "ally", "neutral", "enemy"].map(role => <option key={role}>{role}</option>)}
              </select></label>
              <label><input type="checkbox" checked={line.hidden}
                onChange={e => update(line, { hidden: e.target.checked })} /> Hidden</label>
              <button type="button" className="btn btn-secondary"
                onClick={() => setLines(picked.filter(item => item.id !== line.id))}>Remove</button>
            </div>
            {template.role === "pc" ? <small>Carried HP</small> : <div className={styles.row}>
              <label>HP<select value={line.hp} onChange={e => update(line, { hp: e.target.value as Line["hp"] })}>
                <option value="average">Average ({template.hp})</option>
                <option value="roll" disabled={!rollable}>Roll per copy ({template.hpFormula || "unavailable"})</option>
                <option value="fixed">Fixed</option>
              </select></label>
              {line.hp === "fixed" && <label>Fixed HP<input type="number" required min={1} max={2147483647}
                value={line.fixed} onChange={e => update(line, { fixed: e.target.value })} /></label>}
              {!rollable && <small>No supported roll. Use average or fixed HP.</small>}
            </div>}
            <details><summary>Member labels</summary>
              {copies.filter(copy => copy.line === line).map(({ index }) => <div className={styles.row} key={index}>
                #{index + 1}
                {(["publicName", "privateLabel"] as const).map(field => <label key={field}>
                  {field === "publicName" ? "Public name" : "Private label"}
                  <input placeholder={field === "publicName" ? "Automatic" : ""} value={line.labels[index]?.[field] ?? ""}
                    onChange={e => {
                      const labels = [...line.labels];
                      labels[index] = { ...labels[index], [field]: e.target.value };
                      if (!labels[index].publicName?.trim()) delete labels[index].icon;
                      update(line, { labels });
                    }} />
                </label>)}
                {template.role !== "pc" && line.labels[index]?.publicName?.trim() && <div>
                  <small>Disguised for players · choose a public icon for this copy</small>
                  <IconPicker compact value={line.labels[index].icon} onChange={icon => {
                    const labels = [...line.labels];
                    labels[index] = { ...labels[index], icon: icon ?? undefined };
                    update(line, { labels });
                  }} />
                </div>}
              </div>)}
            </details>
          </fieldset>;
        })}
        {!!lines.length && <>
          <div className={styles.row}>
            <label>Turns<select value={destination} onChange={e => setDestination(e.target.value)}>
              <option value="">Independent</option><option value="new">New group</option>
              {groups.map(group => <option key={group.id} value={group.id}>Join {group.name} (#{group.id})</option>)}
              {joining && !target && <option value={destination}>Group unavailable</option>}
            </select></label>
            <label><input type="checkbox" checked={reserve} onChange={e => setReserve(e.target.checked)} /> Reserve</label>
          </div>
          {destination === "new" && <div className={styles.row}>
            <label>Group name · GM only<input maxLength={PC_LIMITS.label} placeholder={fallback} value={name} onChange={e => setName(e.target.value)} /></label>
            {modifiersDiffer(options) && <label>Initiative modifier<select value={copies[rollerIndex]?.line.template.templateId}
              onChange={e => setModifier(Number(e.target.value))}>
              {options.map(option => <option key={option.templateId} value={option.templateId}>{modifierName(option)}</option>)}
            </select></label>}
          </div>}
          {joining && target && arrival ? <div role="status" aria-label={`Result of joining ${target.name}`}>
            {arrival.notices.map(text => <p key={text}>{text}</p>)}
          </div> : joining ? <p>Inherit the group’s initiative and turn.</p> : <div className={styles.row}>
            <label>Initiative<select value={initiative} onChange={e => setInitiative(e.target.value)}>
              <option value="">Unentered</option><option value="manual">Manual</option>
              <option value="roll" disabled={!canRoll}>Roll</option>
            </select></label>
            {initiative === "manual" && <label>Total<input type="number" step="any" required value={total}
              onChange={e => setTotal(e.target.value)} /></label>}
            {!canRoll && <small>{destination === "new" && lines.some(line => line.template.role === "pc")
              ? "No creature rolls for a turn with a player character. Enter its total at the table." : "Enter manually or choose an NPC with Dexterity."}</small>}
          </div>}
        </>}
        {copies.length > 100 && <p role="alert">Choose up to 100 copies.</p>}
        {failed && <p role="alert">{failed === "unanswered" ? NO_ANSWER_NOTICE
          : "Could not add members. Check the roster and your choices before retrying."}</p>}
        {stale && <button type="button" className="btn btn-secondary" onClick={() => setVersion(encounter.version)}>
          Board changed · review current version
        </button>}
        <div className={styles.row}>
          <button className="btn btn-primary" disabled={invalid || stale || settlingParty || version === null}>Add {copies.length} to encounter</button>
          <button className="btn btn-secondary" type="button" onClick={close}>Cancel</button>
        </div>
      </div>
    </fieldset>
    </form>}
  </>;
}

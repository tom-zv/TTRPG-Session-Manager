import type { ReactNode } from "react";
import { FiArrowLeft, FiCheck, FiChevronRight, FiClock, FiEdit2, FiSend, FiX } from "react-icons/fi";
import { GiDiceSixFacesFive } from "react-icons/gi";
import { Button } from "src/components/Button/Button.js";
import { AmountField } from "src/pages/EncounterManager/components/dnd5e/Shared/AmountField.js";
import { parseAmount } from "src/pages/EncounterManager/components/dnd5e/Shared/amount.js";
import type { DnD5eEntityState, DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { Affiliation } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { signedTotal, type attackDice, type AttackModifier } from "./strikes.js";
import s from "./ActionReview.module.css";

type Id = DnD5eEntityState["instanceId"];
export type Mark = "Pass" | "Fail" | "Hit" | "Miss" | "Critical" | "Keep" | "Replace";
export type Recipient = Pick<DnD5eEntityDetails, "name"> & {
  instanceId: Id;
  affiliation?: Affiliation;
  detail?: string;
  outcome?: string;
  mark?: Mark;
  rolled?: string;
  noRoll?: boolean;
  cancelWith?: "Advantage" | "Disadvantage";
  issue?: string;
  /** This target's share of a divided amount. */
  amount?: { label: string; value: string; change: (value: string) => void };
};
export interface ReviewProps {
  actor: string;
  action: string;
  icon: ReactNode;
  source: string;
  subtitle: string;
  targets: Recipient[];
  mode: "prepare" | "review" | "waiting" | "return" | "pick";
  roster?: Recipient[];
  onClear?: () => void;
  onPick?: (id: Id) => void;
  onEditTargets?: () => void;
  onClose?: () => void;
  onBack?: () => void;
  resource?: string;
  levels?: { value: number; label: string }[];
  level?: number;
  onLevel?: (value: number) => void;
  priorUse?: { label: string; checked: boolean; change: (checked: boolean) => void };
  /** What ends with this cast, confirmed by the player. */
  consent?: { label: string; checked: boolean; disabled?: boolean; change: (checked: boolean) => void };
  modifiers?: ReactNode;
  agonizing?: { modifier: number; selected?: boolean; change: (selected: boolean) => void };
  extraAmounts?: ReviewProps["amount"][];
  amount?: { dice: string; label: string; value: string; hint?: string; change: (value: string) => void; roll: () => void };
  strikes?: ReactNode;
  check?: string;
  marks?: Mark[];
  onMark?: (id: Id, mark: Mark) => void;
  onRoll?: (id: Id, cancel?: boolean) => void;
  timing?: string;
  attack?: { dice: string; value: string; change: (total: string) => void; roll?: () => void };
  onPark?: () => void;
  receipt?: string;
  alert?: string;
  reason?: string;
  blocked?: string;
  submit: string;
  handoff?: boolean;
  onSubmit: () => void;
  secondary?: string;
  onSecondary?: () => void;
  /** Something to confirm before submit, under the alert. */
  confirm?: { label: string; press: () => void };
  returnNote?: string;
  onNote?: (note: string) => void;
}

function Target({ target: t, review: p }: { target: Recipient; review: ReviewProps }) {
  const buttons = p.onMark && p.marks;
  const selected = p.targets.some(row => t.instanceId === row.instanceId);
  const name = <span className={s.name}><strong>{t.name}</strong>
    {t.affiliation && t.affiliation !== "enemy" && <small>{t.affiliation === "party" ? "PC" : t.affiliation === "ally" ? "Ally" : "Neutral"}</small>}</span>;
  if (p.mode === "pick") return <button type="button" aria-pressed={selected} className={s.choice}
    onClick={() => p.onPick?.(t.instanceId)}>
    <span className={s.box}>{selected && <FiCheck />}</span>
    <span className={s.identity}>{name}<span>{t.issue ?? t.detail}</span></span>
  </button>;
  return <div className={s.recipient}>
    <div className={s.targetLine}>
      <div className={s.identity}>{name}
        {t.detail && <span>{t.detail}</span>}
      </div>
      {buttons && <div className={s.marks} role="group" aria-label={t.name}>
        {buttons.map(mark => <button key={mark} type="button" data-mark={mark} aria-pressed={t.mark === mark}
          onClick={() => p.onMark?.(t.instanceId, mark)}>{mark}</button>)}
        {p.onRoll && !t.noRoll && <Button iconOnly variant="ghost" aria-label={"Roll for " + t.name} title={"Roll for " + t.name}
          icon={<GiDiceSixFacesFive />} onClick={() => p.onRoll?.(t.instanceId)} />}
      </div>}
      {p.onEditTargets && <Button iconOnly variant="ghost" aria-label={"Remove " + t.name} icon={<FiX />}
        onClick={() => p.onPick?.(t.instanceId)} />}
    </div>
    {t.amount && <label className={s.share}>{t.amount.label}
      <AmountField inline brief inputMode="numeric" placeholder="HP" aria-label={`${t.amount.label} for ${t.name}`}
        value={t.amount.value} amount={parseAmount(t.amount.value, true)} onChange={e => t.amount?.change(e.target.value)} />
    </label>}
    {p.onRoll && t.cancelWith && <Button variant="ghost" size="sm" onClick={() => p.onRoll?.(t.instanceId, true)}
      aria-label={`Roll 1d20 for ${t.name} if ${t.cancelWith} cancels`}>Roll 1d20 if {t.cancelWith} cancels</Button>}
    {(t.issue || t.outcome || t.rolled) && <div className={t.issue ? s.warn : s.result}>
      {t.rolled && <span>{t.rolled} · </span>}{t.issue ?? t.outcome}
    </div>}
  </div>;
}

export function AttackModifiers({ dice, change }: {
  dice: ReturnType<typeof attackDice>;
  change: (canceled?: AttackModifier) => void;
}) {
  const { guided, mocked, modifier, rolling } = dice;
  if (!guided && !mocked) return null;
  return <div className={s.alert}>
    {guided && mocked ? "Guiding Bolt and Vicious Mockery cancel. Both end even on a miss."
      : guided ? "Guiding Bolt gives Advantage on this attack and ends even on a miss."
      : "Vicious Mockery gives Disadvantage on this attack and ends even on a miss."}
    {modifier && <label className={s.tick}>
      <input type="checkbox" checked={!rolling} onChange={e => change(e.target.checked ? modifier : undefined)} />
      {guided ? "Disadvantage" : "Advantage"} cancels it for the roll
    </label>}
  </div>;
}

export function ActionReview(p: ReviewProps) {
  const picking = p.mode === "pick";
  const sending = p.handoff;
  const waiting = p.mode === "waiting";
  const returning = p.mode === "return";
  const a = p.amount;
  const remaining = p.targets.filter(t => !t.mark).length;
  return <section className={s.surface} aria-label={p.action + " action"}>
    <header className={s.head}>
      {p.onBack ? <Button variant="ghost" iconOnly aria-label="Back" icon={<FiArrowLeft />} onClick={p.onBack} /> :
        <span className={s.sigil}>{p.icon}</span>}
      <div className={s.identity}><span>{p.actor} · {p.source}</span>
        <h2>{picking ? "Choose targets" : returning ? "Return " + p.action : p.action}</h2>
      </div>
      {p.onPark && <Button variant="ghost" onClick={p.onPark}>Board</Button>}
      {p.onClose && <Button variant="ghost" iconOnly aria-label="Close action" icon={<FiX />} onClick={p.onClose} />}
    </header>
    <div key={p.mode} className={s.scroll}>
      {p.alert && <p className={s.alert} role="status">{p.alert}</p>}
      {p.confirm && <div className={s.line}><Button size="sm" onClick={p.confirm.press}>{p.confirm.label}</Button></div>}
      {returning ? <label className={s.note}>What should the player change?
        <textarea maxLength={500} value={p.returnNote} onChange={e => p.onNote?.(e.target.value)} rows={3} placeholder="Optional note to player" />
        <small>Only this note goes back. Your results stay private.</small></label> :
        picking ? <>
          <p className={s.line}>{p.action} · {p.subtitle}</p>
          <div className={s.heading}><h3>In initiative order</h3><span>{p.targets.length} chosen</span>{p.onClear && <Button variant="ghost" onClick={p.onClear}>Clear all</Button>}</div>
          {p.roster?.map(t => <Target key={t.instanceId} target={t} review={p} />)}
        </> : <>
          {waiting && <div className={s.wait} role="status"><FiClock /> Waiting for GM{p.receipt}</div>}
          <p className={s.line}>{p.subtitle}</p>
          {p.resource && <div className={s.cost}>
            {p.levels && p.onLevel ? <label>Slot
              <select aria-label="Spell slot" value={p.level} onChange={e => p.onLevel?.(Number(e.target.value))}>
                {p.levels.map(l => <option key={l.value} value={l.value}>{l.label}</option>)}
              </select></label> : <strong>{p.resource}</strong>}
            {p.priorUse && <label className={s.tick}>
              <input type="checkbox" checked={p.priorUse.checked} onChange={e => p.priorUse?.change(e.target.checked)} />
              {p.priorUse.label}
            </label>}
          </div>}
          {p.consent && <div className={s.alert}><label className={s.tick}>
            <input type="checkbox" checked={p.consent.checked} disabled={p.consent.disabled} onChange={e => p.consent?.change(e.target.checked)} />
            {p.consent.label}
          </label></div>}
          {p.timing && <p className={s.alert}>{p.timing}</p>}
          {p.modifiers}
          {p.attack && <div className={s.amount}>
            <div className={s.identity}><strong>Attack total</strong><span>{p.attack.dice} · Optional</span></div>
            <AmountField inline brief aria-label="Attack total" title="Optional signed whole number" placeholder="Total"
              value={p.attack.value} amount={signedTotal(p.attack.value)} onChange={e => p.attack?.change(e.target.value)} />
            {p.attack.roll && <Button variant="ghost" icon={<GiDiceSixFacesFive />} onClick={p.attack.roll}>Roll</Button>}
          </div>}
          {p.agonizing && <label className={s.tick}>
            <input type="checkbox" checked={p.agonizing.selected ?? p.agonizing.modifier > 0}
              onChange={e => p.agonizing?.change(e.target.checked)} />
            Agonizing Blast ({p.agonizing.modifier > 0 && "+"}{p.agonizing.modifier})
          </label>}
          {[a, ...p.extraAmounts ?? []].map((field, i) => field && <div key={i} className={s.amount}>
            <div className={s.identity}><strong>{field.label}</strong><span>{field.dice}{field.hint && " · " + field.hint}</span></div>
            <AmountField inline brief inputMode="numeric" placeholder="Total" aria-label={field.label}
              value={field.value} amount={parseAmount(field.value, true)} onChange={e => field.change(e.target.value)} />
            <Button variant="ghost" icon={<GiDiceSixFacesFive />} onClick={field.roll}
              aria-label={p.extraAmounts?.length ? `Roll ${field.label}` : undefined}>Roll</Button>
          </div>)}
          <div className={s.heading}><h3>{p.check ?? "Targets"} <span>· {p.targets.length}</span></h3>
            {p.onEditTargets && <Button variant="ghost" icon={<FiEdit2 />} onClick={p.onEditTargets}>Change targets</Button>}
            {p.marks && <span>{remaining ? remaining + " left" : "All marked"}</span>}
          </div>
          {!p.targets.length && <p className={s.line}>No targets chosen.</p>}
          {p.targets.map(t => <Target key={t.instanceId} target={t} review={p} />)}
          {p.strikes}
        </>}
    </div>
    <footer className={s.foot}>
      {(p.blocked || p.reason) && <p role="status" className={p.blocked ? s.warn : undefined}>{p.blocked || p.reason}</p>}
      <div className={s.actions}>
        {p.secondary && <Button variant="ghost" onClick={p.onSecondary}>{p.secondary}</Button>}
        <Button variant={waiting ? "secondary" : "primary"} disabled={!!p.blocked} onClick={p.onSubmit}
          icon={sending ? <FiSend /> : picking ? <FiChevronRight /> : waiting || returning ? undefined : <FiCheck />}>{p.submit}</Button>
      </div>
    </footer>
  </section>;
}

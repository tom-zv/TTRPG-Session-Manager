import { createContext, useContext, useRef, useState, type ReactNode } from "react";
import type { PcMonkCommand } from "shared/DTO/pcSheets/monk.js";
import type { PcMonkGrant } from "shared/domain/encounters/dnd5e/pcMonk/grants.js";
import { monkReactions } from "shared/domain/encounters/dnd5e/pcMonk/reactions.js";
import type { ActionEntry } from "shared/domain/encounters/dnd5e/pcPlayEntries.js";
import { durationLabel, monkActions } from "shared/domain/encounters/dnd5e/pcMonk/actions.js";
import { monkPrice, rollLabel, type MonkAction, type MonkKit, type MonkOption, type MonkSection } from "shared/domain/encounters/dnd5e/pcMonk/kit.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { canRun, usePcSheetAdapter } from "../adapter.js";
import { CommandNote } from "../CommandNote.js";
import { ignoreHeldEnter, ReactionException, ReviewAgain, UseReaction, useNamedReaction, useReactionBlock, useReactionMoved, useSendReaction } from "../play/ReactionUse.js";
import { useCommand, type CommandState } from "../useCommand.js";
import { useCatalogCasting } from "../play/SpellActionPreview.js";
import styles from "./MonkActions.module.css";

const sections: MonkSection[] = ["Turn", "Defense", "Subclass", "Recovery", "Equipment", "Effects"];

function priceLabel(option: MonkOption) {
  const prices = [option.focus && `${option.focus} Focus`, option.counter && `${option.count ?? 1} use${(option.count ?? 1) > 1 ? "s" : ""}`, option.slot && "1 slot"];
  return prices.filter(Boolean).join(" + ") || "Free";
}

type Options = { kit: MonkKit; action: MonkAction; choice: MonkOption; command: CommandState };
function UseOption({ kit, action, choice, command }: Options) {
  const { sheet, rollDie, reactions } = usePcSheetAdapter();
  const [target, setTarget] = useState("");
  const [incoming, setIncoming] = useState("");
  const [manual, setManual] = useState("");
  const [clean, setClean] = useState(true);
  const [temporaryHp, setTemporaryHp] = useState<PcMonkCommand["temporaryHp"]>();
  const competing = choice.temporaryHp && kit.persistent && sheet.vitals.tempHp > 0;
  const [override, setOverride] = useState(false);
  const [sent, setSent] = useState(false);
  const { moved, review } = useReactionMoved(sent);
  const { pick, roll } = choice;
  const [selected, setSelected] = useState<string[]>([]);
  const keys = pick ? Array.from({ length: pick.count ?? 1 }, (_, i) => selected[i] ?? pick.values[i]?.key) : [];
  const { costs, blocked } = monkPrice(kit, action, choice);
  const reaction = !kit.persistent && action.timing.startsWith("Reaction");
  const feature = kit.features.get(action.grant);
  const entry = useNamedReaction(reaction ? row => row.kind === "feature" && row.feature.id === feature?.id : undefined);
  const send = useSendReaction(command);
  const reactionIssue = useReactionBlock(reaction);
  if (reactionIssue && override) setOverride(false);
  const unavailable = reaction && (!entry || !reactions?.use || reactions.barred);
  const given = manual.trim() ? manual.trim().split(/[ ,]+/).map(Number) : [];
  const invalidRoll = roll && (!rollDie || given.length > 0)
    && (given.length !== roll.count || given.some(n => !Number.isInteger(n) || n < 1 || n > roll.faces));
  const minimum = typeof choice.incoming === "number" ? choice.incoming : 0;
  const message = reactionIssue || blocked || (target.trim() && choice.checkTarget?.(target.trim())) || (unavailable && "Use this reaction from the live combat board.")
    || (incoming && Number(incoming) < minimum && `Requires at least ${minimum} damage.`)
    || (new Set(keys).size !== keys.length && "Choose different options.")
    || (given.length > 0 && invalidRoll && `Enter ${roll?.count} result(s) from 1 to ${roll?.faces}.`);
  const locked = !!(message || command.locked || (reaction && reactions?.locked) || invalidRoll
    || (choice.incoming && (!incoming || !Number.isInteger(Number(incoming)) || Number(incoming) < 0))
    || (choice.target === "required" && !target.trim()));
  const press = async () => {
    if (locked) return;
    if (reaction && reactions?.spent && !override) { setOverride(true); return; }
    const rolls = roll && !given.length && rollDie ? Array.from({ length: roll.count }, () => rollDie(roll.faces)) : given;
    const input: PcMonkCommand = {
      kind: "monk", action: action.id, option: choice.id,
      ...(roll ? { rolls } : {}), ...(pick ? { choices: keys } : {}),
      ...(roll?.twos && !clean ? { keepOnes: true } : {}),
      ...(competing && temporaryHp ? { temporaryHp } : {}),
      ...(choice.incoming ? { incoming: Number(incoming) } : {}),
      ...(target.trim() ? { target: target.trim() } : {}),
    };
    if (reaction) {
      if (!entry) return;
      setSent(true);
      const answer = await send({ entry, payment: { ...input, inventory: sheet.revisions.inventory }, override, pool: costs[0]?.pool });
      setSent(false);
      setOverride(false);
      if (answer !== "done") return;
    } else {
      const answer = await command.submit({ ...input, expected: sheet.revisions }, {
        describe: next => next.play.monk?.last?.name,
      });
      if (answer?.kind !== "ok") return;
    }
    setIncoming("");
    setManual("");
    setTemporaryHp(undefined);
    setTarget("");
  };

  if (reaction && reactions && !reactionIssue && moved) return (
    <ReviewAgain spent={reactions.spent} name={reactions.name} onReview={() => { setOverride(false); review(); }} />
  );
  if (reaction && reactions && !reactionIssue && override) return (
    <ReactionException name={reactions.name} spell={false} locked={locked}
      costs={costs.filter(({ pool }) => !pool.unlimited).map(({ pool, amount }) => ({ label: pool.label, from: pool.current, to: pool.current - amount }))}
      onCancel={() => setOverride(false)} onConfirm={() => void press()} />
  );
  const paying = costs.filter(({ pool }) => !pool.unlimited);
  return (
    <>
      <p>{choice.text}</p>
      {pick && keys.map((key, i) => (
        <label key={i}>{pick.label}{keys.length > 1 ? ` ${i + 1}` : ""}
          <select value={key} onChange={event => setSelected(keys.map((v, j) => i === j ? event.target.value : v))}>
            {pick.values.map(row => <option key={row.key} value={row.key}>{row.label}</option>)}
          </select>
        </label>
      ))}
      {choice.target && (
        <label>Target{choice.target === "optional" ? " (optional)" : choice.target === "defaultSelf" ? " (defaults to you)" : ""}
          <input value={target} maxLength={80} onChange={event => setTarget(event.target.value)} />
        </label>
      )}
      {choice.incoming && (
        <label>Incoming damage
          <input type="number" inputMode="numeric" min={minimum} value={incoming} onChange={event => setIncoming(event.target.value)} />
        </label>
      )}
      {roll?.twos && (
        <label><input type="checkbox" checked={clean} onChange={event => setClean(event.target.checked)} />
          Clean Hits · count damage dice of 1 as 2</label>
      )}
      {roll && (
        <label>{roll.label} · {rollLabel(roll)}
          <input inputMode={roll.count === 1 ? "numeric" : "text"} value={manual} onChange={event => setManual(event.target.value)}
            placeholder={rollDie ? "Roll here or enter your dice" : roll.count > 1 ? "Enter dice separated by spaces" : "Enter die result"} />
        </label>
      )}
      {competing && (
        <label>Temporary HP
          <select value={temporaryHp ?? ""} onChange={event => {
            const value = event.target.value;
            setTemporaryHp(value === "replace" || value === "keep" ? value : undefined);
          }}>
            <option value="">Keep the higher amount</option>
            <option value="keep">Keep my current {sheet.vitals.tempHp}</option>
            <option value="replace">{choice.temporaryHp === "roll" ? "Take the new roll" : `Take the new ${choice.temporaryHp}`}</option>
          </select>
        </label>
      )}
      <div className={styles.cost}>
        {paying.map(({ pool, amount }) => (
          <span key={pool.id}>{pool.label} {pool.current < amount
            ? `· need ${amount}, have ${pool.current}` : `${pool.current} → ${pool.current - amount}`}</span>
        ))}
        {!paying.length && !blocked && <span>No resource cost</span>}
        {reaction && !unavailable && !reactionIssue && <span>{reactions?.spent ? "Reaction already spent" : "Spends your reaction"}</span>}
      </div>
      {message && <p className={styles.notice} role="status">{message}</p>}
      <Button variant="primary" disabled={locked} loading={command.pending} onKeyDown={ignoreHeldEnter} onClick={() => void press()}>
        {reaction && reactions?.spent ? "Review exception" : action.id === "end" ? "End selected effect"
          : (roll && !given.length && rollDie ? "Roll and use" : "Use") + " " + action.name}
      </Button>
    </>
  );
}

function Choices({ kit, action, command }: Omit<Options, "choice">) {
  const [id, setId] = useState(action.id === "turn" && kit.effect("mist-self") ? "own" : action.options[0].id);
  const [only] = action.options;
  // An empty bottle or empty spell list is information, never a substitute payment.
  const choice = action.options.length === 1 && only.id === "none" && only.blocked
    ? only : action.options.find(row => row.id === id);
  return (
    <>
      <p className={styles.secondary}>{action.timing}</p>
      {action.options.length > 1 || !choice ? (
        <label>Option
          <select value={choice?.id ?? ""} onChange={event => setId(event.target.value)}>
            {!choice && <option value="" disabled>Choose again</option>}
            {action.options.map(row => <option value={row.id} key={row.id}>{row.label} · {priceLabel(row)}</option>)}
          </select>
        </label>
      ) : <strong>{choice.label} · {priceLabel(choice)}</strong>}
      {choice && <UseOption key={action.id === "flurryStrike" ? choice.id + kit.effect("flurry")?.amount : choice.id}
        kit={kit} action={action} choice={choice} command={command} />}
    </>
  );
}

function ActionMenu({ kit, initial = kit.actions[0] }: { kit: MonkKit; initial?: MonkAction }) {
  const { owner } = usePcSheetAdapter();
  const command = useCommand();
  const [{ group, id }, setSelected] = useState<Pick<MonkAction, "id" | "group">>(() => ({ group: initial.group, id: initial.id }));
  const actions = kit.actions.filter(row => row.group === group);
  const action = actions.find(row => row.id === id);
  const { last, effects } = kit.state;
  const saves = effects.find(row => row.concentrationSaves?.length)?.concentrationSaves;
  const strikes = id !== "flurryStrike" && kit.effect("flurry")?.amount;
  const follow = kit.effect("flurryHit") && actions.find(row => id !== row.id && ["technique", "oldTechnique", "flurryHarm"].includes(row.id));
  const chooseCocoon = kit.persistent && kit.sheet.vitals.tempHp > 0 && kit.effect("mist-self");
  return (
    <div className={styles.menu}>
      <div className={styles.summary}>
        {owner && <strong>{owner}</strong>}
        {kit.focus && <strong>Focus {kit.focus.current}/{kit.focus.capacity}</strong>}
        <span>Martial Arts d{kit.die}{kit.martial ? "" : " (restricted)"}</span>
        {kit.has("focus") && <span>Save DC {kit.dc}</span>}
      </div>
      {kit.state.bottle && <Button size="sm" onClick={() => setSelected({ group: "Subclass", id: "brew" })}>
        Drink {kit.state.bottle.flavors.join(" + ")} · {kit.state.bottle.hours} h
      </Button>}
      {saves && id !== "concentration" && <Button size="sm" onClick={() => setSelected({ group: "Defense", id: "concentration" })}>
        Concentration · DC {saves[0]}{saves.length > 1 && ` · ${saves.length} saves left`}
      </Button>}
      {id !== "shadowAttack" && kit.actions.some(row => row.id === "shadowAttack") && (
        <Button size="sm" onClick={() => setSelected({ group: "Turn", id: "shadowAttack" })}>
          Shadow Step · {kit.effect("stepStrike") ? "immediate strike" : "next melee attack"}
        </Button>
      )}
      {group === "Turn" && (strikes || follow) && (
        <div className={styles.sections}>
          {follow && <Button size="sm" onClick={() => setSelected({ group, id: follow.id })}>
            {follow.name} · last hit
          </Button>}
          {!!strikes && <Button size="sm" onClick={() => setSelected({ group, id: "flurryStrike" })}>
            Flurry strike · {strikes} remaining
          </Button>}
        </div>
      )}
      <div className={styles.sections} role="group" aria-label="Monk action groups">
        {sections.map(section => {
          const first = kit.actions.find(row => row.group === section);
          return first && <Button key={section} size="sm" variant={section === group ? "secondary" : "ghost"}
            aria-pressed={section === group} onClick={() => setSelected({ group: section, id: first.id })}>{section}</Button>;
        })}
      </div>
      {actions.length > 0 && (
        <label>{group} action
          <select value={action?.id ?? ""} onChange={event => setSelected({ group, id: event.target.value })}>
            {!action && <option value="" disabled>Choose another action</option>}
            {actions.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
          </select>
        </label>
      )}
      {action && <Choices key={action.id === "concentration" ? action.id + kit.sheet.revisions.play : action.id}
        kit={kit} action={action} command={command} />}
      <CommandNote command={command} />
      <div role="status" className={styles.result}>{last && <><strong>{last.name}</strong><p>{last.result}</p></>}</div>
      {effects.length > 0 && (
        <section className={styles.active} aria-label="Active Monk effects">
          <strong>Active effects</strong>
          {effects.map(effect => <div className={styles.summary} key={effect.key}><span>{effect.label}</span><span className={styles.secondary}>{durationLabel(effect)}</span></div>)}
          {id !== "turn" && kit.actions.some(row => row.id === "turn") && (
            <div className={styles.sections}>
              <Button size="sm" disabled={command.locked} onKeyDown={ignoreHeldEnter}
                onClick={() => void command.submit({ kind: "monk", action: "turn", option: "next", expected: kit.sheet.revisions })}>Another creature’s turn</Button>
              <Button size="sm" disabled={command.locked} onKeyDown={ignoreHeldEnter}
                onClick={() => chooseCocoon ? setSelected({ group: "Effects", id: "turn" })
                  : void command.submit({ kind: "monk", action: "turn", option: "own", expected: kit.sheet.revisions })}>
                {chooseCocoon ? "Review Life Cocoon and start my turn" : "Start my next turn"}
              </Button>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

// Keep the dialog alive when using the reaction removes its row (Presence and Life Cocoon).
const OpenReaction = createContext<((grant: PcMonkGrant) => void) | undefined>(undefined);

/** A named Monk reaction still needs its roll or option in both the list and the feature preview. */
export function FeatureReaction({ entry, inline }: { entry: ActionEntry; inline?: boolean }) {
  const { sheet, reactions, context, inGrave } = usePcSheetAdapter();
  const open = useContext(OpenReaction);
  const grant = entry.kind === "feature" && monkReactions(sheet).get(entry.feature.id);
  if (!grant) return <UseReaction entry={entry} inline={inline} />;
  if (inGrave || !canRun(context, "monk") || !reactions?.use || reactions.barred) return null;
  if (!open) return <MonkActions reaction={grant} />;
  return <Button size="sm" data-use aria-haspopup="dialog" aria-label={`Use ${entry.label} · Reaction`}
    disabled={reactions.locked} onKeyDown={ignoreHeldEnter} onClick={() => open(grant)}>Use</Button>;
}

export function MonkActions({ reaction, children }: { reaction?: PcMonkGrant; children?: ReactNode }) {
  const { sheet, context, inGrave, reactions } = usePcSheetAdapter();
  const [open, setOpen] = useState<PcMonkGrant | boolean>(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const catalog = useCatalogCasting();
  if (inGrave || !canRun(context, "monk")) return children ?? null;
  const kit = monkActions(sheet, { catalog });
  if (!kit?.actions.length) return children ?? null;
  const grant = typeof open === "string" ? open : reaction;
  const initial = grant ? kit.actions.find(row => row.grant === grant && row.timing.startsWith("Reaction"))
    : kit.actions.find(row => row.id === "concentration");
  const saves = kit.state.effects.find(row => row.concentrationSaves?.length)?.concentrationSaves;
  if (reaction && (!initial || !reactions?.use || reactions.barred)) return null;
  return (
    <>
      {reaction && initial ? <Button ref={trigger} size="sm" data-use aria-haspopup="dialog" aria-expanded={!!open}
        aria-label={`Use ${initial.name} · Reaction`} disabled={reactions?.locked} onKeyDown={ignoreHeldEnter}
        onClick={() => setOpen(true)}>Use</Button> : (
        <Button ref={trigger} size="sm" variant="secondary" className={styles.trigger} aria-haspopup="dialog"
          aria-expanded={!!open} onClick={() => setOpen(true)}>
          Monk actions · d{kit.die}{kit.focus && ` · Focus ${kit.focus.current}/${kit.focus.capacity} · DC ${kit.dc}`}
          {saves && ` · Concentration DC ${saves[0]}${saves.length > 1 ? " · " + saves.length + " saves left" : ""}`}
        </Button>
      )}
      {children && <OpenReaction value={setOpen}>{children}</OpenReaction>}
      {open && <Dialog isOpen onClose={() => setOpen(false)} title="Monk actions" returnFocusRef={trigger}>
        <ActionMenu kit={kit} initial={initial} />
      </Dialog>}
    </>
  );
}

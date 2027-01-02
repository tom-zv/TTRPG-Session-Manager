import { useSpell } from "../../../api/query/useSpellQueries.js";
import type { Spell } from "shared/domain/dnd5e/spell.js";
import { spellOptions } from "shared/domain/encounters/dnd5e/useAction/spellOptions.js";
import { CastTicks, optionCost } from "./CastTicks.js";
import { castOptionsOf, selectedOptions, twoMetamagicAllowed } from "shared/domain/encounters/dnd5e/useAction/castOptions.js";
import { quickenedWarning, QUICKENED } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import { rollNotes } from "shared/domain/dnd5e/rollNumbers.js";
import { useEffect, useId, useRef, useState, type RefObject } from "react";
import type { PcCastOption, PcCastingPayment, PcPlantGrowth, PcSheet, PcSheetCommand, PcSpellId, PcSpellSourceId, PcSpellView } from "shared/DTO/pcSheets/types.js";
import type { WizardCasting } from "shared/DTO/pcSheets/wizard.js";
import { activeWizardForm, canCastTransmuted } from "shared/domain/encounters/dnd5e/pcWizard/shape.js";
import { WizardCastOptions, WizardSpellNotes } from "../wizard/CastOptions.js";
import { castCandidates, castPoolId, pcCastPaymentAmount } from "shared/domain/encounters/dnd5e/pcCastCandidates.js";
import { needsAtlas } from "shared/domain/encounters/dnd5e/artificer/spellcraft.js";
import { pcPlantGrowth } from "shared/domain/encounters/dnd5e/pcPlantGrowth.js";
import { entrySpell } from "shared/domain/encounters/dnd5e/pcPlayEntries.js";
import { pcSpellRecall } from "shared/domain/encounters/dnd5e/pcSpellRecall.js";
import { previewPcSheetCommand } from "shared/domain/encounters/dnd5e/pcResources.js";
import { paladinCastDialog } from "./paladin/PaladinCast.js";
import { druidSpellBlock } from "shared/domain/encounters/dnd5e/pcDruid/spells.js";
import { canQuicken, castTermsOf, optionTerms, castNeedsConcentration, castTermsText, chosenCasting, listedCastingTime, type PcCastRules } from "shared/domain/encounters/dnd5e/pcCastingTime.js";
import { castTiming, concentrationWarning } from "shared/domain/encounters/dnd5e/pcConcentration.js";
import { druidCallKind, druidCalls } from "shared/domain/encounters/dnd5e/pcDruid/calls.js";
import { modalContainer } from "src/components/Popover/modalContainer.js";
import { Popover } from "src/components/Popover/Popover.js";
import { canRun, usePcSheetAdapter } from "../adapter.js";
import { useCauldronCast } from "../spells/BubblingCauldron.js";
import { useArtificerCast } from "../artificer/Casting.js";
import { usesLeft } from "./counterText.js";
import { describeCounter } from "./ResourceCounter.js";
import { CommandNote } from "../CommandNote.js";
import { useWinterCast } from "./useWinterCast.js";
import { useQuarry } from "./useQuarry.js";
import { MicroBadge } from "../ui/MicroBadge.js";
import { useCommand } from "../useCommand.js";
import { attackText } from "../../ArmorCard/HitCard.js";
import { ignoreHeldEnter, ReactionException, ReviewAgain, useNamedReaction, useReactionBlock, useReactionMoved, useSendReaction } from "./ReactionUse.js";
import { SpellActionName, useCastingTimePending, useCatalogCasting } from "./SpellActionPreview.js";
import styles from "./CastPopover.module.css";

export type PcCastChoice = {
  payment: PcCastingPayment;
  /** The paying pool or method, e.g. "Pact Magic (level 1)". */
  label: string;
  /** Remaining uses of the paying pool, e.g. "1 of 2 left". */
  remaining?: string;
  castLevel: number;
  /** It spends a slot, and the character's rules allow one a turn. */
  turnSlot?: true;
};

const paymentKey = (payment: PcCastingPayment) => "poolId" in payment ? `${payment.kind}:${payment.poolId}` : payment.kind;

export function castUnavailable(sheet: PcSheet, spell: PcSpellView) {
  if (sheet.calculated.untrainedArmor) return "Untrained armor";
  if (activeWizardForm(sheet.build, sheet.play) && !canCastTransmuted(spell)) return "Unavailable in Beast form";
  const atlas = castPoolId(spell);
  if (atlas && needsAtlas(sheet, atlas)) return "Carry your magical map";
  const blocked = druidSpellBlock(sheet, spell);
  if (blocked) return blocked;
  if (!spell.binding) {
    // A spell no slot pays for has only its counter's use.
    const use = sheet.calculated.pools.find(entry => entry.id === spell.freeUsePoolId);
    if (spell.withSlot !== false || !use || use.current > 0) return "No slot left";
    return use.recovery.some(rule => rule.on === "short") ? "Spent · short or long rest" : "Spent · long rest";
  }
  if (spell.binding.kind === "atWill" && spell.binding.whilePrepared && spell.eligible && !spell.prepared) return "At will while prepared";
  const pool = sheet.calculated.pools.find(entry => entry.id === castPoolId(spell));
  // The use is still there, so the Pact Magic slot it also takes is what is missing.
  if (spell.binding.kind === "pactSlot" && spell.eligible && pool && pool.current > 0) return "No slot left";
  if (spell.binding.kind === "resource" && spell.eligible && !pool) return "No linked counter pays for this";
  if (!spell.eligible || !pool || pool.current >= (spell.binding.kind === "resource" ? spell.binding.amount : 1)) return "Grant unavailable";
  if (spell.binding.kind === "resource") return `Needs ${spell.binding.amount} ${pool.label} · ${pool.current} left`;
  return pool.recovery.some(rule => rule.on === "short") ? "Spent · short or long rest" : "Spent · long rest";
}

type CastChoices = Pick<Extract<PcSheetCommand, { kind: "cast" }>, "plantGrowth" | "feyMinute" | "noQuarry" | "winter">;

/** Offer each payment the shared planner accepts for this projected spell. */
export function pcCastChoices(sheet: PcSheet, sourceId: PcSpellSourceId, spellId: PcSpellId, rules?: PcCastRules, chosen?: CastChoices): PcCastChoice[] {
  if (sheet.calculated.untrainedArmor) return [];
  const spell = sheet.calculated.spells.find(entry => entry.sourceId === sourceId && entry.id === spellId);
  if (!spell || (spell.binding && (!spell.eligible || !spell.rights))) return [];
  const pools = sheet.calculated.pools;
  const poolId = castPoolId(spell);
  const use = spell.binding?.kind === "pactSlot" ? pools.find(entry => entry.id === poolId) : undefined;
  const expected = { build: sheet.revisions.build, play: sheet.revisions.play };
  return castCandidates(sheet, spell).flatMap(({ payment, label }) => {
    const result = previewPcSheetCommand(sheet, { kind: "cast", sourceId, spellId, payment, expected, ...chosen }, rules);
    if (!result.ok || !result.cast) return [];
    const pool = "poolId" in payment ? pools.find(entry => entry.id === payment.poolId) : undefined;
    const recharge = payment.kind === "freeUse" && spell.binding?.kind === "limited"
      ? pool?.recovery.some(rule => rule.on === "short") ? " · short or long rest" : " · long rest"
      : "";
    const { castLevel } = result.cast, once = result.turnSlot && { turnSlot: true as const };
    // A grant that casts above the spell's own level says so, as a slot does.
    const raised = payment.kind !== "slot" && castLevel > spell.level;
    if (use && pool) return [{ payment, castLevel, ...once, label: `${pool.label} and 1 use`, remaining: `${usesLeft(pool)} · use ${usesLeft(use)} · long rest` }];
    const free = raised ? `Level ${castLevel} free use` : "Free use";
    return [{
      payment,
      castLevel,
      ...once,
      label: payment.kind === "resource" && pool ? `${pool.label} × ${pcCastPaymentAmount(spell, payment)}` : pool ? recharge || raised ? `${free} · ${pool.label}` : pool.label
        : raised ? `${label} at level ${castLevel}` : label,
      remaining: pool ? `${usesLeft(pool)}${recharge}` : undefined,
    }];
  });
}

/** A row's text. Slot pools are named for a list ("Level 2 spell slots"); one cast uses one slot. */
const choiceLabel = ({ payment, label, castLevel }: PcCastChoice) =>
  payment.kind === "slot" && payment.poolId === `slot:${castLevel}` ? `Level ${castLevel} slot` : label;

type CastPopoverProps = {
  /** The Cast button that was pressed. Mount one popup per press. */
  anchor: HTMLElement;
  sourceId: PcSpellSourceId;
  spellId: PcSpellId;
  /** The Play row it was pressed on. Without one, the spell's own. */
  entryKey?: string;
  onClose: () => void;
};

/**
 * Casts a spell from a popup at its Cast button: choosing a slot, free use or ritual casts at once.
 * The spell's name opens its full rules. The granting source's attack and DC stay the same whichever
 * pool pays (design §4).
 */
export function CastPopover(props: CastPopoverProps) {
  const { sheet } = usePcSheetAdapter();
  const spell = sheet.calculated.spells.find(entry => entry.sourceId === props.sourceId && entry.id === props.spellId);
  return spell?.spellId && castOptionsOf(sheet, spell, spell.level).some(row => row.rule.change || row.rule.school || row.rule.noAttackOrSave || row.rule.rollsDamage || row.rule.spellAttack || row.rule.notSelf)
    ? <WithSpell {...props} id={spell.spellId} /> : <CastChoicesPanel {...props} />;
}

function WithSpell({ id, ...props }: CastPopoverProps & { id: number }) {
  const { data } = useSpell(id);
  return <CastChoicesPanel {...props} printed={data} />;
}

function CastChoicesPanel({ anchor, sourceId, spellId, entryKey, onClose, printed }: CastPopoverProps & { printed?: Spell | null }) {
  const { sheet, context, inGrave, owner, reactions, markBoard, retired: tellRetired } = usePcSheetAdapter();
  const command = useCommand();
  // A reaction of a running fight is paid, marked and recorded by the board. Any other cast stays the sheet's.
  const reaction = useNamedReaction((entry, from) => {
    const own = entrySpell(from, entry);
    return own?.sourceId === sourceId && own.id === spellId && (entryKey === undefined || entry.key === entryKey);
  });
  const desk = reaction && reactions?.use ? reactions : undefined;
  const blocked = useReactionBlock(!!reaction);
  const sendReaction = useSendReaction(command);
  const [sent, setSent] = useState(false);
  const [picks, chooseOptions] = useState<PcCastOption[]>([]);
  const [method, chooseMethod] = useState<string>();
  const [plantGrowth, chooseGrowth] = useState<PcPlantGrowth>("overgrowth");
  const [feyMinute, chooseFeyMinute] = useState(false);
  const [druidChoice, setDruidChoice] = useState(0);
  const { moved, review } = useReactionMoved(sent);
  const soleChoice = () => {
    const choices = pcCastChoices(sheet, sourceId, spellId);
    return choices.length === 1 ? choices[0].payment : undefined;
  };
  // What an exception is reviewed for: the only payment there was, or the chosen one. Never another in its place.
  const [excepted, setExcepted] = useState<PcCastingPayment | undefined>(soleChoice);
  // A chooser opened before burial, a drop or lost permission is retired, not left to pay.
  const retired = inGrave || !canRun(context, "cast") || !!reaction && !!reactions?.barred;
  const popoverId = useId();
  const useLabelId = useId();
  const [anchorRef] = useState<RefObject<HTMLElement>>(() => ({ current: anchor }));
  const listRef = useRef<HTMLDivElement>(null);
  // A cast that answers after its popup was dismissed must not close a newer one.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const spell = sheet.calculated.spells.find(entry => entry.sourceId === sourceId && entry.id === spellId);
  const quarry = useQuarry(spell, sent || command.pending);
  const winter = useWinterCast(spell, !!quarry?.cast, sent || command.pending);
  const quarryRef = quarry?.ref;
  const winterRef = winter?.ref;
  // On opening, and whenever the list comes back in place of a review.
  useEffect(() => {
    (quarryRef?.current ?? winterRef?.current?.querySelector("input") ?? listRef.current?.querySelector("button"))?.focus({ preventScroll: true });
  }, [excepted, moved, quarryRef, winterRef]);

  // An accepted send is not a canceled one: only a chooser that had not sent anything says so.
  const sending = useRef(false);
  useEffect(() => {
    sending.current = command.pending;
  });
  useEffect(() => {
    if (!retired) return;
    if (!sending.current) tellRetired?.("Your unsent cast was canceled: this character can no longer pay.");
    onClose();
  }, [retired, onClose, tellRetired]);
  const artificer = useArtificerCast(sheet, spell);
  const cauldron = useCauldronCast(sheet, desk ? undefined : spell);
  const catalog = useCatalogCasting();
  const warning = concentrationWarning(sheet);
  const timing = useCastingTimePending(spell) && (!!reactions?.use || !!warning || !!markBoard?.marked);
  if (!spell || retired) return null;
  const source = sheet.build.spellSources.find(entry => entry.id === sourceId);
  const growth = !desk && pcPlantGrowth(spell);
  // Fey Reinforcements offers its duration on the awarded copy alone.
  const reinforcements = !desk && spell.rangerGrant === "reinforcements";
  const chosen: CastChoices = { ...(growth && { plantGrowth }), ...(reinforcements && feyMinute && { feyMinute }),
    ...(quarry?.off && { noQuarry: true as const }) };
  const base = chosenCasting(spell, chosen, { catalog, ...(printed !== undefined && { spell: printed, ...(printed && { printed }) }) });
  const available = pcCastChoices(sheet, sourceId, spellId, base, { ...chosen, ...(winter?.preview && { winter: winter.preview }) });
  const paymentChoice = available.find(row => paymentKey(row.payment) === method) ?? available[0];
  const ticksFor = (choice: PcCastChoice) => spellOptions(castOptionsOf(sheet, spell, choice.castLevel), printed, choice.castLevel, {
    brief: castTermsOf(spell, choice.payment, base)?.brief, quick: canQuicken(spell, choice, base),
    payment: choice.payment, spell, classId: source?.classId,
  });
  const anyTicks = available.some(choice => ticksFor(choice).length > 0);
  const ticks = paymentChoice ? ticksFor(paymentChoice) : [];
  const options = anyTicks && paymentChoice ? [paymentChoice] : available;
  const { selected } = selectedOptions(ticks, picks);
  const rules = paymentChoice ? optionTerms(spell, paymentChoice, selected, base) : base;
  const terms = paymentChoice && castTermsOf(spell, paymentChoice.payment, rules);
  const quickWarning = quickenedWarning(reactions?.spellTurn, spell.level, !!selected?.some(row => row.limit === QUICKENED));
  const preview = picks.length && paymentChoice ? previewPcSheetCommand(sheet, {
    kind: "cast", sourceId, spellId, payment: paymentChoice.payment, options: picks, ...chosen, expected: sheet.revisions,
    ...(winter?.preview && { winter: winter.preview }),
  }, rules) : undefined;
  const refusal = preview && !preview.ok && (preview.issue.kind === "conflict" ? preview.issue.message : "Check the cast options.");
  const call = sheet.druidCalls?.includes(spell.id) ? druidCallKind(spell) : undefined;
  const forms = call ? druidCalls[call].choices : undefined;
  const details = spell.details;
  // A mark and a quarry each have their own words for what ends.
  const reminder = !markBoard?.marked && !quarry ? warning : undefined;
  const castingFacts = details ?? catalog?.(spell);
  const facts = [spell.level === 0 ? "Cantrip" : `Level ${spell.level}`, listedCastingTime({ ...spell, castTerms: terms }, castingFacts?.castingTime), details?.range].filter(Boolean).join(" · ");
  const casting = [
    source?.origin.name,
    spell.dc !== undefined ? `Save DC ${spell.dc}` : undefined,
    spell.attack !== undefined ? `Attack ${attackText(spell.attack, spell.attackCard)}` : undefined,
  ].filter(Boolean).join(" · ");

  const unready = !!refusal || timing || (cauldron && !cauldron.potionId) || (quarry && !quarry.ready) || (winter && !winter.ready);

  const finish = () => {
    if (!mounted.current) return;
    onClose();
    anchor.focus();
  };
  // Spent already: one way to pay is reviewed at once, several are chosen from first.
  const held = excepted && options.find(({ payment }) => paymentKey(payment) === paymentKey(excepted));
  if (excepted && !held) setExcepted(undefined);
  const asked = desk?.spent ? held : undefined;
  const poolOf = ({ payment }: PcCastChoice) => "poolId" in payment ? sheet.calculated.pools.find(entry => entry.id === payment.poolId) : undefined;
  const react = async (choice: PcCastChoice, override: boolean) => {
    if (blocked || !reaction || !desk || command.locked || desk.locked) return;
    setSent(true);
    if (await sendReaction({ entry: reaction, payment: choice.payment, pool: poolOf(choice), override, artificer: artificer?.input }) === "done") finish();
    else setSent(false);
  };
  const priceOf = (choice: PcCastChoice) => {
    const amount = pcCastPaymentAmount(spell, choice.payment);
    // A grant cast with a Pact Magic slot takes one of its own uses too.
    const grant = spell.binding?.kind === "pactSlot" ? sheet.calculated.pools.find(({ id }) => id === castPoolId(spell)) : undefined;
    return [
      ...([poolOf(choice)].flatMap(pool => pool && !pool.unlimited ? { label: pool.label, from: pool.current, to: pool.current - amount } : [])),
      ...([grant].flatMap(pool => pool && !pool.unlimited ? { label: pool.label, from: pool.current, to: pool.current - 1 } : [])),
    ];
  };

  const cast = async (choice: PcCastChoice, wizard?: WizardCasting, override = false) => {
    if (blocked || unready) return;
    if (desk?.spent && !override) return setExcepted(choice.payment);
    if (desk && !picks.length) return react(choice, override);
    const { payment } = choice;
    const request: Extract<PcSheetCommand, { kind: "cast" }> =
      { kind: "cast", sourceId, spellId, payment, ...chosen, ...(picks.length && { options: picks }), ...(winter?.casting && { winter: winter.casting }), ...(wizard && { wizard }),
        ...artificer && { artificer: artificer.input },
        ...cauldron && { potionId: cauldron.potionId }, ...(forms && { druidChoice }),
        expected: cauldron ? sheet.revisions : { build: sheet.revisions.build, play: sheet.revisions.play } };
    const mark = quarry?.cast;
    const outcome = await command.submit(
      mark ? () => mark(request) : request,
      {
        describe: () => `Cast ${spell.name}${quarry?.name ? ` on ${quarry.name}` : ""} using ${choice.label}.`,
        current: next => {
          const pool = "poolId" in payment ? next.calculated.pools.find(entry => entry.id === payment.poolId) : undefined;
          return pool ? describeCounter(pool.label, pool) : undefined;
        },
      },
    );
    if (outcome?.kind === "ok") finish();
  };

  // A payment can change the time: a ritual takes nothing of the turn.
  const used = desk ? [] : [...new Set(options.flatMap(({ payment }) => {
    const spends = castTiming(sheet, { kind: "cast", sourceId, spellId, payment, ...chosen, ...(picks.length && { options: picks }), expected: sheet.revisions }, { catalog })?.spends;
    return spends && reactions?.use ? reactions.used(spends) ?? [] : [];
  }))];

  const paladin = !desk && canRun(context, "paladin") && paladinCastDialog(sheet, spell, command, pcCastChoices, finish, owner);
  if (paladin) return paladin;
  return (
    <Popover
      id={popoverId}
      label={`Cast ${spell.name}`}
      anchorRef={anchorRef}
      align="end"
      portalContainer={modalContainer(anchor)}
      className={styles.popover}
      onClose={onClose}
    >
      <div className={styles.content} data-popover-row>
        <header className={styles.header}>
          <div className={styles.title}>
            <strong><SpellActionName spell={spell} preferSide>{spell.name}</SpellActionName></strong>
            {castingFacts?.concentration && !reinforcements && !terms?.brief && <MicroBadge tone="info">Concentration</MicroBadge>}
          </div>
          <p>{facts}</p>
          <p>{casting}</p>
          {spell.dcCard && <small>Save DC · {rollNotes(spell.dcCard)}</small>}
          <WizardSpellNotes sheet={sheet} spell={spell} choices={options} />
          {pcSpellRecall(sheet.build) === "active" && options.some(choice =>
            choice.payment.kind === "slot" && (poolOf(choice)?.slotLevel ?? 5) <= 4) &&
            <p>Spell Recall · Keep a level 1–4 slot if the d4 matches the slot level. Other costs still apply.</p>}
          {owner && <p>Charges {owner}.</p>}
          {reinforcements && <p>Fey Reinforcements · Verbal and somatic only. No material component.</p>}
          {terms && <p aria-live="polite">{castTermsText(terms)}</p>}
          {spell.rangerGrant === "wanderer" && <p>Misty Wanderer · Verbal only.</p>}
          {details?.materialCost && !reinforcements && !terms?.noMaterials && !artificer?.noMaterial && <p>Material cost: {details.materialCost}</p>}
        </header>
        {reinforcements && <label className={styles.mode}>
          Duration
          <select value={feyMinute ? "minute" : "hour"} onChange={event => chooseFeyMinute(event.target.value === "minute")}>
            <option value="hour">Up to 1 hour, concentration</option>
            <option value="minute">1 minute, no concentration</option>
          </select>
        </label>}
        {growth && <label className={styles.mode}>
          Casting time
          <select value={plantGrowth} onChange={event => chooseGrowth(event.target.value === "enrichment" ? "enrichment" : "overgrowth")}>
            <option value="overgrowth">Overgrowth · 1 action</option>
            <option value="enrichment">Enrichment · 8 hours</option>
          </select>
          {plantGrowth === "enrichment" && <span>Concentrate for 8 hours, ending any previous Concentration. Pay when the casting is complete.</span>}
        </label>}
        {quarry?.control}
        {!quarry?.elsewhere && winter?.control}
        {artificer?.control}
        {cauldron?.control}
        {forms && <label className={styles.mode}>
          {call === "fey" ? "Mood" : call === "elemental" ? "Element" : "Form"}
          <select value={druidChoice} onChange={event => setDruidChoice(Number(event.target.value))}>
            {forms.map((name, index) => <option key={name} value={index}>{name}</option>)}
          </select>
        </label>}
        {paymentChoice && (anyTicks || picks.length > 0) && <>
          {available.length > 1 && <label className={styles.mode}>Pay with
            <select value={paymentKey(paymentChoice.payment)} onChange={event => { chooseMethod(event.target.value); setExcepted(undefined); }}>
              {available.map(row => <option key={paymentKey(row.payment)} value={paymentKey(row.payment)}>{[choiceLabel(row), row.remaining].filter(Boolean).join(" · ")}</option>)}
            </select>
          </label>}
          <CastTicks spell={spell} payment={paymentChoice.payment} choices={ticks} picks={picks} twoMetamagic={twoMetamagicAllowed(sheet)} change={chooseOptions} />
          {refusal && <p role="alert" className={styles.costAlert}>{refusal}</p>}
        </>}
        {quickWarning && <p role="status" className={styles.costAlert}>{quickWarning}</p>}
        {timing && <p role="status" className={styles.empty}>Checking this spell’s casting time…</p>}
        {!blocked && !moved && reactions?.use && reactions.slotUsed && options.some(option => option.turnSlot) && <p role="status" className={styles.costAlert}>{reactions.slotUsed}</p>}
        {blocked || quarry?.elsewhere ? <p role="status" className={styles.empty}>{blocked || quarry?.elsewhere}</p>
          : desk && moved ? <ReviewAgain spent={desk.spent} name={desk.name} onReview={() => { setExcepted(soleChoice()); review(); }} />
          : desk && asked ? <ReactionException used={desk.used("reaction")} name={desk.name} costs={priceOf(asked)} spell locked={command.locked || desk.locked}
            onCancel={finish} onConfirm={() => void cast(asked, undefined, true)} />
          : options.length > 0 ? (
          <>
          {desk && <p className={desk.spent ? styles.costAlert : styles.willSpend}>{desk.spent ? `${desk.used("reaction")}. Choose a payment to review an exception.` : `Also spends ${desk.name}’s reaction.`}</p>}
          {used.map(text => <p key={text} className={styles.costAlert}>{text}</p>)}
          {!desk && <WizardCastOptions sheet={sheet} spell={spell} choices={options} brief={rules?.brief} locked={command.locked || timing} cast={cast} />}
          <div ref={listRef} role="group" aria-labelledby={useLabelId} className={styles.choices}>
            <span id={useLabelId} className={styles.useLabel}>{options.some(option => "poolId" in option.payment) ? "Use" : "Cast"}</span>
            {options.map(option => (
              <button
                key={paymentKey(option.payment)}
                type="button"
                className={styles.choice}
                aria-disabled={command.locked || unready || desk?.locked || undefined}
                // Enter held down on Cast must not go on to spend a slot.
                onKeyDown={ignoreHeldEnter}
                onClick={() => void cast(option)}
              >
                <span>{[anyTicks && "Cast", choiceLabel(option), selected && optionCost(selected), castNeedsConcentration(spell, option, rules) && reminder,
                  markBoard?.marked && !quarry && castNeedsConcentration(spell, option, rules) && "Ends " + markBoard.ends].filter(Boolean).join(" · ")}</span>{" "}
                {option.remaining && <span className={styles.remaining}>{option.remaining}</span>}
              </button>
            ))}
          </div>
          </>
        ) : !command.pending && <p className={styles.empty}>{sheet.calculated.untrainedArmor?.reason ?? (spell.binding || activeWizardForm(sheet.build, sheet.play) ? castUnavailable(sheet, spell) : "No eligible slot or free use remains for this spell.")}</p>}
        <CommandNote command={command} />
      </div>
    </Popover>
  );
}

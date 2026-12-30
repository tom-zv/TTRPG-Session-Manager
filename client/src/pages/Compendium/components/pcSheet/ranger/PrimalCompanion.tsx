import { useRef, useState } from "react";
import type { BeastDamage, PrimalBeast, PrimalBeastAction, PrimalBeastGrant } from "shared/DTO/pcSheets/ranger.js";
import type { PcFeatureId, PcPoolId } from "shared/DTO/pcSheets/types.js";
import {
  activeSpecialization, BEASTS, BEAST_ELSEWHERE, beastMastery, beastMax, petFamily, primalBeastCasting, primalBeastStats, primalCompanion, revivalSlots,
} from "shared/domain/encounters/dnd5e/pcRangerBeast.js";
import { ownerTurn, revisedMaster, rangerUnable } from "shared/domain/encounters/dnd5e/pcBeastTurn.js";
import { BeastActions } from "./BeastActions.js";
import { PET_FAMILIES } from "shared/domain/encounters/dnd5e/pcPetFamilies.js";
import { Button } from "src/components/Button/Button.js";
import { ConfirmDialog } from "src/components/ConfirmDialog/ConfirmDialog.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { canRun, isBound, usePcSheetAdapter } from "../adapter.js";
import { Check, Entry, fits, NumberField, Pick } from "../artificer/Controls.js";
import { CommandNote } from "../CommandNote.js";
import { formatModifier } from "../play/AbilitiesAndSkills.js";
import { useCommand } from "../useCommand.js";
import { FamilyChoice, lostMastery, MasteryChoice, MasteryNote, petReady, petSelection, Specialization, type PetDraft } from "./PetFamily.js";
import styles from "../artificer/Workshop.module.css";
import play from "./PrimalCompanion.module.css";

const TITLE = "Primal Companion";
type OpenFeature = (id: PcFeatureId) => void;
type Companion = NonNullable<ReturnType<typeof primalCompanion>>;
type Stats = ReturnType<typeof primalBeastStats>;
export interface BeastDesk { locked: boolean; run(action: PrimalBeastAction, describe: string): Promise<boolean> }

const capitalized = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);
/** The Beast of the Sky deals one type only, so there is nothing to ask. */
export const onlyDamage = (form: keyof typeof BEASTS): BeastDamage | undefined => BEASTS[form].damage.length === 1 ? BEASTS[form].damage[0] : undefined;
export const damageChoices = (form: keyof typeof BEASTS) => BEASTS[form].damage.map(type => [type, capitalized(type)] as const);

function summary({ grant, beast, level }: Companion) {
  if (!beast) return "none yet";
  if (beast.returning) return "returning";
  if (!beast.hp) return "fallen";
  const max = beastMax(grant, beast, level);
  return `${Math.min(beast.hp, max)}/${max} HP`;
}

/** The private beast of a revised Beast Master, or of a 2014 one who took TCE's replacement, with its own HP. It is never a piece on the board. */
export function PrimalCompanion({ onOpenInFeatures }: { onOpenInFeatures?: OpenFeature }) {
  const { sheet, inGrave } = usePcSheetAdapter();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const companion = primalCompanion(sheet);
  if (!companion || inGrave) return null;
  return <>
    <div className={play.open}>
      <Button ref={trigger} size="sm" aria-haspopup="dialog" onClick={() => setOpen(true)}>{TITLE} · {summary(companion)}</Button>
    </div>
    {open && <Dialog isOpen onClose={() => setOpen(false)} title={TITLE} className={styles.dialog} returnFocusRef={trigger}>
      <CompanionPanel companion={companion} openFeature={onOpenInFeatures && (id => { setOpen(false); onOpenInFeatures(id); })} />
    </Dialog>}
  </>;
}

/** Sends the orders for the present beast and shows how the last one went. */
export function useBeastDesk() {
  const { sheet, context } = usePcSheetAdapter();
  const command = useCommand();
  const [message, setMessage] = useState("");
  const { commands } = context.capabilities;
  // A paused sheet offers no command at all. One that offers others only lacks the right to this beast.
  const elsewhere = commands.length > 0 && !commands.includes("primalBeast");
  const desk: BeastDesk = {
    locked: command.locked || !canRun(context, "primalBeast"),
    run: async (action, describe) => {
      setMessage("");
      const outcome = await command.submit({ kind: "primalBeast", action, expected: sheet.revisions }, { describe: () => describe });
      if (outcome?.kind !== "ok") return false;
      setMessage(describe);
      return true;
    },
  };
  const notes = <>
    {message && <p className={styles.result}>{message}</p>}
    <CommandNote command={command} />
    {elsewhere && <p className={styles.result}>{BEAST_ELSEWHERE}</p>}
  </>;
  return { desk, notes };
}

function CompanionPanel({ companion, openFeature }: { companion: Companion; openFeature?: OpenFeature }) {
  const { desk, notes } = useBeastDesk();
  const { grant, level, beast } = companion;
  return <div className={styles.workshop}>
    {notes}
    {beast ? <Body key={beast.stamp} desk={desk} grant={grant} beast={beast} level={level} openFeature={openFeature} />
      : <Summon desk={desk} grant={grant} openFeature={openFeature} />}
  </div>;
}

function FormChoice({ grant, openFeature, children }: { grant: PrimalBeastGrant; openFeature?: OpenFeature; children: string }) {
  return <>
    <p>{children}</p>
    {openFeature && <div className={styles.line}><Button size="sm" variant="ghost" onClick={() => openFeature(grant.featureId)}>Open the form choice</Button></div>}
  </>;
}

function Summon({ desk, grant, openFeature }: { desk: BeastDesk; grant: PrimalBeastGrant; openFeature?: OpenFeature }) {
  const { sheet, context } = usePcSheetAdapter();
  const [picked, pick] = useState<BeastDamage>();
  const [pet, setPet] = useState<PetDraft>({});
  // Only an answer about the mastery is made for the feature as it is now. A family or taming keeps an earlier one's.
  const choosePet = (next: PetDraft) => setPet({ ...next, featureId: pet.featureId ?? grant.featureId });
  const chooseMastery = (next: PetDraft) => setPet({ ...next, featureId: grant.featureId });
  const open = !!beastMastery(sheet)?.open;
  // Another window can take the picked mastery, close its choice or give the feature anew. The player then decides again.
  const outdated = (!!pet.featureId && pet.featureId !== grant.featureId) || lostMastery(grant, pet) || (!!pet.mastery && !open);
  const form = grant.warcraft ? pet.family && PET_FAMILIES[pet.family].form : grant.form;
  if (!form && !grant.warcraft) return <FormChoice grant={grant} openFeature={openFeature}>
    Choose the beast’s form first: Land, Sea or Sky. The choice belongs to Primal Companion, gained at Ranger level 3 in Build.
  </FormChoice>;
  const name = form ? BEASTS[form].name : "New beast";
  // TCE prints the damage of each form, so there is nothing to ask.
  const asks = !!form && !grant.printing && !onlyDamage(form);
  const damage = form && (onlyDamage(form) ?? damageChoices(form).find(([type]) => type === picked)?.[0]);
  const bound = isBound(context);
  const down = sheet.vitals.currentHp < 1;
  return <Entry title={name} meta="No cost">
    <p>{grant.warcraft ? "Choose its pet family and appearance." : "Choose what animal it looks like."} It appears in an empty space within 5 ft.</p>
    {grant.warcraft && <FamilyChoice grant={grant} value={pet} change={choosePet} />}
    {form && asks && <Pick<BeastDamage> label="Strike damage" choices={damageChoices(form)} value={picked} change={pick} />}
    {pet.family && open && <MasteryChoice grant={grant} family={pet.family} value={pet} change={chooseMastery} outdated={outdated} />}
    {outdated && <>
      <p role="alert">Your character has changed since you made this choice. Choose the weapon mastery again, or give up none.</p>
      <div className={styles.line}><Button size="sm" onClick={() => chooseMastery({ ...pet, mastery: open ? "none" : undefined })}>Give up none</Button></div>
    </>}
    {bound && <p className={styles.hint}>Summon it on your sheet after this encounter.</p>}
    {down && <p className={styles.hint}>You can summon it once you have at least 1 HP.</p>}
    <div className={styles.line}>
      <Button variant="primary" disabled={desk.locked || bound || down || !form || (asks && !damage) || outdated || !petReady(grant, pet)}
        onClick={() => !outdated && void desk.run({ type: "summon", ...(damage && !grant.printing && { damage }), ...petSelection(grant, pet) }, `${name} summoned.`)}>Summon</Button>
    </div>
  </Entry>;
}

interface BodyProps { desk: BeastDesk; grant: PrimalBeastGrant; beast: PrimalBeast; level: number; openFeature?: OpenFeature }

function Body({ desk, grant, beast, level, openFeature }: BodyProps) {
  const { sheet } = usePcSheetAdapter();
  const casting = primalBeastCasting(sheet, grant);
  const stats = primalBeastStats(beast.form, level, casting, activeSpecialization(grant, beast), grant.printing);
  const older = !!grant.printing;
  const training = revisedMaster(grant) ? !!grant.training : level >= 7;
  const fury = revisedMaster(grant) ? !!grant.fury : level >= 11;
  const share = revisedMaster(grant) ? !!grant.share : level >= 15;
  const family = petFamily(grant, beast);
  const hp = Math.min(beast.hp, stats.max);
  return <>
    <Entry title={family ? `${family.name} · ${stats.name}` : stats.name} meta={`AC ${stats.ac} · ${hp}/${stats.max} HP${beast.tempHp ? ` + ${beast.tempHp} temp` : ""}`}>
      <p>{stats.size} Beast · {stats.speed}</p>
      <p>Darkvision {stats.darkvision} ft. · Passive Perception 12 · Understands the languages you know</p>
      {hp ? <Health desk={desk} beast={beast} hp={hp} stats={stats} />
        : beast.returning ? <Returning desk={desk} beast={beast} name={stats.name} grant={grant} /> : <Fallen desk={desk} beast={beast} grant={grant} />}
      {sheet.vitals.currentHp < 1 && <OwnerDown desk={desk} beast={beast} />}
    </Entry>
    {!!hp && revisedMaster(grant) && <BeastActions desk={desk} beast={beast} grant={grant} />}
    {older ? <OlderStrike stats={stats} beast={beast} level={level} /> : <Strike stats={stats} beast={beast} training={training} fury={fury} />}
    <Specialization grant={grant} beast={beast} level={level} wis={casting.wis} locked={desk.locked} run={desk.run} />
    <Entry title="In combat">
      <p>It acts on your turn. It moves and uses its reaction on its own, and takes only the Dodge action unless you command it.</p>
      <p>Command any action with your Bonus Action, or give up one attack of your Attack action for its {older ? "Attack action" : "Strike"}.
        While you are Incapacitated it chooses its own actions.</p>
      {older && level >= 7 && <OlderTraining />}
      {!older && training && <p>Exceptional Training · When you command it with a Bonus Action, it can also Dash, Disengage, Dodge or Help as its Bonus Action.</p>}
      {share && <p>Share Spells · A spell you cast on yourself can also affect the beast within 30 ft.</p>}
    </Entry>
    <Entry title="Abilities">
      <p>{stats.abilities.map(row => `${row.ability.toUpperCase()} ${row.score} (${formatModifier(row.modifier)})`).join(" · ")}</p>
      <p>Checks and saves · {stats.abilities.map(row => `${row.ability.toUpperCase()} ${formatModifier(row.check)}`).join(" · ")}</p>
    </Entry>
    <Entry title="Replacing it">
      <p>You can summon a different beast when you finish a Long Rest. Choose it in the Long Rest window. The present one then vanishes.</p>
      {grant.warcraft ? <p>The Long Rest window also changes the weapon mastery you give up for the beast’s.</p> : !grant.form ? <FormChoice grant={grant} openFeature={openFeature}>Choose the next beast’s form in Build before that rest.</FormChoice>
        : grant.form !== beast.form && <p>Your saved form is now {BEASTS[grant.form].name}. It arrives with the next replacement.</p>}
    </Entry>
  </>;
}

function Strike({ stats, beast, training, fury }: { stats: Stats; beast: PrimalBeast; training: boolean; fury: boolean }) {
  const type = capitalized(beast.damage ?? "");
  return <Entry title="Beast’s Strike" meta={`${formatModifier(stats.attack)} to hit · 5 ft.`}>
    <p>1d{stats.strike.die} {formatModifier(stats.strike.bonus)} {type}{training && " or Force, your choice on each hit"}</p>
    <MasteryNote />
    {beast.form === "land" && <p>Charge · After moving 20 ft. straight at the target, a hit adds 1d6 of the same type and knocks a Large or smaller creature Prone.</p>}
    {beast.form === "sea" && <>
      <p>A hit also Grapples the target. Escape DC {stats.dc}.</p>
      <p>Amphibious · It breathes air and water.</p>
    </>}
    {beast.form === "sky" && <p>Flyby · Flying out of an enemy’s reach provokes no Opportunity Attacks.</p>}
    {fury && <p>Bestial Fury · It can Strike twice when you command its Strike. Its first hit each turn on a creature under your
      Hunter’s Mark adds Force damage equal to the mark’s bonus damage.</p>}
  </Entry>;
}

/** TCE's stat blocks, with the later features of the 2014 Beast Master. */
function OlderStrike({ stats, beast, level }: { stats: Stats; beast: PrimalBeast; level: number }) {
  const { strike } = stats;
  return <Entry title={strike.name} meta={`${formatModifier(stats.attack)} to hit · 5 ft.`}>
    <p>1d{strike.die} {formatModifier(strike.bonus)} {strike.damage}</p>
    {beast.form === "land" && <p>Charge · After moving 20 ft. straight at the target, a hit adds 1d6 slashing. A creature must also succeed on a DC {stats.dc} Strength save or be knocked Prone.</p>}
    {beast.form === "sea" && <>
      <p>A hit also Grapples the target. Escape DC {stats.dc}. Until that grapple ends, the beast can’t use this attack on another target.</p>
      <p>Amphibious · It breathes air and water.</p>
    </>}
    {beast.form === "sky" && <p>Flyby · Flying out of an enemy’s reach provokes no Opportunity Attacks.</p>}
    {level >= 11 && <p>Bestial Fury · It makes two attacks when you command it to take the Attack action.</p>}
  </Entry>;
}

export const OlderTraining = () => <p>Exceptional Training · On a turn when it doesn’t attack, you can use a Bonus Action to make it Dash, Disengage or Help.
  Its attacks count as magical against resistance and immunity.</p>;

export function Health({ desk, beast, hp, stats }: {
  desk: BeastDesk; beast: Pick<PrimalBeast, "stamp" | "tempHp" | "hitDiceSpent">; hp: number; stats: { max: number; dice: number; die: number };
}) {
  const [amount, setAmount] = useState<number>();
  const entered = fits(amount, 1, 100000);
  const { stamp } = beast;
  const change = async (type: "damage" | "heal" | "tempHp", describe: string) => {
    if (amount !== undefined && await desk.run({ type, stamp, amount }, describe)) setAmount(undefined);
  };
  return <>
    <NumberField label="Amount" min={0} max={100000} value={amount} change={setAmount} />
    <div className={styles.line}>
      <Button size="sm" disabled={desk.locked || !entered || !hp} onClick={() => void change("damage", `The beast took ${amount} damage.`)}>Damage</Button>
      <Button size="sm" disabled={desk.locked || !entered || hp >= stats.max} onClick={() => void change("heal", `The beast regained up to ${amount} HP.`)}>Heal</Button>
      <Button size="sm" disabled={desk.locked || !hp || !(entered || amount === 0 && beast.tempHp)}
        onClick={() => void change("tempHp", `The beast now has ${amount} temporary HP.`)}>{beast.tempHp ? "Replace temporary HP" : "Set temporary HP"}</Button>
    </div>
    <p className={styles.hint}>{!stats.dice ? "Its stat block gives no Hit Dice." : <>Hit Dice · {Math.max(0, stats.dice - (beast.hitDiceSpent ?? 0))} of {stats.dice} d{stats.die} left. Spend them in the Short Rest window.</>}</p>
  </>;
}

function Fallen({ desk, beast, grant }: { desk: BeastDesk; beast: PrimalBeast; grant: PrimalBeastGrant }) {
  const { sheet, context, beastBoard } = usePcSheetAdapter();
  const board = revisedMaster(grant) && beastBoard;
  const older = !!grant.printing;
  const blocked = board && (board.locked || !board.own || rangerUnable(sheet) || !ownerTurn(sheet, beast.turn).action);
  const [poolId, choose] = useState<PcPoolId>();
  const [within, confirm] = useState(false);
  const slots = revivalSlots(sheet.calculated.pools).filter(pool => pool.current > 0);
  const slot = slots.find(pool => pool.id === poolId);
  if (isBound(context) && !board) return <p>The beast has fallen. Revive it on your sheet after this encounter, within an hour of its death.</p>;
  return <>
    <p>The beast has fallen. Take {older ? "an" : "a Magic"} action to touch it within an hour of its death and spend any spell slot. It returns after 1 minute with full HP.</p>
    {blocked && <p>Wait until you can take a Magic action on your turn.</p>}
    <Check checked={within} change={confirm}>I can touch it, and it died within the last hour</Check>
    <Pick<PcPoolId> label="Spend a spell slot" value={poolId} change={choose}
      choices={slots.map(pool => [pool.id, `${pool.kind === "pact" ? "Pact " : ""}Level ${pool.slotLevel} · ${pool.current} of ${pool.capacity} left`])} />
    <div className={styles.line}>
      <Button variant="primary" disabled={desk.locked || blocked || !within || !slot}
        onClick={() => slot && void desk.run({ type: "revive", stamp: beast.stamp, poolId: slot.id, withinHour: true }, "Slot spent. The beast returns after 1 minute.")}>
        Spend the slot
      </Button>
    </div>
  </>;
}

function Returning({ desk, beast, name, grant }: { desk: BeastDesk; beast: PrimalBeast; name: string; grant: PrimalBeastGrant }) {
  const { context, beastBoard } = usePcSheetAdapter();
  const board = revisedMaster(grant) && beastBoard;
  const bound = isBound(context) && !board;
  const waiting = board && beast.returnRound !== undefined &&
    (board.round < beast.returnRound || board.round === beast.returnRound && !board.own);
  return <>
    <p>The slot is spent. The beast returns with full HP 1 minute after your touch.</p>
    {waiting && <p>Ready on your turn in round {beast.returnRound}.</p>}
    {bound && <p className={styles.hint}>Bring it back on your sheet after this encounter.</p>}
    <div className={styles.line}>
      <Button variant="primary" disabled={desk.locked || bound || waiting || !!(board && board.locked)}
        onClick={() => void desk.run({ type: "return", stamp: beast.stamp, minutePassed: true }, `${name} has returned with full HP.`)}>1 minute has passed</Button>
    </div>
  </>;
}

/** Being down changes nothing. Only the table knows when the Ranger has died. */
export function OwnerDown({ desk, beast }: { desk: BeastDesk; beast: Pick<PrimalBeast, "stamp"> }) {
  const [asking, ask] = useState(false);
  return <>
    <p>You are at 0 HP. The beast stays while you live and vanishes if you die.</p>
    <div className={styles.line}><Button size="sm" disabled={desk.locked} onClick={() => ask(true)}>My Ranger died</Button></div>
    {asking && <ConfirmDialog isOpen danger title="My Ranger died" message="The beast vanishes. This can’t be undone." confirmLabel="The beast vanishes"
      onCancel={() => ask(false)} onConfirm={() => { ask(false); void desk.run({ type: "ownerDied", stamp: beast.stamp }, "The beast vanished with its Ranger."); }} />}
  </>;
}

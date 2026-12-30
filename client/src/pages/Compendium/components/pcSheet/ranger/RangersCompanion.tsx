import { useRef, useState } from "react";
import type { BondedBeast, CompanionBeastChoice } from "shared/DTO/pcSheets/ranger.js";
import { bondedAttack, bondedMax, bondedStats } from "shared/domain/encounters/dnd5e/pcBondedBeast.js";
import { bondedCompanion } from "shared/domain/encounters/dnd5e/pcRangerBeast.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { RichText } from "../../RichText/RichText.js";
import { isBound, usePcSheetAdapter } from "../adapter.js";
import { Check, Entry, Pick } from "../artificer/Controls.js";
import { movement, rating } from "../druid/BeastChoices.js";
import { formatModifier } from "../play/AbilitiesAndSkills.js";
import { BondActions } from "./BeastActions.js";
import { Health, OlderTraining, useBeastDesk, type BeastDesk } from "./PrimalCompanion.js";
import styles from "../artificer/Workshop.module.css";
import play from "./PrimalCompanion.module.css";

const TITLE = "Ranger’s Companion";
/** An attack whose numbers can’t be read safely is shown as printed. */
const ATTACK = /\bto hit\b|\battack roll\b/i;
type Companion = NonNullable<ReturnType<typeof bondedCompanion>>;

function summary({ beast, level }: Companion) {
  if (!beast) return "none yet";
  const max = bondedMax(beast, level);
  return beast.hp ? `${Math.min(beast.hp, max)}/${max} HP` : "0 HP";
}

/** The existing beast that a 2014 Beast Master bonded with, kept as it was at the bond. It is never a piece on the board. */
export function RangersCompanion() {
  const { sheet, inGrave } = usePcSheetAdapter();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const companion = bondedCompanion(sheet);
  if (!companion || inGrave) return null;
  return <>
    <div className={play.open}>
      <Button ref={trigger} size="sm" aria-haspopup="dialog" onClick={() => setOpen(true)}>{TITLE} · {summary(companion)}</Button>
    </div>
    {open && <Dialog isOpen onClose={() => setOpen(false)} title={TITLE} className={styles.dialog} returnFocusRef={trigger}>
      <Panel companion={companion} />
    </Dialog>}
  </>;
}

function Panel({ companion }: { companion: Companion }) {
  const { desk, notes } = useBeastDesk();
  const { grant, beast, level } = companion;
  return <div className={styles.workshop}>
    {notes}
    {beast ? <Body key={beast.stamp} desk={desk} grant={grant} beast={beast} level={level} /> : <Bond desk={desk} />}
  </div>;
}

const choiceLabel = ({ name, size, cr, source }: CompanionBeastChoice) => `${name} · ${size} · CR ${rating(cr)} · ${source}`;

/** The first bond, or the next one after a death. */
function Bond({ desk, dead }: { desk: BeastDesk; dead?: BondedBeast }) {
  const { sheet, context } = usePcSheetAdapter();
  const [query, setQuery] = useState("");
  const [picked, pick] = useState<number>();
  const [spent, confirm] = useState(false);
  const choices = sheet.companionBeasts ?? [];
  const found = choices.filter(beast => choiceLabel(beast).toLowerCase().includes(query.trim().toLowerCase()));
  // A hidden or filtered beast is not bonded with by accident.
  const chosen = found.find(({ id }) => id === picked);
  const bound = isBound(context);
  const down = sheet.vitals.currentHp < 1;
  return <Entry title={dead ? "Bond with another beast" : "Choose your beast"} meta={dead ? "8 hours" : undefined}>
    <p>{dead ? "If your companion died, you can spend 8 hours bonding with another beast that isn’t hostile to you."
      : "It is an existing Beast, Medium or smaller, with a Challenge Rating of ¼ or lower."}</p>
    {choices.length > 6 && <label className={styles.input}>Filter beasts
      <input type="search" value={query} onChange={event => setQuery(event.target.value)} />
    </label>}
    <Pick label="Beast" value={chosen?.id} change={pick} choices={found.map(beast => [beast.id, choiceLabel(beast)])} />
    {chosen && <p>AC {chosen.ac} · {chosen.hp} HP · {movement(chosen.speeds)}, before your bonuses</p>}
    {!choices.length && <p className={styles.hint}>No fitting Beast is visible in this campaign. Ask your GM to import or reveal one.</p>}
    {dead && <Check checked={spent} change={confirm}>It died, and I spent 8 hours bonding with the new beast</Check>}
    {bound && <p className={styles.hint}>Bond with it on your sheet after this encounter.</p>}
    {down && <p className={styles.hint}>You can bond once you have at least 1 HP.</p>}
    <div className={styles.line}>
      <Button variant="primary" disabled={desk.locked || bound || down || !chosen || (!!dead && !spent)}
        onClick={() => chosen && void desk.run({ type: "bond", beastId: chosen.id, ...(dead && { stamp: dead.stamp, hoursSpent: true as const }) },
          `${chosen.name} is now your companion.`)}>Bond</Button>
    </div>
  </Entry>;
}

function Body({ desk, grant, beast: bonded, level }: { desk: BeastDesk; grant: Companion["grant"]; beast: BondedBeast; level: number }) {
  const { sheet } = usePcSheetAdapter();
  const { beast } = bonded;
  const proficiency = sheet.calculated.proficiency;
  const stats = bondedStats(bonded, level, proficiency);
  const hp = Math.min(bonded.hp, stats.max);
  const bonuses = (values: typeof stats.saves) => values.map(({ key, bonus }) => `${key} ${bonus}`).join(" · ");
  const damage = (values: typeof beast.resistances = []) => values.map(({ damageType, conditionNote }) => [damageType, conditionNote].filter(Boolean).join(" "));
  const defenses = ([["Resistances", damage(beast.resistances)], ["Immunities", damage(beast.immunities)], ["Vulnerabilities", damage(beast.vulnerabilities)],
    ["Condition immunities", beast.conditionImmunities?.map(({ conditionName }) => conditionName) ?? []]] as const).filter(([, values]) => values.length);
  return <>
    <Entry title={beast.name} meta={`AC ${stats.ac} · ${hp}/${stats.max} HP${bonded.tempHp ? ` + ${bonded.tempHp} temp` : ""}`}>
      <p>{beast.size} Beast · CR {rating(beast.cr)} · {movement(beast.speeds)}</p>
      {!hp && <p>Your companion is at 0 HP. Your table decides whether it died. Heal it here if it still lives.</p>}
      <Health desk={desk} beast={bonded} hp={hp} stats={stats} />
    </Entry>
    {!hp && <Bond desk={desk} dead={bonded} />}
    {!!hp && <BondActions desk={desk} grant={grant} beast={bonded} multiattack={stats.multiattack} />}
    <Entry title="Attacks and actions">
      {beast.actions?.map((action, i) => {
        const attack = bondedAttack(action, proficiency);
        return <div key={i}>
          <p><b>{action.name}.</b> {attack && `${attack.bonus} to hit · ${attack.damage} on a hit, with your bonus`}</p>
          {attack ? <details><summary>Printed text, without your bonus</summary><p><RichText inline text={action.description} /></p></details>
            : <p><RichText inline text={action.description} /></p>}
          {!attack && ATTACK.test(action.description) && <p>Add your {formatModifier(proficiency)} to this attack’s roll and damage.</p>}
        </div>;
      })}
      {grant.fury && <p>Bestial Fury · When you command its Attack action, it makes two attacks{stats.multiattack && ", or takes its own Multiattack"}.</p>}
      {!grant.fury && stats.multiattack && <p>It can’t use its Multiattack on your command before Ranger level 11.</p>}
    </Entry>
    <Entry title="In combat">
      <p>It acts on your turn. You can command where it moves at no cost. Use your action to command it to Attack, Dash, Disengage or Help.
        Without a command it takes the Dodge action. It uses its reactions on its own.</p>
      {sheet.calculated.attacksPerAction > 1 && <p>Extra Attack · When you command it to Attack, you can make one weapon attack yourself.</p>}
      <p>While you are Incapacitated or absent, it acts on its own to protect you and itself.</p>
      {grant.training && <OlderTraining />}
      {grant.share && <p>Share Spells · A spell you cast on yourself can also affect the beast within 30 ft.</p>}
    </Entry>
    <Entry title="Abilities">
      <p>{Object.entries(beast.abilityScores).map(([key, score]) => `${key.toUpperCase()} ${score} (${formatModifier(Math.floor((score - 10) / 2))})`).join(" · ")}</p>
      {!!stats.saves.length && <p>Saves · {bonuses(stats.saves)}</p>}
      {!!stats.skills.length && <p>Skills · {bonuses(stats.skills)}</p>}
      <p>{[...beast.senses ?? [], `Passive Perception ${stats.passivePerception}`].join(" · ")}</p>
      {defenses.map(([label, values]) => <p key={label}>{label} · {values.join(", ")}</p>)}
      {beast.traits?.map((trait, i) => <p key={i}><b>{trait.name}.</b> <RichText inline text={trait.description} /></p>)}
    </Entry>
    <Entry title="Replacing it"><p>Only its death lets you bond with another beast. That takes 8 hours.</p></Entry>
  </>;
}

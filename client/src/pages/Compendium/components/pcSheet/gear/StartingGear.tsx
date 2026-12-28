import { useId, useRef, useState, type RefObject } from "react";
import type { PcStartingChoices, PcStartingPackage } from "shared/DTO/pcSheets/startingGear.js";
import type { PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import { startingAward } from "shared/domain/encounters/dnd5e/startingGear/award.js";
import {
  canTakeTrinket, coinLabel, goldAlternative, hasStartingPackage, itemLabel, startingBundle, startingOrigin, startingOwner, startingParts,
  type StartingBundle, type StartingOwner,
} from "shared/domain/encounters/dnd5e/startingGear/packages.js";
import { trinketName } from "shared/domain/encounters/dnd5e/startingGear/trinkets.js";
import { Button } from "src/components/Button/Button.js";
import { ConfirmDialog } from "src/components/ConfirmDialog/ConfirmDialog.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { canRun, usePcSheetAdapter } from "../adapter.js";
import { usePcCatalogAdapter } from "../catalogAdapter.js";
import { CommandNote } from "../CommandNote.js";
import { useCommand } from "../useCommand.js";
import styles from "./StartingGear.module.css";

const packageName = { firstClass: "First class", background: "Background" };
const receiptLabels = { equipment: "Equipment received", gold: "Gold received", manual: "Already handled" };
const contents = (bundle: StartingBundle) => [...bundle.items.map(itemLabel), coinLabel(bundle.coins)].filter(Boolean).join(", ");

/** Keep the original, authored pack lines for older suggestions. Current packages show the actual award. */
export function equipmentPreview(owner: StartingOwner) {
  const gold = goldAlternative(owner);
  if (!gold) return;
  const gear = startingBundle(owner, "equipment");
  const equipment = [contents(gear), ...gear.questions.map(row => row.label), gear.blocked].filter(Boolean).join(" · ");
  return [`A: ${equipment}`, `B: ${coinLabel(gold)}`];
}

function PackageChoice({ owner, pick, update }: {
  owner: StartingOwner; pick?: PcStartingPackage; update: (pick?: PcStartingPackage) => void;
}) {
  const { option } = owner;
  const name = useId();
  const gold = goldAlternative(owner);
  const gear = startingBundle(owner, "equipment", pick?.answers);
  // The 2024 Fighter prints three whole packages and no plain gold alternative: each is a choice of its own.
  const packages = !gold && option.edition === "2024" ? gear.questions.find(row => row.key === "pack-0") : undefined;
  const questions = gear.questions.filter(row => row !== packages);
  const selected = pick?.choice ?? "later";
  const offer = (choice: PcStartingPackage["choice"] | "later", label: string) => (
    <label className={styles.option}>
      <input type="radio" name={name} checked={selected === choice}
        onChange={() => update(choice === "later" ? undefined : { choice, answers: [], optionId: option.id, revision: option.revision ?? 0 })} />
      {label}
    </label>
  );
  return (
    <fieldset className={styles.group}>
      <legend>{packageName[owner.part]} · {option.name}</legend>
      <div className={packages ? styles.packages : styles.choices}>
        {packages ? packages.values.map(row => (
          <label key={row.key} className={styles.option}>
            <input type="radio" name={name} checked={selected === "equipment" && packages.selected === row.key}
              onChange={() => update({ choice: "equipment", answers: [{ key: packages.key, value: row.key }], optionId: option.id, revision: option.revision ?? 0 })} />
            <span>{row.key} · {row.label}</span>
          </label>
        )) : offer("equipment", "Equipment")}
        {gold && offer("gold", coinLabel(gold))}
        {offer("manual", "Already handled")}
        {offer("later", "Later")}
      </div>
      {(selected === "later" || selected === "equipment") && (!packages || questions.length > 0) && (
        <div className={styles.newItems}>
          <p>{contents(gear)}{gear.questions.some(row => !row.selected) && " · Includes a choice"}</p>
          {gear.blocked && <p className={styles.help}>{gear.blocked}</p>}
          {pick?.choice === "equipment" && questions.map(question => (
            <label key={question.key} className={styles.field}>
              {question.label}
              <select value={question.selected ?? ""} onChange={event => {
                const answer = { key: question.key, value: event.target.value };
                const answers = [...pick.answers.filter(row => row.key !== question.key), answer];
                // A changed package can remove a question that belonged to the previous branch.
                const current = startingBundle(owner, "equipment", answers);
                update({ ...pick, answers: current.questions.flatMap(row => row.selected ? [{ key: row.key, value: row.selected }] : []) });
              }}>
                <option value="" disabled>Choose one</option>
                {question.values.map(row => <option key={row.key} value={row.key}>{row.label}</option>)}
              </select>
            </label>
          ))}
        </div>
      )}
    </fieldset>
  );
}

function TrinketChoice({ trinket, update }: { trinket?: PcStartingChoices["trinket"]; update: (value?: PcStartingChoices["trinket"]) => void }) {
  const name = useId();
  const roll = trinket && "roll" in trinket ? trinket.roll : undefined;
  return (
    <fieldset className={styles.group}>
      <legend>Free trinket · optional</legend>
      <div className={styles.choices}>
        <label className={styles.option}>
          <input type="radio" name={name} checked={roll !== undefined} onChange={() => update({ roll: 0 })} />
          Record a d100 roll
        </label>
        <label className={styles.option}>
          <input type="radio" name={name} checked={!!trinket && "manual" in trinket} onChange={() => update({ manual: true })} />
          Already handled
        </label>
        <label className={styles.option}>
          <input type="radio" name={name} checked={!trinket} onChange={() => update()} />
          Later
        </label>
      </div>
      {roll !== undefined && <div className={styles.newItems}>
        <label className={styles.field}>d100 result · enter 100 for 00
          <input type="number" min={1} max={100} step={1} inputMode="numeric" value={roll || ""}
            onChange={event => update({ roll: event.target.valueAsNumber || 0 })} />
        </label>
        <p role="status">{trinketName(roll) ?? "Roll once using the Player’s Handbook trinket table."}</p>
      </div>}
    </fieldset>
  );
}

type Review = { command: Extract<PcSheetCommand, { kind: "startingGear" }>; lines: string[] };

function StartingForm({ close }: { close: () => void }) {
  const { sheet } = usePcSheetAdapter();
  const catalog = usePcCatalogAdapter();
  const command = useCommand();
  const [picks, setPicks] = useState<PcStartingChoices>({});
  const [review, setReview] = useState<Review>();
  const ids = startingParts.flatMap(part => sheet.play.startingGear?.[part] ? [] : startingOrigin(sheet, part)?.catalogId ?? []);
  const read = catalog?.useDetails(ids);
  const owners = startingParts.flatMap(part => startingOwner(sheet, part, read?.options.get(startingOrigin(sheet, part)?.catalogId ?? -1)) ?? []);
  const choices: PcStartingChoices = {};
  const lines: string[] = [];
  for (const owner of owners) {
    const pick = picks[owner.part];
    if (pick && pick.optionId === owner.option.id && pick.revision === (owner.option.revision ?? 0)) {
      choices[owner.part] = pick;
      const award = startingBundle(owner, pick.choice, pick.answers);
      lines.push(`${owner.option.name} · ${contents(award) || "Already handled"}`);
    }
  }
  if (canTakeTrinket(sheet) && picks.trinket) {
    choices.trinket = picks.trinket;
    lines.push(`Trinket · ${"manual" in picks.trinket ? "Already handled" : trinketName(picks.trinket.roll) ?? "Choose a roll"}`);
  }
  const award = startingAward(sheet, choices, read?.options ?? new Map());
  const send = async (asked: Review) => {
    setReview(undefined);
    const result = await command.submit(asked.command, { describe: () => "Starting gear recorded." });
    if (result?.kind === "ok") close();
    else if (result?.kind === "conflict") read?.refresh();
  };
  return (
    <div className={styles.content}>
      <p>Record each package once. Choose Already handled for anything you entered by hand.
        {" "}If you decide later, return to Gear before you reach level 2.</p>
      {(sheet.inventory.items.length > 0 || sheet.calculated.copperValue > 0) && (
        <p className={styles.notice}>Your current items and coins will stay. New items and money are added to them.</p>
      )}
      {startingParts.map(part => {
        const receipt = sheet.play.startingGear?.[part];
        return receipt && <p key={part} className={styles.help}>{packageName[part]} · {receiptLabels[receipt]}</p>;
      })}
      {read?.loading && <p role="status">Reading starting equipment…</p>}
      {!!read?.failed.size && <p role="alert">A package is unavailable. <Button size="sm" onClick={read.refresh}>Retry</Button></p>}
      {owners.map(owner => <PackageChoice key={owner.option.id} owner={owner} pick={choices[owner.part]}
        update={pick => setPicks(current => ({ ...current, [owner.part]: pick }))} />)}
      {canTakeTrinket(sheet) && <TrinketChoice trinket={choices.trinket} update={trinket => setPicks(current => ({ ...current, trinket }))} />}
      {award.ok ? <p role="status">
        {contents(award.bundle) ? `Add to Gear · ${contents(award.bundle)}` : "Record the handled packages without adding anything."}
      </p> : !!lines.length && <p role="status">{award.issue.message}</p>}
      <p className={styles.help}>Items without a visible catalog printing are kept by name. Changing your class or background later keeps these choices.</p>
      <CommandNote command={command} />
      <div className={styles.actions}>
        <Button variant="ghost" disabled={command.pending} onClick={close}>Decide later</Button>
        <Button disabled={!award.ok || command.locked || read?.loading} loading={command.pending}
          onClick={() => setReview({ command: { kind: "startingGear", choices, expected: sheet.revisions }, lines })}>Review choices</Button>
      </div>
      {review && <ConfirmDialog isOpen title="Record starting gear?"
        message={<span className={styles.newItems}>{review.lines.map((line, i) => <span key={i}>{line}</span>)}
          <span>These choices will be marked complete. You can edit the items in Gear.</span></span>}
        confirmLabel="Confirm starting gear" onCancel={() => setReview(undefined)}
        onConfirm={() => { if (!command.locked) void send(review); }} />}
    </div>
  );
}

function startingAvailable(sheet: PcSheet) {
  if (sheet.calculated.level > 1) return false;
  return canTakeTrinket(sheet) || startingParts.some(part => {
    const origin = startingOrigin(sheet, part);
    return !sheet.play.startingGear?.[part] && origin?.catalogId !== undefined
      && (part === "background" || hasStartingPackage(origin.name, origin.book));
  });
}

function StartingDialog({ close, trigger }: { close: () => void; trigger?: RefObject<HTMLButtonElement | null> }) {
  return (
    <Dialog isOpen title="Starting gear" className={styles.dialog} onClose={close} returnFocusRef={trigger}>
      <StartingForm close={close} />
    </Dialog>
  );
}

/** Only a first level taken while Build is open offers the dialog. Opening Gear never records a choice. */
export function StartingGear({ afterFirstLevel = false }: { afterFirstLevel?: boolean }) {
  const { sheet, context, inGrave } = usePcSheetAdapter();
  const [startedEmpty] = useState(() => sheet.build.classes.length === 0);
  const [open, setOpen] = useState(afterFirstLevel && startedEmpty);
  const trigger = useRef<HTMLButtonElement>(null);
  if (inGrave || !canRun(context, "startingGear") || !startingAvailable(sheet)) return null;
  if (afterFirstLevel) {
    const origin = startingOrigin(sheet, "firstClass");
    if (!startedEmpty || !origin || !hasStartingPackage(origin.name, origin.book) || sheet.play.startingGear?.firstClass) return null;
  }
  return (
    <>
      {!afterFirstLevel && <Button ref={trigger} size="sm" variant="secondary" aria-haspopup="dialog"
        onClick={() => setOpen(true)}>Choose starting gear</Button>}
      {open && <StartingDialog close={() => setOpen(false)} trigger={afterFirstLevel ? undefined : trigger} />}
    </>
  );
}

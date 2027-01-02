import { createContext, useContext, useId } from "react";
import type { PcCatalogChoice } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcClassId } from "shared/DTO/pcSheets/types.js";
import { isPcExchangeableSpell } from "shared/domain/encounters/dnd5e/pcAcquire/casting.js";
import { isPcMasteryChoice } from "shared/domain/encounters/dnd5e/pcMastery.js";
import { Button } from "../../../../../components/Button/Button.js";
import { usePcSheetAdapter } from "../adapter.js";
import type { AnsweredChoice, StopKey } from "./buildStatus.js";
import styles from "./stopLines.module.css";

// A choice's exchange line promises that a pick can be replaced. An answer is changed where it was given
// (design §5), so these name the picks held from earlier stops and go there. Nothing counts the exchanges.

/** The exchange lines the stop's decisions carry, so the foot of the stop does not repeat them. */
export const PromisedContext = createContext<readonly string[]>([]);

/** The Build view's answered choices, and the way to the stop that holds one. */
export const BuildPicksContext = createContext<{ answered: readonly AnsweredChoice[]; go: (stop: StopKey, decision: string) => void } | null>(null);

/** The stop on screen: its character level, the class taking it, and why it cannot be left. */
export const StopPicksContext = createContext<{ level: number; classId?: PcClassId; locked?: boolean } | null>(null);

/** The exchange lines that hold for the character: a line of an optional rule, for a holder of its feature only. */
function replaceLines(choice: PcCatalogChoice | undefined, build: PcBuild, classId: PcClassId | undefined): string[] {
  return (choice?.allowances ?? []).filter(({ text, feature }) => /\breplace\b/.test(text)
    && (feature === undefined || build.features.some(held => held.source.name === feature && (classId === undefined || held.classId === classId))))
    .map(line => line.text);
}

const levelOf = (stop: StopKey) => stop === "origin" ? 0 : Number(stop.slice("level:".length));

/** The answers given before this stop that a stop can change in place: those a finished stop draws with a chooser. */
function earlier(answered: readonly AnsweredChoice[], level: number) {
  return answered.filter(({ choice, stop, values }) => choice && values.length > 0 && levelOf(stop) < level
    && (choice.kind === "feat" || choice.kind === "optionalFeature" || choice.kind === "catalog" || isPcMasteryChoice(choice)
      // Origin shows its spell picks without a chooser.
      || (isPcExchangeableSpell(choice) && stop !== "origin")));
}

function PickRows({ picks, locked, go }: { picks: readonly AnsweredChoice[]; locked?: boolean; go: (stop: StopKey, decision: string) => void }) {
  return (
    <>
      <ul className={styles.heldPicks}>
        {picks.map(({ key, stop, values }) => {
          const where = stop === "origin" ? "Origin" : `level ${levelOf(stop)}`;
          return (
            <li key={key} className={styles.heldPick}>
              <span>{values.join(", ")}</span>
              <Button size="sm" variant="ghost" disabled={locked} aria-label={`Change ${values.join(", ")} at ${where}`} onClick={() => go(stop, key)}>
                Change at {where}
              </Button>
            </li>
          );
        })}
      </ul>
      {locked && <p className={styles.muted}>Save or clear your answers here first.</p>}
    </>
  );
}

/** Over the chooser of a decision that says a known pick can be replaced: the picks of that kind held from earlier stops. */
export function HeldPicks({ choice, classId }: { choice: PcCatalogChoice; classId?: PcClassId }) {
  const view = useContext(BuildPicksContext);
  const stop = useContext(StopPicksContext);
  const { sheet } = usePcSheetAdapter();
  const heading = useId();
  if (!view || !stop) return null;
  // Two classes can print one line ("of your class"): a class's picks are replaced under that class's decisions only.
  const owner = classId ?? stop.classId;
  const lines = replaceLines(choice, sheet.build, owner);
  const picks = earlier(view.answered, stop.level).filter(answer => (answer.classId === undefined || answer.classId === owner)
    && replaceLines(answer.choice, sheet.build, owner).some(line => lines.includes(line)));
  if (picks.length === 0) return null;
  return (
    <section className={styles.held} aria-labelledby={heading}>
      <h5 id={heading} className={styles.heldHeading}>Replace one you know</h5>
      <PickRows picks={picks} locked={stop.locked} go={view.go} />
    </section>
  );
}

/**
 * A line that holds at a level: "When you gain a Fighter level, …" names a class, "When you gain a level, …" none. A named
 * one means the class that holds the pick, whatever its name: a Warrior's borrowed Rune Knight still says Fighter.
 */
const AT_LEVEL = /^When you gain (?:a|an) (?:([^,]+?) )?level\b/;

/**
 * Under a stop's decisions: what the line lets the player replace at any level of the stop's class, which no decision
 * of the stop asks about (a Fighting Style). A line a decision on screen carries is left to that decision.
 */
export function ClassPicks() {
  const view = useContext(BuildPicksContext);
  const stop = useContext(StopPicksContext);
  const promised = useContext(PromisedContext);
  const { sheet } = usePcSheetAdapter();
  const heading = useId();
  if (!view || !stop) return null;
  const byLine = new Map<string, AnsweredChoice[]>();
  for (const answer of earlier(view.answered, stop.level)) {
    for (const line of replaceLines(answer.choice, sheet.build, stop.classId)) {
      const match = AT_LEVEL.exec(line);
      if (!match || promised.includes(line) || (match[1] !== undefined && answer.classId !== stop.classId)) continue;
      byLine.set(line, [...byLine.get(line) ?? [], answer]);
    }
  }
  if (byLine.size === 0) return null;
  return (
    <section className={styles.held} aria-labelledby={heading}>
      <h5 id={heading} className={styles.heldHeading}>You can also replace</h5>
      {[...byLine].map(([line, picks]) => (
        <div key={line} className={styles.heldLine}>
          <p className={styles.muted}>{line}</p>
          <PickRows picks={picks} locked={stop.locked} go={view.go} />
        </div>
      ))}
    </section>
  );
}

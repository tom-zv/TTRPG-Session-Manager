import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { parseAmount } from "./amount.js";

export type VitalsAction = "heal" | "setTempHp" | "correctTempHp" | "setCurrentHp";
export type Vitals = Pick<DnD5eEntity, "currentHp" | "maxHp" | "tempHp">;

/** What was decided for one recipient, and the balance it was decided on. */
export type VitalsChoice = { at: string; use?: boolean; reviewed?: true };
export type VitalsChoices = Record<number, VitalsChoice>;

export const vitalsOf = ({ currentHp, maxHp, tempHp }: Vitals): Vitals => ({ currentHp, maxHp, tempHp });
export const vitalsKey = ({ currentHp, maxHp, tempHp }: Vitals) => `${currentHp}/${maxHp}+${tempHp}`;
export const isTempAction = (action: string) => action === "setTempHp" || action === "correctTempHp";
/** An exact value describes the board it was read on, so any later change in play asks for it again. */
export const isExactAction = (action: string) => action === "correctTempHp" || action === "setCurrentHp";

/** Consent to lower, clear or cross zero holds for the balance shown. Keeping one never needs it. */
export const hasLapsed = (choice: VitalsChoice, now: Vitals) => (!!choice.use || !!choice.reviewed) && choice.at !== vitalsKey(now);

export type VitalsRow = ReturnType<typeof planVitals>["rows"][number];

/**
 * What an amount would do to each recipient on the board as it is now. A grant keeps a higher balance unless it
 * was replaced by name, and a clear typed before a balance moved keeps that balance too.
 */
export function planVitals(action: VitalsAction, input: string, recipients: DnD5eEntity[],
  { choices = {}, typed }: { choices?: VitalsChoices; typed?: Map<number, Vitals> }) {
  const amount = parseAmount(input, action !== "heal");
  const temp = isTempAction(action);
  const many = recipients.length > 1;
  const rows = recipients.map(member => {
    const id = member.instanceId;
    const key = vitalsKey(member);
    const old = temp ? member.tempHp : member.currentHp;
    const offered = amount === null ? old : action === "heal" ? Math.min(member.maxHp, old + amount) : amount;
    const seen = typed?.get(id);
    const moved = !seen || vitalsKey(seen) !== key;
    const protect = temp && offered < old && (offered > 0 ? action === "setTempHp" || many : action === "setTempHp" && moved);
    const choice = choices[id];
    const use = choice?.use === false || (choice?.use && choice.at === key) ? choice.use : !protect;
    const after = use ? offered : old;
    const raises = action === "setCurrentHp" && after > member.maxHp;
    const crosses = action === "setCurrentHp" && (old === 0) !== (after === 0);
    const risky = raises || crosses || (temp && many && amount === 0 && after < old);
    return {
      member, id, key, old, offered, after, use, protect, raises, crosses, risky,
      reviewed: !!choice?.reviewed && choice.at === key,
      over: action === "heal" && amount !== null && use ? amount - (after - old) : 0,
      /** Healing at full HP is still sent and counted as overhealing. Anything else has to change a number. */
      sent: amount !== null && use && (action === "heal" || after !== old),
      /** Whoever was left out can always be let in again, also as the only one left. */
      canSkip: amount !== null && action !== "setCurrentHp" && (choice?.use === false || (many || protect) && offered !== old),
    };
  });
  const sent = rows.filter(row => row.sent);
  return { amount, rows, sent, risky: sent.filter(row => row.risky), confirmed: sent.every(row => !row.risky || row.reviewed) };
}

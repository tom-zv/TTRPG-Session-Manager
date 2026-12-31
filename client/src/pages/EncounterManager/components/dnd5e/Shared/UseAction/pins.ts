import type { UseResult, UseRules } from "shared/domain/dnd5e/useRules.js";
import type { HeldConcentration } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { EffectPick, UseOutcome, UsePayment } from "shared/domain/encounters/dnd5e/useAction/types.js";
import type { RulingBasis } from "./rulings.js";
import type { ActionDraft, Answers, Pins, RowDraft } from "./useDraft.js";

/** What the form shows at this moment. */
interface Shown {
  rules: UseRules;
  payment: UsePayment;
  castLevel: number;
  record: Pins["record"];
  /** Null for none, undefined where the use takes no concentration. */
  replaces: HeldConcentration | null | undefined;
  boardAnswer: (row: RowDraft) => UseOutcome | undefined;
  endsFor: (target: number, result: UseResult) => EffectPick[];
  basis: RulingBasis;
  from: Answers;
}

/**
 * The draft with everything it was filled in on. From the moment it is shown it keeps the payment, the effects it ends and the
 * rest as they were shown, so that nothing the board does later can put something else in their place.
 */
export function pinned(use: ActionDraft, { rules, payment, castLevel, record, replaces, boardAnswer, endsFor, basis, from }: Shown): ActionDraft {
  const pins: Pins = { record: use.pins ? use.pins.record : record, castLevel: use.pins?.castLevel ?? castLevel,
    replaces: use.pins?.replaces === undefined ? replaces : use.pins.replaces };
  const rows = use.rows.map((row): RowDraft => {
    const { results } = rules.steps[row.step];
    const known = row.outcome ? undefined : row.known ?? boardAnswer(row);
    const own = results.flatMap((result, at) => result.kind === "end" && !result.own && !row.results?.[at]?.ends
      ? [[at, { ...row.results?.[at], ends: endsFor(row.target, result) }] as const] : []);
    const on = basis.rows[from.rowDrafts.indexOf(row)];
    return { ...row, known, ...(own.length && { results: { ...row.results, ...Object.fromEntries(own) } }),
      ...(row.ruling && row.ruling.on === undefined && { ruling: { ...row.ruling, on } }) };
  });
  const added = use.added.map((group, index) => group.rulings ? { ...group, rulings: Object.fromEntries(Object.entries(group.rulings).map(([target, ruling]) =>
    [target, { ...ruling, on: ruling.on ?? basis.added[from.addedFrom.findIndex(entry => entry.group === index && entry.target === Number(target))] }])) } : group);
  return { ...use, payment: use.pins?.castLevel === undefined ? payment : use.payment, pins, rows, added };
}

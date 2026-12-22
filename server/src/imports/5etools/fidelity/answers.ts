/**
 * Known answers: facts read from the printed books, and the judged item effects. Each row is settled,
 * a known loss, a limit, disputed or left for manual reading.
 */
import { asRecord, records, str, type Conversion, type Kind } from "./corpus.js";
import { digest, groupBy } from "./digest.js";
import type { Link } from "./links.js";
import { effectiveSource, evaluate, phrase, view, type Predecessors, type View } from "./probes.js";
import { emptyTally, STATE_CODES, type Finding, type Tally } from "./report.js";

export interface Answer {
  record: string;
  row: string;
  /** S, L, B, D or M (report.ts). */
  state: string;
  probe: string;
  intended: string;
  /** What the converter is known to produce instead; empty for settled rows. */
  observed: string;
  cause: string;
}

export interface AnswerFile {
  answers: Answer[];
  /** Record → digest of its whole converted output, so no change to a checked record passes unseen. */
  outputs: Map<string, string>;
}

export function parseAnswers(text: string): AnswerFile {
  let record = "";
  const answers: Answer[] = [];
  const outputs = new Map<string, string>();
  const selectors = new Map<string, string>();
  for (const line of text.split("\n").filter(Boolean)) {
    if (line.startsWith("@")) {
      const [id, output] = line.slice(1).split("\t");
      record = id;
      outputs.set(id, output);
      continue;
    }
    const [row, state, probe = "", intended = "", observed = "", cause = ""] = line.split("\t");
    if (!record || !STATE_CODES[state] || (state !== "M" && !probe) || (state === "L" && observed === intended)
      || (probe.startsWith("r:") && !probe.split(":")[3])) {
      throw new Error(`Malformed answer under "${record}": ${line}`);
    }
    // One selector gives one answer, so it cannot stand for two facts that differ.
    const read = state === "M" || probe === "pin" ? undefined : `${record}\t${probe.split("~")[0]}`;
    if (read && (selectors.get(read) ?? intended) !== intended) throw new Error(`Two answers for one selector under "${record}": ${line}`);
    if (read) selectors.set(read, intended);
    answers.push({ record, row, state, probe, intended, observed, cause });
  }
  return { answers, outputs };
}

/** Why the link check does not agree that a reference probe's target opens; nothing when it does. */
function closed(links: Link[], record: string, probe: string): string | undefined {
  const [op, tag, name, source] = probe.split("~")[0].split(":");
  if (op !== "r") return;
  const same = links.filter(link => link.record === record && phrase(link.name) === name && effectiveSource(tag, link.source) === source);
  if (!same.length) return "sees no such reference";
  const shut = same.find(link => link.status !== "ok");
  return shut && `says it is ${shut.status}`;
}

export function checkAnswers(kind: Kind, conversion: Conversion, { answers, outputs }: AnswerFile, links: Link[] = [],
  predecessors?: Predecessors): { findings: Finding[]; tally: Tally } {
  const findings: Finding[] = [];
  const tally = emptyTally();
  const rows = new Map(conversion.rows.map(row => [row.id, row]));
  const views = new Map<string, View>();
  const file = `data/answers.${kind}.tsv`;
  for (const answer of answers) {
    tally[STATE_CODES[answer.state]]++;
    if (answer.state === "M") continue;
    const { record, row, state, probe, intended, observed } = answer;
    const found = rows.get(record);
    const at = `${probe.split("~")[0]} (row ${row})`;
    const fail = (expected: string, actual: string, advice: string) =>
      findings.push({ kind, book: found ? str(found.out.source) : "-", record, at, expected, actual, advice });
    if (!found) {
      fail(intended, "record not converted", `restore the record, or retire its rows in ${file} with a reason`);
      continue;
    }
    let subject = views.get(record);
    if (!subject) views.set(record, subject = { ...view(kind, found.out), predecessors });
    const now = evaluate(subject, probe);
    const label = probe.split("~")[1];
    const want = (value: string) => label ? `${value} for "${label}"` : value;
    if (state === "S") {
      if (now !== intended) fail(want(intended), now, "a reviewed correct answer changed; this is a regression until the book says otherwise");
    } else if (state === "L") {
      const noStorage = answer.cause.startsWith("no-storage");
      const shut = now === intended ? closed(links, record, probe) : undefined;
      if (noStorage && now !== observed) {
        fail(want(`the known loss ${observed}`), now,
          `needs a new probe and review: stored records have no place for this (${answer.cause}), so row ${row} under @${record} in ${file} cannot tell whether it is right`);
      } else if (shut) {
        fail(want(`the known loss ${observed}`), now,
          `not fixed: the reference is written but the link check ${shut}; make it open before retiring row ${row} under @${record} in ${file}`);
      } else if (now === intended) {
        fail(want(`the known loss ${observed}`), `the intended ${now}`,
          `the loss is fixed: in ${file}, under @${record}, change row ${row} from state L to S and empty its 5th column`);
      } else if (now !== observed) {
        fail(want(`the known loss ${observed} or the intended ${intended}`), now,
          `wrong in a new way (${answer.cause}): fix the converter, or re-pin row ${row} under @${record} in ${file}`);
      }
    } else if (now !== observed) {
      fail(want(observed), now, `${STATE_CODES[state]} output changed (${answer.cause}); review row ${row} under @${record} in ${file}`);
    }
  }
  const reported = new Set(findings.map(finding => finding.record));
  for (const [record, pinned] of outputs) {
    const found = rows.get(record);
    const now = found ? digest(found.out) : "not converted";
    if (now === pinned) continue;
    findings.push({
      kind, book: found ? str(found.out.source) : "-", record, at: "converted record", expected: pinned, actual: now,
      advice: `${reported.has(record) ? "after settling the rows above" : "no listed fact moved; check what did"}, put ${now} on the @${record} line in ${file}`,
    });
  }
  return { findings, tally };
}

export interface EffectAnswer {
  state: string;
  /** Item family, or the record itself. */
  group: string;
  effect: string;
  expectedKey: string;
  count: number;
  /** Digest of the sorted records in this scope that emit this effect. */
  members: string;
  /** "own": the family or named record itself; "generated": the records generated from a family. */
  scope: string;
  intended: string;
  cause: string;
}

/** "@group" lines, then: state, effect, expected key ("#x" means the group's own name and book), count, members digest, scope, intended, cause. */
export function parseEffects(text: string): EffectAnswer[] {
  let group = "";
  return text.split("\n").filter(Boolean).flatMap(line => {
    if (line.startsWith("@")) {
      group = line.slice(1);
      return [];
    }
    const [state, effect, expectedKey, count, members, scope, intended = "", cause = ""] = line.split("\t");
    if (!group || !STATE_CODES[state] || (scope !== "own" && scope !== "generated")) throw new Error(`Malformed effect under "${group}": ${line}`);
    return [{ state, group, effect, expectedKey, count: Number(count), members, scope, intended, cause }];
  });
}

export interface EmittedEffect {
  group: string;
  record: string;
  book: string;
  effect: string;
}

export function emittedEffects(items: Conversion): EmittedEffect[] {
  return items.rows.flatMap(row => records(asRecord(row.out.details).effects).map(effect => ({
    group: str(row.out.familyKey) || row.id, record: row.id, book: str(row.out.source), effect: JSON.stringify(effect),
  })));
}

export const scopeOf = (group: string, record: string) => group === record ? "own" : "generated";
export const effectKey = (group: string, scope: string, effect: string) => `${group}\t${scope}\t${effect}`;

export function checkEffects(items: Conversion, answers: EffectAnswer[]): { findings: Finding[]; tally: Tally } {
  const findings: Finding[] = [];
  const tally = emptyTally();
  const all = emittedEffects(items);
  const keyOf = (entry: EmittedEffect) => effectKey(entry.group, scopeOf(entry.group, entry.record), entry.effect);
  const emitted = groupBy(all, keyOf);
  // What a line in data/effects.tsv needs for an effect as it is emitted now.
  const describe = (entries: EmittedEffect[]) => `${entries.length} x ${entries[0].effect} (members ${digest(entries.map(entry => entry.record).sort(), 6)})`;
  const pinned = groupBy(answers, answer => effectKey(answer.group, answer.scope, answer.effect));
  for (const [key, verdicts] of pinned) {
    for (const verdict of verdicts) tally[STATE_CODES[verdict.state]] += verdict.count;
    const [first] = verdicts;
    const found = emitted.get(key) ?? [];
    const ids = found.map(entry => entry.record).sort();
    const count = verdicts.reduce((sum, verdict) => sum + verdict.count, 0);
    // Several verdicts of one scope share one member digest: its records that emit the effect.
    if (found.length === count && digest(ids, 6) === first.members) continue;
    const others = [...groupBy(all.filter(entry => entry.group === first.group && scopeOf(entry.group, entry.record) === first.scope && !pinned.has(keyOf(entry))),
      entry => entry.effect).values()];
    const states = new Set(verdicts.map(verdict => verdict.state));
    findings.push({
      kind: "item effect", book: found[0]?.book ?? others[0]?.[0].book ?? "-", record: first.group, at: `${first.scope} effect ${first.expectedKey}`,
      expected: `${count} x ${first.effect}`,
      actual: [found.length ? `${describe(found)} on a different set of records` : "not emitted", ...others.map(describe)].join(" | "),
      advice: states.has("S") ? "a reviewed correct effect changed; this is a regression until the book says otherwise, not a fix"
        : states.has("L") ? `known loss (${first.cause}). If the new output says "${first.intended}", then under @${first.group} in data/effects.tsv set this ${first.scope} line to S with the new effect, count and members (delete it if no effect is now correct); otherwise it is wrong in a new way`
          : `${STATE_CODES[first.state]} effect changed (${first.cause}); review @${first.group} in data/effects.tsv`,
    });
  }
  for (const [key, found] of emitted) {
    if (pinned.has(key)) continue;
    findings.push({
      kind: "item effect", book: found[0].book, record: found[0].record, at: "effects", expected: "a judged effect",
      actual: describe(found), advice: `judge it against the printed rule and add it under @${found[0].group} in data/effects.tsv`,
    });
  }
  return { findings, tally };
}

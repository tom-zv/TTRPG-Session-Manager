/**
 * Offline drift check of the 5etools import: run from the repository root with
 *   server/node_modules/.bin/tsx server/src/imports/5etools/fidelity/check.ts --supplements <dir>
 * It reads the pinned upstream files, runs the converters and compares them with the reviewed data in
 * data/. It writes nothing and needs no database or network. There is no switch that accepts changes:
 * edit data/ by hand after checking the printed rule.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { account, compareCounts, compareIdentities, parseCounts, parseIdentities, type Counts, type Identity } from "./accounting.js";
import { checkAnswers, checkEffects, parseAnswers, parseEffects, type AnswerFile, type EffectAnswer } from "./answers.js";
import { convertAll, KINDS, requiredFiles, type Kind } from "./corpus.js";
import { loadFiles, missingMessage, parseManifest, PINNED_REF, type Files, type ManifestEntry } from "./inputs.js";
import { checkLinks, findLinks, findPredecessors, parseLinks, type LinkData } from "./links.js";
import { emptyTally, formatFinding, formatTallies, STATE_CODES, STATES, type Finding, type Tally } from "./report.js";
import { compareShapes, decisionKey, parseDecisions, ROUTE_STATES, scanShapes, type Decision } from "./shape.js";

export interface Reviewed {
  identities: Identity[];
  counts: { groups: Map<string, Counts>; known: Set<string> };
  collisions: Record<string, number>;
  issues: string[];
  decisions: Decision[];
  answers: Record<Kind, AnswerFile>;
  effects: EffectAnswer[];
  links: Record<Kind, LinkData>;
}

const DATA = fileURLToPath(new URL("./data/", import.meta.url));

export function loadReviewed(folder = DATA): Reviewed {
  const read = (file: string) => readFileSync(join(folder, file), "utf8");
  const lines = (file: string) => read(file).split("\n").filter(Boolean);
  const perKind = <T>(build: (kind: Kind) => T) => Object.fromEntries(KINDS.map(kind => [kind, build(kind)])) as Record<Kind, T>;
  const identityKinds = readdirSync(folder).flatMap(file => /^records\.(\w+)\.tsv$/.exec(file)?.[1] ?? []);
  return {
    identities: identityKinds.flatMap(kind => parseIdentities(kind, read(`records.${kind}.tsv`))),
    counts: parseCounts(read("counts.tsv")),
    collisions: Object.fromEntries(lines("collisions.tsv").map(line => line.split("\t")).map(([name, count]) => [name, Number(count)])),
    issues: lines("issues.tsv"),
    decisions: KINDS.flatMap(kind => parseDecisions(read(`decisions.${kind}.tsv`), read("reasons.tsv"))),
    answers: perKind(kind => parseAnswers(read(`answers.${kind}.tsv`))),
    effects: parseEffects(read("effects.tsv")),
    links: perKind(kind => parseLinks(read(`links.${kind}.tsv`))),
  };
}

export interface CheckResult {
  findings: Finding[];
  tallies: Record<string, Tally>;
}

/** Every comparison over already parsed inputs. Changes nothing in `files` or `reviewed`. */
export function runCheck(files: Files, reviewed: Reviewed): CheckResult {
  const corpus = convertAll(files);
  const accounting = account(files, corpus);
  const findings = [...accounting.findings, ...compareIdentities(accounting.identities, reviewed.identities),
    ...compareCounts(accounting.groups, reviewed.counts.groups)];
  for (const name of new Set([...Object.keys(reviewed.collisions), ...Object.keys(accounting.collisions)])) {
    const expected = reviewed.collisions[name] ?? 0;
    const actual = accounting.collisions[name] ?? 0;
    if (expected !== actual) findings.push({ kind: "all", book: "-", record: "(collision groups)", at: name, expected: String(expected), actual: String(actual) });
  }

  // Converter warnings and failures, compared as a multiset.
  const issues = new Map<string, number>();
  for (const line of reviewed.issues) issues.set(line, (issues.get(line) ?? 0) + 1);
  for (const kind of KINDS) {
    for (const { id, message } of corpus[kind].all.issues) {
      const line = [kind, id, message].join("\t").replace(/[\n\r]+/g, " ");
      issues.set(line, (issues.get(line) ?? 0) - 1);
    }
  }
  for (const [line, left] of issues) {
    if (!left) continue;
    const [kind, record, message] = line.split("\t");
    findings.push({ kind, book: record.split("|").at(-1) ?? "-", record, at: "converter warning",
      expected: left > 0 ? message : "no such warning", actual: left > 0 ? "absent" : message });
  }

  const shapes = scanShapes(files, corpus);
  findings.push(...compareShapes(shapes, reviewed.decisions));

  const links = findLinks(files, corpus);
  const predecessors = findPredecessors(files);
  const tallies: Record<string, Tally> = { "expected rows": emptyTally() };
  const add = (into: Tally, from: Tally) => STATES.forEach(state => into[state] += from[state]);
  for (const kind of KINDS) {
    const result = checkAnswers(kind, corpus[kind].default, reviewed.answers[kind], links.filter(link => link.kind === kind), predecessors);
    findings.push(...result.findings);
    add(tallies["expected rows"], result.tally);
  }
  const effects = checkEffects(corpus.item.default, reviewed.effects);
  findings.push(...effects.findings);
  tallies["item effects"] = effects.tally;

  tallies["link occurrences"] = emptyTally();
  for (const kind of KINDS) {
    const result = checkLinks(kind, links.filter(link => link.kind === kind), reviewed.links[kind]);
    findings.push(...result.findings);
    add(tallies["link occurrences"], result.tally);
  }

  tallies["field and tag keys"] = emptyTally();
  for (const decision of reviewed.decisions) {
    if (shapes.usage.has(decisionKey(decision.kind, decision.unit, decision.path))) tallies["field and tag keys"][ROUTE_STATES[decision.route]]++;
  }
  // A book's records of one kind that the default selection keeps.
  tallies["source groups"] = emptyTally();
  const groups = new Map<string, boolean>();
  for (const [id, counts] of accounting.groups) {
    if (!counts.converted) continue;
    const [kind, , source] = id.split("\t");
    const key = `${kind}\t${source}`;
    groups.set(key, groups.get(key) || reviewed.counts.known.has(id));
  }
  for (const known of groups.values()) tallies["source groups"][STATE_CODES[known ? "L" : "S"]]++;
  return { findings, tallies };
}

/** Problems with the input files themselves, found before anything is converted. */
export function checkInputs(files: Files, manifest: ManifestEntry[], changed: Array<ManifestEntry & { actual: string }>): Finding[] {
  const listed = new Set(manifest.map(entry => entry.file));
  return [
    ...changed.map(entry => ({ kind: "input", book: "-", record: entry.file, at: "sha256", expected: entry.sha256, actual: entry.actual })),
    ...requiredFiles(files).filter(file => !listed.has(file))
      .map(file => ({ kind: "input", book: "-", record: file, at: "manifest", expected: "listed with its sha256", actual: "an import reads an unlisted file" })),
  ];
}

export interface CliOptions {
  cache: string;
  supplements?: string;
  data: string;
}

/** Prints every difference and the totals by state; the exit code. */
export function report(findings: Finding[], tallies: Record<string, Tally>, print: (line: string) => void): number {
  for (const finding of findings) print(formatFinding(finding));
  print(formatTallies(tallies));
  print(findings.length ? `${findings.length} differences from the reviewed data` : `No drift at ${PINNED_REF}`);
  return findings.length ? 1 : 0;
}

export function main(args: string[], env: NodeJS.ProcessEnv = process.env, print: (line: string) => void = line => console.log(line), data = DATA): number {
  const options: CliOptions = {
    cache: resolve(env.CATALOG_CACHE || fileURLToPath(new URL("../../../../.cache/5etools", import.meta.url))),
    supplements: env.FIDELITY_SUPPLEMENTS ? resolve(env.FIDELITY_SUPPLEMENTS) : undefined,
    data,
  };
  for (let i = 0; i < args.length; i += 2) {
    const value = args[i + 1];
    if (args[i] === "--supplements" && value) options.supplements = resolve(value);
    else {
      print(`Unknown argument: ${args[i]}. Usage: check.ts [--supplements <dir>]`);
      return 2;
    }
  }
  const manifest = parseManifest(readFileSync(join(options.data, "manifest.tsv"), "utf8"));
  const cacheData = join(options.cache, PINNED_REF, "data");
  const loaded = loadFiles(manifest, cacheData, options.supplements);
  if (loaded.missing.length) {
    print(missingMessage(loaded.missing, cacheData, options.supplements));
    return 1;
  }
  const inputs = checkInputs(loaded.files, manifest, loaded.changed);
  const { findings, tallies } = runCheck(loaded.files, loadReviewed(options.data));
  return report([...inputs, ...findings], tallies, print);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.stack : String(error));
    process.exitCode = 1;
  }
}

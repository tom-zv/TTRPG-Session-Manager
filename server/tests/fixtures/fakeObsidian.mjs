#!/usr/bin/env node
/**
 * Stands in for Obsidian's command line in tests: it answers in the same words, really moves files
 * and rewrites the links to them the way Obsidian 1.16.2 does. `behaviour.json` beside it names the
 * vault and what goes wrong (see tests/support/fakeObsidian.ts). It shares no code with the server.
 */
import fs from "node:fs";
import path from "node:path";

const here = path.dirname(process.argv[1]);
const behaviour = JSON.parse(fs.readFileSync(path.join(here, "behaviour.json"), "utf8"));
const [vaultArgument, command, ...rest] = process.argv.slice(2);
const options = Object.fromEntries(rest.map(arg => [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)]));

function answer(text) {
  fs.writeSync(1, text + "\r\n");
  process.exit(0);
}
/** Holds the process open without using the processor. */
const hang = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);

if (behaviour.connection === "hang") hang();
if (behaviour.connection) answer(behaviour.connection);
if (vaultArgument !== `vault=${behaviour.name}`) answer("Vault not found.");
if (command === "vault") answer(behaviour.reportedPath ?? behaviour.vault);
if (command !== "move") answer(`Error: Command "${command}" not found.`);

const root = behaviour.vault;
const { path: from, to } = options;
const log = path.join(here, "moves.log");
fs.appendFileSync(log, JSON.stringify([from, to]) + "\n");
const nth = fs.readFileSync(log, "utf8").trim().split("\n").length;
const trouble = behaviour.trouble?.move === nth ? behaviour.trouble : null;

if (trouble?.what === "refuse") answer("Error: Something is wrong.");
if (trouble?.what === "hang") hang();
if (trouble?.what === "die") process.exit(3);
if (trouble?.what === "lie") answer(`Moved: ${from} -> ${to}`);

const abs = rel => path.join(root, ...rel.split("/"));
const nameOf = rel => rel.slice(rel.lastIndexOf("/") + 1);
const folderOf = rel => rel.slice(0, Math.max(0, rel.lastIndexOf("/")));
const list = () => fs.readdirSync(root, { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile())
  .map(entry => path.relative(root, path.join(entry.parentPath, entry.name)))
  .filter(rel => !rel.split("/").some(part => part.startsWith(".")));

const before = list();
if (!before.includes(from)) answer(`Error: File "${from}" not found.`);
if (before.includes(to)) answer("Error: Destination file already exists!");
if (!fs.existsSync(path.dirname(abs(to)))) answer(`Error: ENOENT: no such file or directory, rename '${from}' -> '${to}'`);

/** The file a link leads to: the whole path, one from the note's folder, then the name or path end nearest to the note. */
function find(target, note) {
  const wanted = target.toLowerCase();
  const beside = path.posix.join(folderOf(note), target).toLowerCase();
  for (const exact of [wanted, `${wanted}.md`, beside, `${beside}.md`]) {
    const found = before.find(rel => rel.toLowerCase() === exact);
    if (found) return found;
  }
  const loose = [wanted, `${wanted}.md`].flatMap(end => before.filter(rel => rel.toLowerCase().endsWith(`/${end}`)));
  return loose.find(rel => folderOf(rel) === folderOf(note)) ?? loose[0];
}

const after = before.map(rel => (rel === from ? to : rel));
function spell(rel) {
  const same = after.filter(other => nameOf(other).toLowerCase() === nameOf(rel).toLowerCase());
  return same.length === 1 && behaviour.format !== "absolute" ? nameOf(rel) : rel;
}

const CODE = /(^|\n)(```|~~~)[\s\S]*?\n\2|`[^`\n]*`/g;
const LINK = /(!?\[\[)([^\]|#\n\\]*)([^\]\n]*\]\])|(\]\()(<[^>\n]*>|[^)\s#]*)([^)\n]*\))/g;

function repair(text, note) {
  const code = Array.from(text.matchAll(CODE), match => [match.index, match.index + match[0].length]);
  return text.replace(LINK, (all, open, wiki, close, markdownOpen, address, markdownClose, index) => {
    if (code.some(([start, end]) => index >= start && index < end)) return all;
    const isWiki = open !== undefined;
    const bracketed = !isWiki && address.startsWith("<");
    const written = isWiki ? wiki.trim() : decodeURIComponent(bracketed ? address.slice(1, -1) : address);
    if (written === "" || /^[a-z][a-z\d+.-]*:/i.test(written)) return all;
    const target = find(written, note);
    if (target === undefined || (target !== from && !(note === from && written.includes("/")))) return all;
    const spelled = spell(target === from ? to : target);
    if (isWiki) return open + spelled.replace(/\.md$/, "") + close;
    return markdownOpen + (bracketed ? `<${spelled}>` : encodeURI(spelled)) + markdownClose;
  });
}

const repaired = [];
for (const rel of before) {
  const text = /\.(md|canvas)$/.test(rel) ? fs.readFileSync(abs(rel), "utf8") : null;
  if (text === null) continue;
  let changed = text;
  if (rel.endsWith(".md")) {
    changed = repair(text, rel);
  } else {
    const canvas = JSON.parse(text);
    let isTouched = false;
    for (const node of canvas.nodes ?? []) {
      for (const key of ["file", "background"]) {
        if (node[key] === from) [node[key], isTouched] = [to, true];
      }
      if (node.type === "text" && repair(node.text, rel) !== node.text) [node.text, isTouched] = [repair(node.text, rel), true];
    }
    if (isTouched) changed = JSON.stringify(canvas, null, "\t");
  }
  if (changed !== text) repaired.push([rel === from ? to : rel, changed]);
}

fs.renameSync(abs(from), abs(to));
const writeLinks = () => { for (const [rel, text] of repaired) fs.writeFileSync(abs(rel), text); };
if (trouble?.what === "stop-half-way") process.exit(3);
if (trouble?.what === "late") {
  // Obsidian answers while it may still be writing.
  fs.writeSync(1, `Moved: ${from} -> ${to}\r\n`);
  fs.closeSync(1);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150);
  writeLinks();
  process.exit(0);
}
writeLinks();
if (trouble?.what === "write") for (const [rel, text] of Object.entries(trouble.files)) fs.writeFileSync(abs(rel), text);
if (trouble?.what === "hang-after") hang();
answer(`Moved: ${from} -> ${to}`);

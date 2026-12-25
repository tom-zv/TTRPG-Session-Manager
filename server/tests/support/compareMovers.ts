/** Compares what two programs made of the same move, for obsidianRehearsal.ts. */
import fs from "node:fs/promises";
import path from "node:path";
import { linksOf, textAroundLinks, type FileLinks } from "../../src/api/notes/operations/links.js";
import { meaningOf } from "../../src/api/notes/operations/plan.js";
import { readVault } from "../../src/api/notes/operations/readVault.js";
import { commitOperation, getOperations, previewOperation } from "../../src/api/notes/operations/runner.js";
import { pathsOf, readCanvas, withReadableCanvases } from "../../src/api/notes/operations/vaultState.js";
import type { HashedVault } from "../../src/api/notes/operations/verify.js";

/** Puts exactly these files into the vault. Hidden entries stay. */
export async function fillVault(vault: string, files: Record<string, string | Buffer>): Promise<void> {
  await fs.mkdir(vault, { recursive: true });
  for (const name of await fs.readdir(vault)) if (!name.startsWith(".")) await fs.rm(path.join(vault, name), { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(vault, rel)), { recursive: true });
    await fs.writeFile(path.join(vault, rel), content);
  }
}

/** Moves with the app's own mover, through the same code as the server. Says how it ended. */
export async function moveByApp(vault: string, backups: string, source: string, destination: string): Promise<string> {
  const old = { NOTES_VAULT_DIR: process.env.NOTES_VAULT_DIR, NOTES_BACKUP_DIR: process.env.NOTES_BACKUP_DIR, NOTES_MOVE_WITH: process.env.NOTES_MOVE_WITH };
  Object.assign(process.env, { NOTES_VAULT_DIR: vault, NOTES_BACKUP_DIR: backups, NOTES_MOVE_WITH: "app" });
  try {
    const { vaultId } = await getOperations();
    const { id, blockers } = await previewOperation(vaultId, { kind: "move", source, destination });
    if (blockers.length > 0) return `blocked: ${blockers.map(({ message }) => message).join("; ")}`;
    await commitOperation(vaultId, id);
    for (;;) {
      const { operation } = await getOperations();
      if (operation && operation.state !== "running") return [operation.state, ...operation.problems.map(({ message }) => message)].join("; ");
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  } finally {
    for (const [name, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

interface Part { name: string; text: string; links: FileLinks }

function partsOf(vault: HashedVault, rel: string): Part[] | null {
  const note = vault.notes.get(rel);
  if (note) return [{ name: rel, text: note.text, links: linksOf(note.text) }];
  const canvas = vault.canvases.get(rel);
  const content = canvas && readCanvas(canvas.text);
  if (!content) return null;
  const files = content.files.map(file => `[[${file.path}]]`).join("\n");
  return [{ name: `${rel}, its files`, text: files, links: linksOf(files) }, ...content.texts.map(card => ({ name: `${rel}, card ${card.node}`, ...card }))];
}

/** Every link the two vaults spell or resolve in another way, and every other difference, one per line. */
export async function differences(obsidianVault: string, appVault: string): Promise<string[]> {
  const theirs: HashedVault = withReadableCanvases(await readVault(obsidianVault, true));
  const ours: HashedVault = withReadableCanvases(await readVault(appVault, true));
  const lines: string[] = [];
  const pathsIn = { theirs: pathsOf(theirs.files, theirs.symlinks), ours: pathsOf(ours.files, ours.symlinks) };
  for (const rel of [...new Set([...theirs.files, ...ours.files])].sort()) {
    if (!theirs.files.has(rel) || !ours.files.has(rel)) {
      lines.push(`${rel}: only in the vault moved by ${ours.files.has(rel) ? "the app" : "Obsidian"}`);
      continue;
    }
    if (theirs.hashes.get(rel) === ours.hashes.get(rel)) continue;
    const [their, our] = [partsOf(theirs, rel), partsOf(ours, rel)];
    if (!their || !our || their.length !== our.length) {
      lines.push(`${rel}: other bytes`);
      continue;
    }
    const before = lines.length;
    for (const [index, part] of our.entries()) {
      const other = their[index]!;
      const isPaired = part.links.links.length === other.links.links.length;
      if (!isPaired || textAroundLinks(part.text, part.links.links) !== textAroundLinks(other.text, other.links.links)) {
        lines.push(`${part.name}: the text around the links differs`);
      }
      if (!isPaired) continue;
      for (const [i, link] of part.links.links.entries()) {
        const twin = other.links.links[i]!;
        const spelled = [part.text.slice(link.range.start, link.range.end), other.text.slice(twin.range.start, twin.range.end)];
        const leads = [meaningOf(link, pathsIn.ours, rel), meaningOf(twin, pathsIn.theirs, rel)].map(found => found.join(" or ") || "nowhere");
        if (spelled[0] === spelled[1] && leads[0] === leads[1]) continue;
        lines.push(`${part.name}:${link.line} app ${spelled[0]} | Obsidian ${spelled[1]} → ${leads[0] === leads[1] ? leads[0] : `app ${leads[0]} | Obsidian ${leads[1]}`}`);
      }
    }
    if (lines.length === before) lines.push(`${rel}: other bytes, with the same links and text`);
  }
  for (const folder of [...new Set([...theirs.folders, ...ours.folders])].sort()) {
    if (theirs.folders.has(folder) !== ours.folders.has(folder)) lines.push(`${folder}: a folder only in the vault moved by ${ours.folders.has(folder) ? "the app" : "Obsidian"}`);
  }
  return lines;
}

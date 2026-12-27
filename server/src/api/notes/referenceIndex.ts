import type {
  NoteReferenceDTO,
  NoteReferencesResponseDTO,
  NoteUnsupportedReferenceDTO,
} from "shared/DTO/notes/types.js";
import { findPassageLine } from "shared/domain/notes/linkTarget.js";
import { nameOf, resolveReference, scanReferences, type VaultPaths } from "shared/domain/notes/noteReferences.js";
import type { SourceRange } from "shared/domain/notes/actionScanner.js";
import { MAX_TREE_NOTES } from "shared/domain/notes/vaultPath.js";
import { linksOf as allLinksOf } from "./operations/links.js";
import { namedPath } from "./operations/plan.js";
import { excerptAround, mapNotes, openVaultForReading, readNoteText } from "./vaultStore.js";

interface NoteLinks {
  references: NoteReferenceDTO[];
  unsupported: NoteUnsupportedReferenceDTO[];
}

/** The links of one note, resolved against the vault's paths. Headings and blocks are checked later. */
function linksOf(notePath: string, content: string, vault: VaultPaths): NoteLinks {
  const { references, unsupported } = scanReferences(content);
  const lines = content.split(/\r\n|\r|\n/);
  const lineStarts = [0, ...Array.from(content.matchAll(/\r\n|\r|\n/g), match => match.index + match[0].length)];
  const excerpt = (line: number, range: SourceRange) => {
    const column = range.start - lineStarts[line - 1]!;
    const text = lines[line - 1]!;
    return excerptAround(text, column, Math.min(range.end - range.start, text.length - column)).replace(/^\uFEFF/, "");
  };

  return {
    references: references.map(reference => {
      const { line, syntax, target, fragment, range } = reference;
      const { kind, resolution } = resolveReference(reference, vault, notePath);
      return {
        path: notePath,
        line,
        syntax,
        kind,
        target,
        ...(fragment && { fragment }),
        status: resolution?.status ?? "unsupported",
        ...(resolution?.status === "resolved" && { resolved: resolution.path }),
        ...(resolution?.status === "ambiguous" && { candidates: resolution.candidates }),
        excerpt: excerpt(line, range),
      };
    }),
    unsupported: unsupported.map(({ syntax, line, range }) => ({ path: notePath, line, syntax, excerpt: excerpt(line, range) })),
  };
}

/** Marks the links whose note has no such heading or block. Each linked note is read once. */
async function checkPassages(root: string, references: NoteReferenceDTO[]): Promise<void> {
  const byTarget = new Map<string, NoteReferenceDTO[]>();
  for (const reference of references) {
    if (reference.kind !== "note" || !reference.fragment || reference.resolved === undefined) continue;
    const linking = byTarget.get(reference.resolved);
    if (linking) linking.push(reference);
    else byTarget.set(reference.resolved, [reference]);
  }
  await mapNotes([...byTarget.keys()], async target => {
    const content = await readNoteText(root, target);
    const found = new Map<string, boolean>();
    for (const reference of byTarget.get(target)!) {
      if (content === null) {
        reference.status = "unchecked";
        continue;
      }
      const fragment = reference.fragment!;
      let has = found.get(fragment);
      if (has === undefined) found.set(fragment, (has = findPassageLine(content, fragment) !== null));
      if (!has) reference.status = "missing-anchor";
    }
  });
}

/**
 * Every link in the saved notes, read on each request and never written to. A note's text is dropped
 * once its links are taken, so the answer holds only short excerpts.
 */
export async function listReferences(limit = MAX_TREE_NOTES): Promise<NoteReferencesResponseDTO> {
  const { root, vaultId, notes, assets, pdfs, omittedNotes, unlistedFolders } = await openVaultForReading(limit);
  const vault: VaultPaths = { notePaths: notes, assetPaths: assets, pdfPaths: pdfs };
  const perNote = await mapNotes(notes, async notePath => {
    const content = await readNoteText(root, notePath);
    return content === null ? null : linksOf(notePath, content, vault);
  });
  const read = perNote.filter(links => links !== null);
  const references = read.flatMap(links => links.references);
  await checkPassages(root, references);
  const skippedNotes = perNote.length - read.length;
  return {
    vaultId,
    references,
    unsupported: read.flatMap(links => links.unsupported),
    complete: omittedNotes === 0 && unlistedFolders === 0 && skippedNotes === 0,
    omittedNotes,
    unlistedFolders,
    skippedNotes,
  };
}

/**
 * The file names that broken links to notes look for. Links in comments and properties count too, which
 * the inventory leaves out; HTML links and reference definitions do not. A note that cannot be read is
 * passed over.
 */
export async function listMissingNoteNames(): Promise<string[]> {
  const { root, notes, assets, pdfs } = await openVaultForReading();
  const vault: VaultPaths = { notePaths: notes, assetPaths: assets, pdfPaths: pdfs };
  const perNote = await mapNotes(notes, async notePath => {
    const { links, unrepaired } = allLinksOf(await readNoteText(root, notePath) ?? "");
    return [...links, ...unrepaired.filter(({ where }) => where === "properties")]
      .filter(link => {
        const { kind, resolution } = resolveReference(link, vault, notePath);
        return kind === "note" && resolution?.status === "missing";
      })
      .map(link => nameOf(namedPath(link)))
      .map(name => (/\.md$/i.test(name) ? name : `${name}.md`));
  });
  return perNote.flat();
}

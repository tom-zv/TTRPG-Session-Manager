import { useMemo, useState } from "react";
import { useNote, useNoteTree } from "../api/query/useNoteQueries.js";
import { createRow, namedNote, noteRows, passageRows, rowLink, rowRefusal, type LinkRow } from "../services/linkCompletion.js";
import { linkTextFor } from "shared/domain/notes/linkText.js";
import { nameOf, type VaultPaths } from "shared/domain/notes/noteReferences.js";

export interface LinkQuery {
  /** The name typed before `#`. */
  target: string;
  /** What is typed after `#`, or null while the note is being named. */
  fragment: string | null;
  embed: boolean;
}

/**
 * The completion rows for `query`, with the chosen one. `content` is the text of the note being
 * written, so its own headings and blocks come from the draft. The query is null while closed.
 */
export function useLinkRows(query: LinkQuery | null, fromPath: string, content: string, canCreate: boolean) {
  const tree = useNoteTree({ enabled: false }).data;
  const vault = useMemo<VaultPaths | null>(
    () => (tree?.configured ? { notePaths: tree.notes.map(note => note.path), assetPaths: tree.assets, pdfPaths: tree.pdfs ?? [] } : null),
    [tree],
  );
  const target = query?.target ?? "";
  const fragment = query?.fragment ?? null;
  const embed = query?.embed === true;
  const open = query !== null;

  // Only a `#` reads another note, and only then.
  const named = vault && fragment !== null ? namedNote(target, vault, fromPath) : null;
  const other = named !== null && named !== fromPath;
  const read = useNote(named, { enabled: open && other });
  const text = named === fromPath ? content : read.data?.content;

  const { rows, message, more } = useMemo((): { rows: LinkRow[]; message: string | null; more: boolean } => {
    const none = (message: string | null) => ({ rows: [], message, more: false });
    if (!open) return none(null);
    if (!vault) return none("The list of notes is not loaded.");
    if (fragment === null) {
      const notes = noteRows(target, vault, fromPath);
      const create = canCreate ? createRow({ target, embed, fragment }, vault, fromPath) : null;
      return {
        rows: create ? [...notes.rows, create] : notes.rows,
        message: notes.rows.length ? null : "No matching notes.",
        more: notes.more,
      };
    }
    if (named === null) return none(`“${target}” is not one note. Choose a note first.`);
    const title = nameOf(named).replace(/\.md$/, "");
    if (text === undefined) {
      return none(read.isError ? `Could not read ${title}: ${read.error.message}` : `Reading ${title}…`);
    }
    const found = passageRows(fragment, text);
    const block = fragment.startsWith("^");
    return {
      rows: found,
      message: found.length ? null : block ? `No matching block ID in ${title}.` : `No matching heading in ${title}.`,
      more: false,
    };
  }, [canCreate, embed, fragment, fromPath, named, open, read.error, read.isError, target, text, vault]);

  // What a passage row writes before `#`: nothing for the note's own, when nothing was typed.
  const prefix = target === "" ? "" : named && vault ? linkTextFor(named, fromPath, vault) : null;
  const choosable = rows.filter(row => rowRefusal(row) === null && (row.kind === "note" || row.kind === "create" || prefix !== null));

  // The chosen row is kept by key, and a new query starts at the first row again.
  const queryKey = JSON.stringify([target, fragment]);
  const [chosen, setChosen] = useState<{ query: string; key: string } | null>(null);
  // A list opened again starts at its first row, whatever was chosen last time.
  if (!open && chosen) setChosen(null);
  const picked = chosen?.query === queryKey ? choosable.find(row => row.key === chosen.key) : undefined;
  const active = picked ?? choosable[0] ?? null;

  return {
    rows,
    message,
    more,
    truncated: tree?.truncated === true,
    vault,
    vaultId: tree?.vaultId ?? null,
    active,
    setActive: (row: LinkRow) => setChosen({ query: queryKey, key: row.key }),
    move: (step: number) => {
      if (!choosable.length) return;
      const at = choosable.indexOf(active!);
      const next = choosable[(at + step + choosable.length) % choosable.length]!;
      setChosen({ query: queryKey, key: next.key });
    },
    /**
     * What a `#` or `|` first completes the typed name to, or null when the name stays as typed. A
     * row the GM moved to wins over the note the name means; otherwise only a name that means no
     * single note takes the first row.
     */
    completesTo: (): string | null => {
      if (!vault || fragment !== null || active?.kind !== "note") return null;
      const meant = namedNote(target, vault, fromPath);
      return (picked ? picked.key !== meant : meant === null) ? active.text : null;
    },
    /** Null for a row that cannot be written. */
    link: (row: Exclude<LinkRow, { kind: "create" }>) => {
      if (row.kind === "note") return row.text === null ? null : rowLink(row, { target, fromPath, path: row.path });
      return prefix === null || named === null || rowRefusal(row) ? null : rowLink(row, { target: prefix, fromPath, path: named, content: text });
    },
  };
}

export type LinkRows = ReturnType<typeof useLinkRows>;

/** How many rows there are, to be announced. */
export function linkCount({ rows, message }: LinkRows): string {
  const found = rows.filter(row => row.kind !== "create").length;
  if (!found) return message ?? "";
  return `${found} ${found === 1 ? "suggestion" : "suggestions"}`;
}

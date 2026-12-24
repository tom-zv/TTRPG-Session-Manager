import type { PcCatalogKind, PcCatalogOptionIdentity } from "shared/DTO/pcCatalog/types.js";

/** Something the character holds. `kind` and `origin` are absent where the campaign no longer shows the option. */
export type PcHeldOption = { id: number; name: string } & Partial<Pick<PcCatalogOptionIdentity, "kind" | "origin">>;

/** Between a record and its named form in an option's name ("Magic Initiate – Cleric"), as the importer writes it. */
export const PC_NAMED_FORM_SEPARATOR = " – ";

/**
 * Whether a feat may be held more than once. A named form's own record does not say whether its feat repeats
 * ("Magic Initiate – Cleric" does), so it counts as one that can.
 */
export const pcMayRepeat = ({ name, repeatable }: { name: string; repeatable?: boolean }): boolean =>
  repeatable === true || name.includes(PC_NAMED_FORM_SEPARATOR);

/** Options, fighting styles and feats: what "Already taken" is about. */
const isPickable = (kind: PcCatalogKind) => kind === "feat" || kind === "optionalFeature";

/**
 * Whether the character has an offered row already (D2): the option itself, or another printing of it, which is a feat
 * or optional feature of the same name. A feat's named form ("Magic Initiate – Cleric") is also a printing of the feat,
 * never of another named form. Homebrew shares a name, not a rule, so only its own copy counts. A repeatable option is
 * never marked: its target is, where the target is chosen. Nothing is blocked by this.
 */
export function pcTakenCheck(held: readonly PcHeldOption[]) {
  const ids = new Set(held.map(option => option.id));
  const names = new Set(held.flatMap(({ name, kind, origin }) => {
    if ((kind && !isPickable(kind)) || origin === "homebrew") return [];
    const full = name.toLowerCase();
    return [full, full.split(PC_NAMED_FORM_SEPARATOR)[0]];
  }));
  return (row: Pick<PcCatalogOptionIdentity, "id" | "kind" | "name" | "origin">, repeatable?: boolean): boolean =>
    !repeatable && isPickable(row.kind)
    && (ids.has(row.id) || (row.origin !== "homebrew" && names.has(row.name.toLowerCase())));
}

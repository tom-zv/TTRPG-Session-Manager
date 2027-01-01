import type { DnD5eInventoryEntry, DnD5eInventoryItem } from "shared/domain/encounters/dnd5e/inventory.js";

/** Keep the text of unfinished number inputs. A linked item's catalog projections never enter the draft. */
export function gearFields(row: DnD5eInventoryItem) {
  const custom = row.itemId === undefined;
  return {
    name: row.name,
    quantity: String(row.quantity),
    notes: row.notes ?? "",
    itemId: row.itemId ?? null,
    category: custom ? row.category ?? "" : "",
    rarity: custom ? row.rarity ?? "" : "",
    requiresAttunement: custom && Boolean(row.requiresAttunement),
    chargeCapacity: custom && row.chargeCapacity !== undefined ? String(row.chargeCapacity) : "",
  } as const;
}

export type GearFields = ReturnType<typeof gearFields>;
type Field = keyof GearFields;
const labels = {
  name: "Name", quantity: "Quantity", notes: "Notes", itemId: "Catalog link",
  category: "Category", rarity: "Rarity", requiresAttunement: "Requires attunement", chargeCapacity: "Max charges",
};
const customFields = ["category", "rarity", "requiresAttunement", "chargeCapacity"] as const;
export type GearDraft = {
  values: Partial<GearFields>;
  started: Partial<Record<Field, GearFields>>;
  confirmed?: Partial<GearFields>;
};
export const emptyDraft: GearDraft = { values: {}, started: {} };

export function changeGear(draft: GearDraft, current: GearFields, patch: Partial<GearFields>, saving = false): GearDraft {
  const values = { ...draft.values, ...patch };
  const started = { ...draft.started };
  // Picking a catalog item replaces any edits made in the custom controls.
  if (patch.itemId != null) {
    for (const field of customFields) {
      delete values[field];
      delete started[field];
    }
  }
  for (const field of Object.keys(patch) as Field[]) {
    if (!(field in values)) continue;
    started[field] ??= current;
    // During a save even a return to the original text may be a new edit against the answer.
    if (!saving && values[field] === started[field][field]) {
      delete values[field];
      delete started[field];
    }
  }
  // A warning acknowledges the stored value for this edit, even if the user revises
  // their proposal. Once they undo the edit, a new edit must start from what they see.
  const confirmed = { ...draft.confirmed };
  for (const field of Object.keys(confirmed) as Field[]) {
    if (started[field]) continue;
    if (field === "itemId" && customFields.some(key => started[key])) continue;
    if (values.itemId != null && customFields.some(key => key === field)) continue;
    delete confirmed[field];
  }
  return { values, started, confirmed };
}

export function draftFields(draft: GearDraft, current: GearFields): GearFields {
  const fields = { ...current, ...draft.values };
  // Editing custom details expresses an intent to keep the item unlinked, even if a link arrives.
  if (draft.started.itemId === undefined && customFields.some(field => draft.started[field])) fields.itemId = null;
  return fields;
}

export class GearConflict extends Error {
  readonly shown: Partial<GearFields>;

  constructor(current: GearFields, fields: Field[], row: DnD5eInventoryEntry) {
    const describe = (field: Field) => {
      const value = current[field];
      if (field === "itemId" && row.item) return `${row.item.name} (${row.item.source})`;
      if (typeof value === "boolean") return value ? "yes" : "no";
      return value || "none";
    };
    super(fields.map(field => `${labels[field]} changed to “${describe(field)}”.`).join(" ")
      + " Save again to use your changes.");
    this.shown = Object.fromEntries(fields.map(field => [field, current[field]]));
  }
}

/** Called inside the sheet gate, before sending the replacement. Only acknowledge values already shown. */
export function mergeGear(row: DnD5eInventoryEntry | undefined, draft: GearDraft): DnD5eInventoryItem {
  if (!row) throw new Error("This item was removed.");
  const current = gearFields(row);
  const next = draftFields(draft, current);
  if (row.copy && (draft.started.quantity || next.itemId !== current.itemId || draft.started.itemId)) {
    throw new Error("Quantity and catalog link are fixed while attuned, charged or set to a damage type.");
  }

  const conflicts = new Set<Field>();
  const check = (field: Field, base: GearFields) => {
    const expected = draft.confirmed && field in draft.confirmed ? draft.confirmed[field] : base[field];
    if (current[field] !== expected) conflicts.add(field);
  };
  for (const field of Object.keys(draft.started) as Field[]) {
    if (next.itemId !== null && customFields.some(key => key === field)) continue;
    const value = next[field];
    const proposed = (field === "quantity" || field === "chargeCapacity") && value !== ""
      ? String(Number(value)) : typeof value === "string" ? value.trim() : value;
    if (current[field] !== proposed) check(field, draft.started[field]!);
  }
  if (next.itemId !== current.itemId) {
    if (draft.started.itemId) {
      // Linking clears all custom fields, including ones the user never touched.
      if (next.itemId !== null) for (const field of customFields) check(field, draft.started.itemId);
    } else {
      // A new link would discard a custom edit.
      check("itemId", { ...current, itemId: null });
    }
  }
  if (conflicts.size) throw new GearConflict(current, [...conflicts], row);

  const { name, quantity, notes, itemId, category, rarity, requiresAttunement, chargeCapacity } = next;
  return {
    rowId: row.rowId, name: draft.started.name ? name.trim() : row.name, quantity: Number(quantity),
    ...(row.equipped !== undefined ? { equipped: row.equipped } : {}),
    ...(notes.trim() ? { notes: draft.started.notes ? notes.trim() : notes } : {}),
    ...(itemId !== null ? { itemId } : {
      ...(category && { category }),
      ...(rarity && { rarity }),
      ...(requiresAttunement && { requiresAttunement }),
      ...(chargeCapacity && { chargeCapacity: Number(chargeCapacity) }),
    }),
  };
}

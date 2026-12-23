import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import {
  disguiseToEdit, editPublicIdentity, publicIdentities, publicIdentityOf, type IdentityProfile, type PublicIdentity, type PublicIdentityEdit,
} from "shared/domain/encounters/dnd5e/publicIdentity.js";

/** The whole roster as the board holds it. Numbers and what players see depend on every copy, not on this one alone. */
export interface IdentityBasis {
  entities: readonly DnD5eEntity[];
  lastCopyNumber: Record<number, number>;
}

export interface IdentityForm {
  /** The text of the public name field, once the GM has typed in it. */
  name?: string;
  /** Keep the public name. Off returns to the automatic name, which also reveals the creature. */
  keepName: boolean;
  /** The GM's choice for the disguise, once they have touched it. */
  disguised?: boolean;
  icon?: string | null;
}

export interface IdentityPlan {
  /** What to send, or null when the form changes nothing about who players see. */
  edit: PublicIdentityEdit | null;
  /** The copy already has a public name of its own (a custom name, not its automatic number). */
  hasPublicName: boolean;
  /** Players currently see a disguise. */
  before: boolean;
  /** Players will see a disguise once saved. */
  after: boolean;
  /** Offer the disguise switch. Never for a PC, and never for a copy that has nothing to disguise it with. */
  showDisguise: boolean;
  /** A first public name was typed, which starts the copy disguised. */
  startsDisguised: boolean;
  /** The save lifts a disguise. */
  revealing: boolean;
  /** The name players will see after saving, as far as this copy knows it. */
  publicName: string;
}

/** The text a copy starts with in the name field: its public name, or its automatic one. */
export const startingName = (entity: DnD5eEntity) => entity.displayName ?? entity.name;

/** The icon a disguise starts with in the form, as the server would keep it. Null is the plain token. */
export const startingIcon = (entity: DnD5eEntity) => disguiseToEdit(entity)?.icon ?? null;

export function hasPublicName(entity: DnD5eEntity) {
  return !!entity.displayName?.trim() && entity.displayNameSource !== "automatic";
}

/**
 * What one Save of the identity fields sends. Omitted fields keep their saved value, so a rename never
 * flips the disguise unless the GM touched it, and the text of an automatic name is not a new name.
 */
export function planIdentity(entity: DnD5eEntity, form: IdentityForm): IdentityPlan {
  const isPc = entity.role === "pc";
  const had = hasPublicName(entity);
  const before = publicIdentityOf(entity, { name: entity.name, role: entity.role }).disguised;
  const typed = form.name?.trim();
  const returning = had && !form.keepName;
  // Text typed before "Use creature name" is not a name to give, also when the copy lost its public name meanwhile.
  const renamed = form.keepName && !!typed && typed !== startingName(entity).trim();
  const edit: PublicIdentityEdit = {};
  if (returning) edit.name = null;
  else if (renamed) edit.name = typed;

  // Without a choice the server keeps the saved disguise, except that a first public name starts disguised.
  const startsDisguised = !isPc && renamed && !had;
  const implied = returning ? false : startsDisguised ? true : before;
  const showDisguise = !isPc && !returning && (had || renamed || before);
  const choice = showDisguise ? form.disguised : undefined;
  if (choice !== undefined && choice !== implied) edit.disguised = choice;
  const after = isPc ? false : choice ?? implied;
  if (after && form.icon !== undefined && form.icon !== startingIcon(entity)) edit.icon = form.icon;
  return {
    edit: Object.keys(edit).length ? edit : null,
    hasPublicName: had, before, after, showDisguise,
    startsDisguised: startsDisguised && after,
    revealing: before && !after,
    publicName: returning ? entity.name : renamed ? typed : startingName(entity),
  };
}

/**
 * What players will be shown of this copy once the edit is saved, from the same code the server runs: the edit
 * applied to the complete roster, then every identity numbered together. Null when the server would refuse the
 * edit. `visible` is false while the copy stays hidden or in reserve, and then players are shown nothing of it.
 */
export function previewIdentity(basis: IdentityBasis, entity: DnD5eEntity, edit: PublicIdentityEdit | null):
  { visible: false } | { visible: true; identity: PublicIdentity } | null {
  const profiles = new Map<number, IdentityProfile>(basis.entities.map(member => [member.templateId, { name: member.name, role: member.role }]));
  const state = {
    entityStates: basis.entities.map(member => ({ ...member, copyNumber: member.copyNumber ?? 0, affiliation: member.affiliation ?? "enemy", initiativeEntered: member.initiativeEntered ?? true, inReserve: !!member.inReserve })),
    roster: { version: 1 as const, groups: [], nextGroupId: 1, lastCopyNumber: basis.lastCopyNumber, schedule: { actNext: [], remaining: [] } },
  };
  const next = edit ? editPublicIdentity(state, entity.instanceId, edit, profiles) : entity;
  if (!next) return null;
  const members = basis.entities.map(member => member.instanceId !== entity.instanceId ? member : {
    ...member, displayName: next.displayName, displayNameSource: next.displayNameSource, publicIdentity: next.publicIdentity,
  });
  const identity = publicIdentities(members, profiles).get(entity.instanceId);
  return identity ? { visible: true, identity } : { visible: false };
}

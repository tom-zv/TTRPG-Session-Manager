/**
 * What players may learn about who a combatant is, and how a GM edit changes it.
 *
 * A copy with a public name is disguised until the GM records a reveal. HP visibility, hiding, the
 * GM-only label, template art and matching text never decide it. PCs are never disguised.
 */
import type { RosterMember, RosterState } from "./combat/rosterTypes.js";
import type { DnD5eEntityDetails, DnD5eEntityState } from "./entity.js";
import { isVisibleTo } from "./view.js";

export type IdentityProfile = Pick<DnD5eEntityDetails, "name" | "role">;

export type PublicArt =
  /** The usual presentation of the creature or PC. */
  | { kind: "template" }
  /** A plain token that needs no catalog. */
  | { kind: "token" }
  /** Draw the plain token if this key cannot be resolved, never the template's art. */
  | { kind: "icon"; icon: string };

/** A detached value, safe to keep as the identity players knew at one moment. */
export interface PublicIdentity {
  name: string;
  /** Withhold the portrait, stat block, ability text and identifying links at every HP setting. */
  disguised: boolean;
  art: PublicArt;
}

/** Omitted fields keep their saved value. Send `name` only when the GM changed it: typing the text of
 * an automatic name still gives the copy a public name of its own. */
export interface PublicIdentityEdit {
  /** Null returns to the automatic name, which reveals the creature and forgets the chosen icon. */
  name?: string | null;
  disguised?: boolean;
  /** Null returns to the plain token. */
  icon?: string | null;
}

type NamedMember = Pick<DnD5eEntityState, "displayName" | "displayNameSource" | "publicIdentity">;

/** Legacy names without provenance count as public names here, whatever their text. */
function hasPublicName({ displayName, displayNameSource }: NamedMember) {
  return !!displayName?.trim() && displayNameSource !== "automatic";
}

function isDisguised(member: NamedMember, role: IdentityProfile["role"] | undefined) {
  if (role === undefined) return true;
  return role !== "pc" && hasPublicName(member) && member.publicIdentity?.disguised !== false;
}

/** Numbering only, never authority to reveal. Legacy saves can only match the current template name. */
function isNumbered({ displayName, displayNameSource, copyNumber }: DnD5eEntityState, templateName: string) {
  return displayNameSource === "automatic" ||
    (displayNameSource === undefined && displayName === `${templateName} ${copyNumber}`);
}

/**
 * The identity of every combatant players can see, by instance ID. Hidden and reserve copies are
 * absent and leave no gap in the numbers. Pass the whole roster, or the numbers will differ.
 */
export function publicIdentities(
  members: readonly DnD5eEntityState[], profiles: ReadonlyMap<number, IdentityProfile>,
): Map<number, PublicIdentity> {
  const visible = members.filter(member => isVisibleTo({ userId: undefined, isGm: false }, member))
    .sort((a, b) => a.instanceId - b.instanceId);
  const identities = new Map<number, PublicIdentity>();
  const numbered = new Map<number, PublicIdentity[]>();
  for (const member of visible) {
    const { instanceId, templateId, displayName, publicIdentity } = member;
    const profile = profiles.get(templateId);
    const templateName = profile?.name ?? "Unknown";
    const automatic = isNumbered(member, templateName);
    const disguised = isDisguised(member, profile?.role);
    const icon = publicIdentity?.icon;
    const identity: PublicIdentity = {
      name: automatic || !displayName?.trim() ? templateName : displayName,
      disguised,
      art: !disguised ? { kind: "template" } : icon ? { kind: "icon", icon } : { kind: "token" },
    };
    identities.set(instanceId, identity);
    if (automatic) numbered.set(templateId, [...numbered.get(templateId) ?? [], identity]);
  }
  for (const copies of numbered.values()) {
    if (copies.length > 1) copies.forEach((identity, index) => { identity.name += ` ${index + 1}`; });
  }
  return identities;
}

/**
 * The copy as it would be saved, or null when the edit does not fit it. Nothing is mutated, so a
 * preview can be dropped. A first public name starts disguised with the plain token. A recorded
 * choice then survives renames until the copy returns to its automatic name.
 */
export function editPublicIdentity(
  state: Pick<RosterState, "entityStates" | "roster">, instanceId: number, edit: PublicIdentityEdit,
  profiles: ReadonlyMap<number, IdentityProfile>,
): RosterMember | null {
  const member = state.entityStates.find(item => item.instanceId === instanceId);
  const profile = member && profiles.get(member.templateId);
  if (!member || !profile) return null;
  const { name, disguised, icon } = edit;
  const isPc = profile.role === "pc";
  if (isPc && (disguised !== undefined || icon !== undefined)) return null;
  if (name?.trim() === "" || icon?.trim() === "") return null;

  const next = { ...member };
  if (typeof name === "string") {
    next.displayName = name.trim();
    next.displayNameSource = "explicit";
  } else if (name === null && hasPublicName(member)) {
    // The same rule as adding a copy: a lone first copy stays unnumbered until another arrives.
    if ((state.roster.lastCopyNumber[member.templateId] ?? 0) > 1) {
      next.displayName = `${profile.name} ${member.copyNumber}`;
      next.displayNameSource = "automatic";
    } else {
      delete next.displayName;
      delete next.displayNameSource;
    }
  }
  if (isPc) return next;

  if (!hasPublicName(next)) {
    if (disguised || icon) return null;
    // An old reveal must not apply to a later public name.
    delete next.publicIdentity;
    return next;
  }
  if (name === undefined && disguised === undefined && icon === undefined) return next;
  const saved = member.publicIdentity;
  const nextIcon = icon === undefined ? saved?.icon : icon?.trim();
  next.publicIdentity = {
    disguised: disguised ?? saved?.disguised !== false,
    ...(nextIcon && { icon: nextIcon }),
  };
  return next;
}

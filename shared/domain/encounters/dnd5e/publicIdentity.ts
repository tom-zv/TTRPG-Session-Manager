/**
 * What players may learn about who a combatant is, and how a GM edit changes it.
 *
 * A copy with a public name is disguised until the GM records a reveal. HP visibility, hiding, the
 * GM-only label, template art and matching text never decide it. A reused copy can be disguised under its
 * automatic name, which then follows the numbering of its own roster. PCs are never disguised.
 */
import type { RosterChange, RosterMember, RosterState } from "./combat/rosterTypes.js";
import type { DnD5eEncounterState } from "./encounter.js";
import type { DnD5eEntity, DnD5eEntityDetails, DnD5eEntityState } from "./entity.js";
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

/** With the role the combatant had then, which also decides how much of its HP players are shown. */
export type RecordedIdentity = PublicIdentity & { role?: IdentityProfile["role"] };

/** Omitted fields keep their saved value. Send `name` only when the GM changed it: typing the text of
 * an automatic name still gives the copy a public name of its own. */
export interface PublicIdentityEdit {
  /** Null returns to the automatic name, which reveals the creature and forgets the chosen icon. */
  name?: string | null;
  disguised?: boolean;
  /** Null returns to the plain token. */
  icon?: string | null;
}

/** The key of a public icon. Which keys exist is for the catalog that draws them. */
export const isPublicIconKey = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(value);

type NamedMember = Pick<DnD5eEntityState, "displayName" | "displayNameSource" | "publicIdentity">;

/** Legacy names without provenance count as public names here, whatever their text. */
export function hasPublicName({ displayName, displayNameSource }: NamedMember) {
  return !!displayName?.trim() && displayNameSource !== "automatic";
}

/** The disguise a rename or a new choice starts from. What a reveal under the automatic name kept is for the Library
 * alone: a first public name starts with the plain token. */
export function disguiseToEdit(member: NamedMember) {
  return member.publicIdentity?.disguised === false && !hasPublicName(member) ? undefined : member.publicIdentity;
}

function isDisguised(member: NamedMember, role: IdentityProfile["role"] | undefined) {
  if (role === undefined) return true;
  const choice = member.publicIdentity?.disguised;
  return role !== "pc" && (hasPublicName(member) ? choice !== false : choice === true);
}

/** Numbering only, never authority to reveal. Legacy saves can only match the current template name. */
function isNumbered({ displayName, displayNameSource, copyNumber }: DnD5eEntityState, templateName: string) {
  return displayNameSource === "automatic" ||
    (displayNameSource === undefined && displayName === `${templateName} ${copyNumber}`);
}

/** One combatant's identity without a copy number, whether or not players can see it now. */
export function publicIdentityOf(member: DnD5eEntityState, profile: IdentityProfile | undefined): PublicIdentity {
  const { displayName, publicIdentity } = member;
  const templateName = profile?.name ?? "Unknown";
  const disguised = isDisguised(member, profile?.role);
  const icon = publicIdentity?.icon;
  return {
    name: isNumbered(member, templateName) || !displayName?.trim() ? templateName : displayName,
    disguised,
    art: !disguised ? { kind: "template" } : icon ? { kind: "icon", icon } : { kind: "token" },
  };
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
    const { instanceId, templateId } = member;
    const profile = profiles.get(templateId);
    const identity = publicIdentityOf(member, profile);
    identities.set(instanceId, identity);
    if (isNumbered(member, profile?.name ?? "Unknown")) numbered.set(templateId, [...numbered.get(templateId) ?? [], identity]);
  }
  for (const copies of numbered.values()) {
    if (copies.length > 1) copies.forEach((identity, index) => { identity.name += ` ${index + 1}`; });
  }
  return identities;
}

/**
 * A profile for a fight that ended before its identities were kept. The role the fight recorded decides, so a
 * PC is never masked. Without one the template may have become a PC since, which must not lift a disguise.
 */
export function legacyProfile<T extends IdentityProfile>(
  member: DnD5eEntityState, profile: T | undefined, roleThen?: IdentityProfile["role"] | null,
): T | undefined {
  if (!profile) return undefined;
  const role = roleThen ?? (profile.role === "pc" && hasPublicName(member) && member.pcCarryRevision === undefined
    ? "npc" : profile.role);
  return { ...profile, role };
}

/** Whether a player's board of an ended fight cannot tell by itself if someone's public name is a PC's nickname
 * or a disguise. The records of the fight may. */
export function needsRecordedRoles({ phase, finalIdentities, entityStates }: Pick<DnD5eEncounterState, "phase" | "finalIdentities" | "entityStates">,
  profiles: ReadonlyMap<number, IdentityProfile>) {
  return phase === "ended" && !finalIdentities && entityStates.some(member => hasPublicName(member) &&
    !(profiles.get(member.templateId)?.role === "pc" && member.pcCarryRevision !== undefined));
}

/**
 * The identity of everyone on a player's board, in sight or not. Someone out of sight goes without a number,
 * so it never betrays how many there are. An ended fight keeps the identities recorded with its End.
 */
export function playerIdentities(
  { phase, finalIdentities, entityStates }: Pick<DnD5eEncounterState, "phase" | "finalIdentities" | "entityStates">,
  profiles: ReadonlyMap<number, IdentityProfile>, roleThen?: (instanceId: number) => IdentityProfile["role"] | null | undefined,
): Map<number, RecordedIdentity> {
  const ended = phase === "ended";
  const shown = publicIdentities(entityStates, profiles);
  return new Map(entityStates.map(member => {
    const { instanceId, templateId } = member;
    const recorded = ended && finalIdentities?.[instanceId];
    if (recorded) return [instanceId, recorded];
    const profile = ended ? legacyProfile(member, profiles.get(templateId), roleThen?.(instanceId)) : profiles.get(templateId);
    const { disguised, art } = publicIdentityOf(member, profile);
    const name = shown.get(instanceId)?.name ?? publicIdentityOf(member, profile).name;
    return [instanceId, { name, disguised, art, role: profile?.role }];
  }));
}

/** What End records: everyone players could see, under the names they had for them. */
export function finalIdentities(members: readonly DnD5eEntityState[], profiles: ReadonlyMap<number, IdentityProfile>) {
  const templates = new Map(members.map(member => [member.instanceId, member.templateId]));
  return Object.fromEntries([...publicIdentities(members, profiles)].map(([id, identity]): [number, RecordedIdentity] =>
    [id, { ...identity, role: profiles.get(templates.get(id)!)?.role }]));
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

  const staysDisguised = name === undefined && disguised !== false && isDisguised(member, profile.role);
  if (!hasPublicName(next) && !staysDisguised) {
    if (disguised || icon) return null;
    delete next.publicIdentity;
    // The GM only lifted the disguise. What it was stays for the Library, where a copy starts disguised again.
    // Going back to the automatic name forgets it.
    const kept = icon === null ? undefined : member.publicIdentity?.icon;
    if (name === undefined && member.publicIdentity) next.publicIdentity = { disguised: false, ...(kept && { icon: kept }) };
    return next;
  }
  if (name === undefined && disguised === undefined && icon === undefined) return next;
  const saved = disguiseToEdit(member);
  const nextIcon = icon === undefined ? saved?.icon : icon?.trim();
  next.publicIdentity = {
    disguised: disguised ?? saved?.disguised !== false,
    ...(nextIcon && { icon: nextIcon }),
  };
  return next;
}

/** The edit as every replay applies it: all three saved fields, so no later template name can change it. */
export function resolvePublicIdentity(...args: Parameters<typeof editPublicIdentity>): Extract<RosterChange, { type: "identity" }> | null {
  const member = editPublicIdentity(...args);
  if (!member) return null;
  const { instanceId, displayName, displayNameSource, publicIdentity } = member;
  return {
    type: "identity", instanceId, displayName: displayName ?? null, displayNameSource: displayNameSource ?? null,
    publicIdentity: publicIdentity ?? null,
  };
}

/** What a player's board may hold of a disguised creature: the public name, its vitals and what the table
 * rules need. HP visibility still decides whether the vitals are shown. */
export function disguisedDetails(details: DnD5eEntityDetails, name: string): DnD5eEntityDetails {
  const { templateId, createdAt, role, ac, settings, controllerUserIds, controllerRevision } = details;
  return {
    templateId, createdAt, role, ac, settings, controllerUserIds, controllerRevision, name,
    // The combatant has its own HP. The rest are placeholders that no player view draws. An unknown score is not
    // a number, so nothing can work out a modifier from it.
    hp: 0,
    speeds: {}, size: "", alignment: "", source: "", imported: false, locallyEdited: false,
    abilityScores: { str: NaN, dex: NaN, con: NaN, int: NaN, wis: NaN, cha: NaN },
  };
}

/** Copy art is a library key only. Missing identity or an unresolved override never consults template art. */
export function playerIconKey(member: Pick<DnD5eEntity, "identity" | "iconKey">) {
  const identity = member.identity;
  if (!identity) return;
  if (identity.art.kind === "template" && !identity.disguised) return member.iconKey;
  if (identity.art.kind === "icon" && identity.disguised && !identity.art.icon.startsWith("upload:")) return identity.art.icon;
}

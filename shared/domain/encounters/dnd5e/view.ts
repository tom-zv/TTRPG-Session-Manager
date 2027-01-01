/**
 * Who may act on what, and what each person is shown.
 *
 * Acting rules are shared so the server enforces exactly what the client offers (`mayAdjustHp`,
 * `mayRunEntity`, `maySetHpValues`); the server applies them when it executes a command. Display rules
 * are applied by the client only: every client receives the full encounter state, and these
 * functions decide what to draw. They are a table convenience, not a secrecy boundary.
 */
import { fullHpOf, type DnD5eEntity } from "./entity.js";
import type { EntityControllers } from "shared/domain/encounters/coreEntity.js";
import { currentSlot } from "./combat/turnSlots.js";
import { isCounter } from "./combat/turnSpends.js";
import type { RosterState } from "./combat/rosterTypes.js";
import type { EffectApplication, EffectsState } from "./combat/effectsState.js";
import type { AppliedFrom } from "shared/DTO/effects/library.js";
import type { EffectOverrides } from "shared/DTO/effects/types.js";
import type { EncounterSettings } from "./settings.js";

/** The person looking at or acting on an encounter. */
export type EncounterViewer = {
  userId: number | undefined;
  isGm: boolean;
};

/** A GM controls everything; a player controls the entities assigned to them. */
export function controlsEntity(viewer: EncounterViewer, entity: { controllerUserIds?: number[] }): boolean {
  if (viewer.isGm) return true;
  return viewer.userId !== undefined && (entity.controllerUserIds ?? []).includes(viewer.userId);
}

/** A running legacy save has no journal UUID until its first committed action. */
export function turnRunId(encounterId: number, runId: string | null): string {
  return runId ?? `legacy:${encounterId}`;
}

/** Consult all active members, including those omitted from the player's visible rows. */
export function turnAccess(
  state: RosterState,
  viewer: EncounterViewer,
  controllersOf: (templateId: number) => Partial<EntityControllers> | undefined,
) {
  const slot = currentSlot(state);
  if (!slot) return null;
  const byId = new Map(state.entityStates.map(member => [member.instanceId, member]));
  const controllers: EntityControllers[] = [];
  let eligible = true;
  for (const id of slot.memberIds) {
    const member = byId.get(id)!;
    const profile = controllersOf(member.templateId);
    if (!profile?.controllerUserIds || profile.controllerRevision === undefined) return null;
    const { controllerUserIds, controllerRevision } = profile;
    controllers.push({ controllerUserIds: [...controllerUserIds].sort((a, b) => a - b), controllerRevision });
    if (!viewer.isGm && (!isInPlay(member) || controllerUserIds.length !== 1 || !controlsEntity(viewer, profile))) {
      eligible = false;
    }
  }
  return { eligible, controllers };
}

/** Only the GM sees hidden or reserve members. */
export function isVisibleTo(viewer: EncounterViewer, entity: { hidden: boolean; inReserve?: boolean }): boolean {
  return viewer.isGm || (!entity.hidden && !entity.inReserve);
}

/** Everyone sees the reaction of a combatant in sight. The rest of a creature's turn is for the GM and whoever runs it, and what it has used of its stat block for the GM alone. */
export const seesSpend = (viewer: EncounterViewer, kind: string, profile: { role: "pc" | "npc" | "creature"; controllerUserIds?: number[] } | undefined) =>
  viewer.isGm || !isCounter(kind) && (kind === "reaction" || profile?.role === "pc" || (!!profile && controlsEntity(viewer, profile)));

/** What the viewer's roster says about one combatant. Absent means it is not in the roster they can read. */
export type NamedCombatant = {
  hidden: boolean; inReserve?: boolean; name: string; displayName?: string; displayNameSource?: "automatic" | "explicit";
  /** Decides alone when present, as it is on a player's composed board. */
  identity?: { disguised: boolean };
};

const PRESET_SEPARATOR = " \u2014 ";

/**
 * The name of an effect application as this viewer is shown it. Built-in presets are named
 * "<creature> \u2014 <ability>". A player who cannot know the source creature's real name (it is hidden, in
 * reserve, gone from the roster, or disguised) sees only the text after the first
 * separator. A public name that repeats the creature's still hides it, and so does a source the effect had
 * before its tracking changed. The GM, and any other name, are
 * unchanged. Display only: matching keeps the stored name. `templateNameOf`: for a board `effectsForPlayer` has not been over.
 */
export function effectNameFor(
  viewer: EncounterViewer,
  application: Sourced & LeftName,
  combatantOf: (instanceId: number) => NamedCombatant | undefined,
  templateNameOf?: (instanceId: number) => string | undefined,
): string {
  const { name } = application.snapshot;
  if (!hasUnknownSource(viewer, application, combatantOf)) return name;
  const cut = name.indexOf(PRESET_SEPARATOR);
  if (cut < 0) return templateNameOf ? leftName(application, text => withoutCreature(text, namesOf(application, templateNameOf))) : name;
  const ability = name.slice(cut + PRESET_SEPARATOR.length);
  return sourcesOf(application).some(id => combatantOf(id)?.identity?.disguised) ? withoutCreature(ability, [name.slice(0, cut)]) : ability;
}

type Sourced = { source: number | string; formerSources?: number[] };
type LeftName = { preset?: Pick<AppliedFrom, "kind">; snapshot: { name: string; variant?: { name: string } } };

/** The name of what a use left, from its parts: the name of a feature, an item or an action and a variant's can name their creature, a spell's own is everybody's. */
function leftName({ preset, snapshot: { name, variant } }: LeftName, neutral: (text: string) => string) {
  const part = variant && `: ${variant.name}`, joined = !!part && name.endsWith(part);
  const own = joined ? name.slice(0, -part.length) : name;
  return (preset && preset.kind !== "spell" && preset.kind !== "library" ? neutral(own) : own) + (joined ? `: ${neutral(variant.name)}` : "");
}

/** Every combatant this effect came from. Tracking it by hand does not change whose effect it is. */
export const sourcesOf = ({ source, formerSources = [] }: Sourced) => [...(typeof source === "number" ? [source] : []), ...formerSources];

const namesOf = (row: Sourced, templateNameOf: (instanceId: number) => string | undefined) =>
  sourcesOf(row).map(templateNameOf).filter(name => name !== undefined);

type Preset = Sourced & { snapshot: { name: string } };

/** Every name that a text of this effect could give its source away with. */
function creaturesOf(app: Preset, templateNameOf: (instanceId: number) => string | undefined) {
  const cut = app.snapshot.name.indexOf(PRESET_SEPARATOR);
  return [...(cut >= 0 ? [app.snapshot.name.slice(0, cut)] : []), ...namesOf(app, templateNameOf)];
}

function neutralText({ snapshot: { name } }: Preset, creatures: readonly string[], text: string) {
  const cut = name.indexOf(PRESET_SEPARATOR), own = cut + PRESET_SEPARATOR.length;
  return withoutCreature(cut >= 0 && text.startsWith(name.slice(0, own)) ? text.slice(own) : text, creatures);
}

/** A text that an effect's rules keep as stored, as whoever has this board may read it. */
export const shownText = (app: Pick<EffectApplication, "source" | "snapshot" | "unnamed">, text: string) =>
  app.unnamed ? neutralText(app, app.unnamed, text) : text;

const NAMELESS = "Something";

/** How this viewer reads an effect as the reason of a number: its name and its texts. Only for showing. No rule may read them again. */
export function reasonReader(viewer: EncounterViewer, combatantOf: (instanceId: number) => NamedCombatant | undefined,
  templateNameOf: (instanceId: number) => string | undefined) {
  return (app: EffectApplication): { name: string; text: (stored: string) => string } => {
    if (!hasUnknownSource(viewer, app, combatantOf)) return { name: app.snapshot.name, text: stored => stored };
    const creatures = creaturesOf(app, templateNameOf), name = effectNameFor(viewer, app, combatantOf);
    // The name of a spell is everybody's.
    return { name: app.preset?.kind === "spell" || withoutCreature(name, creatures) === name ? name : NAMELESS, text: stored => neutralText(app, creatures, stored) };
  };
}

/** Whether the effect came from a creature this viewer cannot know, so nothing may confirm which one. Never for the GM. */
export function hasUnknownSource(viewer: EncounterViewer, application: Sourced,
  combatantOf: (instanceId: number) => NamedCombatant | undefined) {
  return !viewer.isGm && sourcesOf(application).some(id => isUnknown(viewer, combatantOf(id)));
}

function isUnknown(viewer: EncounterViewer, source: NamedCombatant | undefined) {
  return !source || !isVisibleTo(viewer, source) || (source.identity?.disguised ??
    (source.displayNameSource === "explicit" || (!!source.displayName && source.displayName !== source.name)));
}

// Words a creature's name can share with the rules of its effect.
const RULE_WORDS = new Set(["acid", "bludgeoning", "cold", "fire", "force", "lightning", "necrotic", "piercing", "poison",
  "psychic", "radiant", "slashing", "thunder", "death", "magic", "shield", "spell", "turn", "with"]);
const escaped = (text: string) => text.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);

/** The text with every full or partial mention of these creatures made neutral: "the worm" as well as "the Purple Worm". */
export function withoutCreature(text: string, creatures: readonly string[]): string {
  const names = creatures.flatMap(name => [name, ...name.split(/[^\p{L}\p{N}]+/u).filter(word => word.length > 3 && !RULE_WORDS.has(word.toLowerCase()))])
    .filter(name => name.trim()).sort((a, b) => b.length - a.length);
  if (!names.length) return text;
  const mention = new RegExp(String.raw`(?<![\p{L}\p{N}])(an? )?(?:${names.map(escaped).join("|")})(s?)(?![\p{L}\p{N}])`, "giu");
  return text.replaceAll(mention, (match: string, article: string | undefined, plural: string, at: number) => {
    const neutral = (article ? "a " : "") + "creature" + (plural && "s");
    const opens = at === 0 || /[.!?]\s$/.test(text.slice(0, at));
    return opens && /^\p{Lu}/u.test(match) ? neutral[0].toUpperCase() + neutral.slice(1) : neutral;
  });
}

/**
 * Omit a creature's later steps and end notices, and the GM's Heightened target IDs. Keep every list, even when empty,
 * so that the parts of an operation still fit each other. Return the same object when there is nothing to cut.
 */
export function withoutCreatureUses<T extends Pick<EffectsState, "applications" | "followUps">>(effects: T): T {
  const ofCreature = ({ active }: Pick<EffectApplication, "active">) => !!active?.byCreature;
  const { applications, followUps } = effects;
  const privateUse = (row: Pick<EffectApplication, "active">) => ofCreature(row) || !!row.active?.heightened;
  const marked = (app: EffectApplication) => app.recipients.some(row => row.heightened);
  if (!applications.some(app => privateUse(app) || marked(app)) && !followUps?.some(privateUse)) return effects;
  const publicUse = ({ heightened: _chosen, ...use }: NonNullable<EffectApplication["active"]>) => use;
  return { ...effects, applications: applications.map(app => {
    if (!privateUse(app) && !marked(app)) return app;
    const rest = { ...app };
    if (ofCreature(app)) delete rest.active;
    else if (app.active?.heightened) rest.active = publicUse(app.active);
    if (marked(app)) rest.recipients = app.recipients.map(({ heightened: _chosen, ...row }) => row);
    return rest;
  }), ...(followUps && { followUps: followUps.filter(row => !ofCreature(row)).map(row => row.active.heightened ? { ...row, active: publicUse(row.active) } : row) }) };
}

/**
 * The effects as a player reads them. An effect whose source creature is not theirs to know keeps its rules, but
 * its reminders, reference and variant no longer name that creature, and neither does the name of a use that left it.
 * What it changes stays as stored, since rules read it: `shownText` puts it in words.
 * A preset's stored name stays for matching (`effectNameFor`). `templateNameOf` gives the source's real name, which the effect's own name may not.
 */
export function effectsForPlayer(effects: EffectsState, combatantOf: (instanceId: number) => NamedCombatant | undefined,
  templateNameOf: (instanceId: number) => string | undefined): EffectsState {
  const unknown = (row: Sourced) => hasUnknownSource({ userId: undefined, isGm: false }, row, combatantOf);
  /** What the use is called and says of its end, in the effect that keeps it and in the notice that it ended. */
  const projectUse = <T extends NonNullable<EffectApplication["active"]>>(active: T, neutral: (text: string) => string): T => {
    const { owner, rules, rules: { effect } } = active;
    return { ...active, ...(owner.kind !== "spell" && { owner: { ...owner, name: neutral(owner.name) } }),
      ...(effect?.afterwards && { rules: { ...rules, effect: { ...effect, afterwards: neutral(effect.afterwards) } } }) };
  };
  const known = withoutCreatureUses(effects);
  const applications = known.applications.map(app => {
    const { snapshot } = app;
    if (!unknown(app)) return app;
    const cut = snapshot.name.indexOf(PRESET_SEPARATOR);
    const unnamed = creaturesOf(app, templateNameOf);
    const neutral = (text: string) => neutralText(app, unnamed, text);
    const project = <T extends Pick<EffectOverrides, "reminders" | "reference">>(rules: T): T => ({
      ...rules,
      ...(rules.reminders && { reminders: rules.reminders.map(reminder => ({ ...reminder, text: neutral(reminder.text) })) }),
      ...(rules.reference && { reference: neutral(rules.reference) }),
    });
    return {
      ...app, unnamed,
      ...(app.active && { active: projectUse(app.active, neutral) }),
      snapshot: { ...project(snapshot), ...(cut < 0 && { name: leftName(app, neutral) }),
        ...(snapshot.description && { description: neutral(snapshot.description) }),
        ...(snapshot.variant && { variant: { ...snapshot.variant, name: neutral(snapshot.variant.name) } }) },
      recipients: app.recipients.map(recipient => ({ ...recipient, overrides: project(recipient.overrides) })),
    };
  });
  const followUps = known.followUps?.map(row => unknown(row) ? { ...row, active: projectUse(row.active, text => withoutCreature(text, namesOf(row, templateNameOf))) } : row);
  return { ...effects, applications, ...(followUps && { followUps }) };
}

/**
 * The table policy for players. A GM may do anything; a player only acts on the current
 * encounter while its combat runs (the server checks "current"; `running` here is the phase), and
 * only on entities in play: visible, deployed and outside the grave. A buried entity is out of the fight
 * for players until the GM restores it.
 * - With at least one entity in play that they control, a player may damage or heal any entity in
 *   play. A player with none only watches.
 * - Initiative: their own entities in play.
 * - Current HP, temporary HP and death saves: their own entities in play whose HP they see exactly
 *   (every PC). An NPC whose HP is concealed (`visibility.monsterHp` status or hidden) takes values
 *   from the GM only; its player may still damage or heal it by an amount.
 * - Maximum HP and other administrative edits stay with the GM. A player's current HP never exceeds
 *   the maximum (`dnd5eEventAuth.ts`), since raising current HP above it would raise the maximum.
 */
export type ActingContext<TEntity extends PolicyEntity> = {
  isGm: boolean;
  running: boolean;
  /** Whether the viewer controls this entity. */
  controls: (entity: TEntity) => boolean;
  /** How much of this entity's HP the viewer is shown (`hpDisplayFor`). */
  hpDisplay: (entity: TEntity) => HpDisplay;
};

type PolicyEntity = { hidden: boolean; inGrave: boolean; inReserve?: boolean };

/** In the fight for players: visible, deployed and outside the grave. */
export function isInPlay(entity: PolicyEntity): boolean {
  return !entity.hidden && !entity.inGrave && !entity.inReserve;
}

/** Whether a player has a combatant of their own in play, which lets them deal damage and heal. */
export function hasControlledCombatant<TEntity extends PolicyEntity>(
  context: ActingContext<TEntity>,
  entities: readonly TEntity[],
): boolean {
  return entities.some((entity) => isInPlay(entity) && context.controls(entity));
}

/** `damage` and `heal`. */
export function mayAdjustHp<TEntity extends PolicyEntity>(
  context: ActingContext<TEntity>,
  entities: readonly TEntity[],
  target: TEntity,
): boolean {
  if (context.isGm) return true;
  return context.running && isInPlay(target) && hasControlledCombatant(context, entities);
}

/** `setInitiative`. */
export function mayRunEntity<TEntity extends PolicyEntity>(context: ActingContext<TEntity>, target: TEntity): boolean {
  if (context.isGm) return true;
  return context.running && isInPlay(target) && context.controls(target);
}

/** `setCurrentHp`, `setTempHp` and `setDeathSaves`: running the entity, with its HP shown exactly. */
export function maySetHpValues<TEntity extends PolicyEntity>(context: ActingContext<TEntity>, target: TEntity): boolean {
  if (context.isGm) return true;
  return mayRunEntity(context, target) && context.hpDisplay(target) === "exact";
}

/** How much of an entity's HP a viewer is shown. */
export type HpDisplay = "exact" | "status" | "hidden";

/**
 * Exact for the GM and for every player character. For NPCs and creatures the encounter's
 * `visibility.monsterHp` setting decides, also for a player who controls one.
 */
export function hpDisplayFor(
  viewer: EncounterViewer,
  entity: { role: string },
  settings: EncounterSettings
): HpDisplay {
  if (viewer.isGm || entity.role === "pc") return "exact";
  return settings.visibility.monsterHp;
}

/** The rough state shown in place of numbers. Bloodied means at or below half of maximum HP. */
export type HpStatus = "healthy" | "bloodied" | "down";

export const HP_STATUS_LABEL: Record<HpStatus, string> = {
  healthy: "Healthy",
  bloodied: "Bloodied",
  down: "Down",
};

export function getHpStatus(entity: Pick<DnD5eEntity, "currentHp" | "maxHp" | "fullHp">): HpStatus {
  if (entity.currentHp <= 0) return "down";
  return entity.currentHp * 2 <= fullHpOf(entity) ? "bloodied" : "healthy";
}

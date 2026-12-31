import { CAMPAIGN_AUTOMATION, type CampaignAutomation } from "shared/DTO/campaigns/types.js";
import {
  readKnownSettings,
  resolveSettings,
  validateSettingsPatch,
  type ResolvedSettings,
  type SettingsPatch,
} from "../settings.js";

/** Also used to read and validate legacy personal defaults. */
export const ENCOUNTER_SETTINGS = {
  automation: {
    zeroHpTransfer: {
      type: "enum",
      values: ["manual", "auto"],
      defaultValue: "manual",
      label: "Automatically move defeated entities to the grave",
      help: "Applies to future drops to 0 HP. PCs and NPCs using death saves stay in initiative.",
    },
  },
  // What players are shown. Every client holds the full state; these are display rules
  // (see view.ts), not a way to keep the data from a player's browser.
  visibility: {
    monsterHp: {
      type: "enum",
      values: ["exact", "status", "hidden"],
      valueLabels: { exact: "Exact numbers", status: "Healthy / Bloodied / Down", hidden: "Nothing" },
      defaultValue: "status",
      label: "What players see of NPC and creature HP",
      help: "Players always see exact HP for player characters. AC and stat blocks follow the same rule: shown only with exact numbers.",
    },
  },
} as const;

/** Per-entity-template settings, shared by every copy of the entity. */
export const ENTITY_SETTINGS = {
  combat: {
    deathSaves: {
      type: "boolean",
      defaultValue: false,
      label: "Use death saves",
      help: "Changes this NPC everywhere, including existing encounters.",
    },
    reactions: {
      type: "count",
      min: 1,
      max: 9,
      defaultValue: 1,
      label: "Reactions per round",
      help: "Changes this creature everywhere, including existing encounters.",
    },
  },
  compendium: {
    featured: {
      type: "boolean",
      defaultValue: false,
      label: "Featured NPC",
      help: "A recurring NPC, listed under Featured NPCs in the Compendium.",
    },
  },
} as const;

const BOARD_SETTINGS = {
  ...ENCOUNTER_SETTINGS,
  automation: { ...ENCOUNTER_SETTINGS.automation, ...CAMPAIGN_AUTOMATION.automation },
};

/** Campaign reads fill every rule. Existing snapshots can still omit the six booleans. */
export type CampaignSettings = ResolvedSettings<typeof BOARD_SETTINGS>;
export const resolveCampaignSettings = (value?: unknown): CampaignSettings =>
  resolveSettings(BOARD_SETTINGS, value);

// Old snapshots omit the campaign leaves. Missing rules retain the original enabled behaviour.
export type EncounterSettings = ResolvedSettings<typeof ENCOUNTER_SETTINGS> & { automation: Partial<CampaignAutomation> };
export type EncounterSettingsPatch = SettingsPatch<typeof BOARD_SETTINGS>;
/** Stored sparsely; an absent value means the default. */
export type EntitySettings = SettingsPatch<typeof ENTITY_SETTINGS>;

export const validateEncounterSettingsPatch = (value: unknown): EncounterSettingsPatch =>
  validateSettingsPatch(BOARD_SETTINGS, value);

export const validateEntitySettingsPatch = (value: unknown): EntitySettings =>
  validateSettingsPatch(ENTITY_SETTINGS, value);

/**
 * Stored entity settings as the schema knows them, still sparse. Unknown leaves and invalid values
 * are dropped, so a template read can be saved back or copied without the validator refusing it.
 */
export const readEntitySettings = (value: unknown): EntitySettings =>
  readKnownSettings(ENTITY_SETTINGS, value);

export const resolveEncounterSettings = (value?: unknown): EncounterSettings => {
  const personal = resolveSettings(ENCOUNTER_SETTINGS, value);
  const { automation } = readKnownSettings(CAMPAIGN_AUTOMATION, value);
  return { ...personal, automation: { ...personal.automation, ...automation } };
};

/** Featured applies to NPCs only; the setting is kept when the role changes, but has no effect. */
export function isFeaturedNpc(entity: { role: string; settings?: EntitySettings }): boolean {
  return entity.role === "npc" && entity.settings?.compendium?.featured === true;
}

/** How many reactions it has by itself from one start of its turn to the next. A player character has one. */
export function ownReactions(entity: { role?: string; settings?: EntitySettings }): number {
  return entity.role === "pc" ? 1 : entity.settings?.combat?.reactions ?? ENTITY_SETTINGS.combat.reactions.defaultValue;
}

/** PCs always use death saves, NPCs when enabled, creatures never. */
export function usesDeathSaves(entity: { role: string; settings?: EntitySettings }): boolean {
  return entity.role === "pc" || (entity.role === "npc" && entity.settings?.combat?.deathSaves === true);
}

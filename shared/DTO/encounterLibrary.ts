import type { PrepPick } from "../domain/encounters/dnd5e/combat/rosterRequest.js";
import type { EncounterPrepTemplate } from "./encounterPrep.js";
import type { EffectRef } from "./effects/library.js";
import type { EffectOverrides } from "./effects/types.js";
import type { ReminderPlan } from "../domain/encounters/dnd5e/combat/encounterSchedule.js";

/** One keyed entry per copy, in prep order. Group initiative belongs to the group. */
export interface CompositionMember extends Omit<PrepPick, "quantity" | "group"> {
  key: string;
  templateName: string;
  role: EncounterPrepTemplate["role"];
  groupKey?: string;
}

export interface CompositionGroup {
  key: string;
  name: string;
  rollerKey: string;
  initiative?: PrepPick["initiative"];
}

/** Only source and target clocks are portable. Never persist live instance anchors. */
export type StartingEffect = (
  /** `variantKey` null: the GM chose the effect itself, where a spell asks for it or a part of it. */
  | { type: "preset"; effect: EffectRef; castLevel?: number; variantKey?: string | null }
  | { type: "manual"; name: string }
) & {
  source: "manual" | "environment" | { key: string };
  targets: { key: string; overrides?: EffectOverrides }[];
  overrides?: EffectOverrides;
};

/** A private reminder as the GM wrote it. The link lists the members of its reserve entry by local key. */
export interface CompositionReminder extends Omit<ReminderPlan, "link"> {
  link?: string[];
}

export interface CompositionDefinition {
  kind: "squad" | "template";
  name: string;
  tags?: string[];
  members: CompositionMember[];
  groups?: CompositionGroup[];
  effects?: StartingEffect[];
  /** Only in a template. */
  reminders?: CompositionReminder[];
}

export interface EncounterComposition extends CompositionDefinition {
  id: number;
  campaignId: number | null;
  revision: number;
  /** Review renamed templates, changed roles and edited presets before reuse. */
  changed: boolean;
}

export interface CompositionEdit {
  revision: number;
  patch: Partial<CompositionDefinition>;
}

export interface CompositionDuplicate {
  revision: number;
  destinationCampaignId: number | null;
  name?: string;
}

export interface EncounterNotes {
  /** Zero until the first write. Clearing text keeps the revision. */
  revision: number;
  text: string;
}

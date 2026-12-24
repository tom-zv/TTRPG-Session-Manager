import { SystemType } from "./coreEncounter.js";
import type { 
  DnD5eEntityDetails, 
  DnD5eEntitySummary
} from "./dnd5e/entity.js";

/** Server-owned assignment returned by the GM controller endpoint and full template reads. */
export interface EntityControllers {
  controllerUserIds: number[];
  controllerRevision: number;
}

export interface CoreEntity extends Partial<EntityControllers> {
  templateId: number; // ID of the base entity template/details
  name: string;
  imageUrl?: string;
  createdAt: string;
}

// Helper types to extract entity types based on system
export type EntityDetailsBySystem<T extends SystemType> = T extends 'dnd5e' ? DnD5eEntityDetails : CoreEntity;
export type EntitySummaryBySystem<T extends SystemType> = T extends 'dnd5e' ? DnD5eEntitySummary : CoreEntity;

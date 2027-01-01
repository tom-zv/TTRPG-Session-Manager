import type { PcCatalogKind } from "shared/DTO/pcCatalog/types.js";
import { CHANGE_HOSTS, type ChangeHost } from "shared/domain/dnd5e/changeForm.js";
import { CLASS_KINDS } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";

/** Where the changes of an option are written. Only what a class can own has a class level to go by. */
export const optionHost = (host: "feature" | "ownFeature", kind: PcCatalogKind): ChangeHost =>
  CLASS_KINDS.includes(kind) || kind === "optionalFeature" ? CHANGE_HOSTS[host] : { ...CHANGE_HOSTS[host], grows: undefined };

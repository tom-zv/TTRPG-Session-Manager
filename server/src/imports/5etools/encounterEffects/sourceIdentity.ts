import { editionOf } from "../convert/pcChoicePools.js";
import { asString, isRecord } from "../convert/primitives.js";
import type { UpstreamRecord } from "../convert/copy.js";

export const coreSources = ["XPHB", "XDMG", "XMM"];

export function recordName(origin: string, record: UpstreamRecord) {
  return asString(origin === "itemType" || origin === "itemProperty" ? record.abbreviation : record.name)?.trim();
}

export function recordSource(record: UpstreamRecord) {
  return asString(record.source ?? (isRecord(record.inherits) ? record.inherits.source : undefined));
}

// Copy pointers identify the authored record without its edition metadata.
// Feature names recur across classes, subclasses and levels. Keep the authored
// owner tuple, never a position in a file, even for nested alternatives.
export function copyKey(origin: string, record: UpstreamRecord) {
  const parts: unknown[] = [recordSource(record), origin];
  if (origin === "subclass" || origin === "classFeature" || origin === "subclassFeature") {
    parts.push(record.className, record.classSource);
  }
  if (origin === "subclassFeature") parts.push(record.subclassShortName, record.subclassSource);
  if (origin === "classFeature" || origin === "subclassFeature") parts.push(record.level);
  parts.push(recordName(origin, record));
  return parts.map(part => encodeURIComponent(String(part ?? "").trim().toLowerCase())).join("|");
}

export function sourceIdentity(origin: string, record: UpstreamRecord) {
  return `${editionOf(record, recordSource(record) ?? "") ?? ""}|${copyKey(origin, record)}`;
}

export function childIdentity(parentId: string, section: string, name: string) {
  return `${parentId}/${encodeURIComponent(section)}/${encodeURIComponent(name.trim().toLowerCase())}`;
}

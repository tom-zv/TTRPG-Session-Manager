import { ValidationError } from "./HttpErrors.js";

export function parseId(value: unknown, label: string): number {
  const id = typeof value === "number" ? value : typeof value === "string" && /^\d+$/.test(value) ? Number(value) : NaN;
  if (!Number.isSafeInteger(id) || id <= 0) throw new ValidationError(`Invalid ${label}`);
  return id;
}

export function parseEntityId(id: string | undefined): number {
  const entityId = Number(id);
  if (!Number.isSafeInteger(entityId) || entityId <= 0) {
    throw new ValidationError("Entity ID must be a positive integer");
  }
  return entityId;
}

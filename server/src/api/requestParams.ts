import { ValidationError } from "./HttpErrors.js";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Body IDs must be numbers. Path parameters arrive as strings. */
export function isId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function parseId(value: unknown, label: string): number {
  const id = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  if (!isId(id)) throw new ValidationError(`Invalid ${label}`);
  return id;
}

export function parseEntityId(id: string | undefined): number {
  const entityId = Number(id);
  if (!Number.isSafeInteger(entityId) || entityId <= 0) {
    throw new ValidationError("Entity ID must be a positive integer");
  }
  return entityId;
}

import type { AiDeviceDTO } from "shared/DTO/ai/types.js";
import type { AiDeviceDB } from "./types.js";

export const deviceToDto = (device: AiDeviceDB, currentId: number | null): AiDeviceDTO => ({
  id: device.id,
  label: device.label,
  current: device.id === currentId,
  addedAt: device.added_at.toISOString(),
  lastUsedAt: device.last_used_at.toISOString(),
  trustedUntil: device.trusted_until.toISOString(),
});

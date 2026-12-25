/** Tries since the last right one, of one device or of all browsers without one. */
interface Tries {
  failed_tries: number;
  closed_until: Date | null;
}

export interface AiLockDB extends Tries {
  user_id: number;
  password_hash: string;
  code_secret: Buffer;
  last_code_step: number;
}

export interface AiDeviceDB extends Tries {
  id: number;
  user_id: number;
  label: string;
  added_at: Date;
  last_used_at: Date;
  trusted_until: Date;
}

export interface AiUnlockDB {
  device_id: number;
  unlocked_until: Date;
}

export interface DraftRecoveryScope {
  accountId: string;
  vaultId: string;
}

export interface DraftRecoveryRecord {
  version: 1;
  accountId: string;
  vaultId: string;
  draftId: string;
  path: string;
  saved: string;
  baseHash: string;
  draft: string;
  revision: number;
  updatedAt: number;
}

export type DraftRecoveryInput = Omit<DraftRecoveryRecord, "version">;

export interface DraftRecoveryError {
  kind: "quota" | "unavailable" | "malformed" | "stale" | "unknown";
  message: string;
}

export type DraftRecoveryResult<T> =
  | { ok: true; value: T; malformedCount?: number; malformedDraftIds?: string[] }
  | { ok: false; error: DraftRecoveryError };

export interface StorageLike {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface DraftRecoveryStore {
  list(scope: DraftRecoveryScope): DraftRecoveryResult<DraftRecoveryRecord[]>;
  read(scope: DraftRecoveryScope, draftId: string): DraftRecoveryResult<DraftRecoveryRecord | null>;
  checkpoint(input: DraftRecoveryInput): DraftRecoveryResult<DraftRecoveryRecord>;
  removeIfRevision(
    scope: DraftRecoveryScope,
    draftId: string,
    expectedRevision: number,
  ): DraftRecoveryResult<boolean>;
  remove(scope: DraftRecoveryScope, draftId: string): DraftRecoveryResult<boolean>;
}

const STORAGE_PREFIX = "ttrpg:notes:draft:v1:";

const scopePrefix = (scope: DraftRecoveryScope) =>
  `${STORAGE_PREFIX}${encodeURIComponent(scope.accountId)}:${encodeURIComponent(scope.vaultId)}:`;

const recordKey = (scope: DraftRecoveryScope, draftId: string) =>
  `${scopePrefix(scope)}${encodeURIComponent(draftId)}`;

const cloneRecord = (record: DraftRecoveryRecord): DraftRecoveryRecord => ({
  version: 1,
  accountId: record.accountId,
  vaultId: record.vaultId,
  draftId: record.draftId,
  path: record.path,
  saved: record.saved,
  baseHash: record.baseHash,
  draft: record.draft,
  revision: record.revision,
  updatedAt: record.updatedAt,
});

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const isStorageLike = (value: unknown): value is StorageLike =>
  isObject(value)
  && typeof value.length === "number"
  && typeof value.key === "function"
  && typeof value.getItem === "function"
  && typeof value.setItem === "function"
  && typeof value.removeItem === "function";

const isDraftRecoveryRecord = (
  value: unknown,
  key: string,
  scope: DraftRecoveryScope,
): value is DraftRecoveryRecord => {
  if (!isObject(value)) return false;
  return value.version === 1
    && typeof value.accountId === "string"
    && typeof value.vaultId === "string"
    && typeof value.draftId === "string"
    && typeof value.path === "string"
    && typeof value.saved === "string"
    && typeof value.baseHash === "string"
    && typeof value.draft === "string"
    && typeof value.revision === "number"
    && Number.isFinite(value.revision)
    && typeof value.updatedAt === "number"
    && Number.isFinite(value.updatedAt)
    && value.accountId === scope.accountId
    && value.vaultId === scope.vaultId
    && key === recordKey(scope, value.draftId);
};

const parseRecord = (
  serialized: string,
  key: string,
  scope: DraftRecoveryScope,
): DraftRecoveryRecord | null => {
  try {
    const parsed: unknown = JSON.parse(serialized);
    return isDraftRecoveryRecord(parsed, key, scope) ? cloneRecord(parsed) : null;
  } catch {
    return null;
  }
};

const errorMessage = (error: unknown): string => {
  try {
    if (error instanceof Error && error.message) return error.message;
    return String(error);
  } catch {
    return "Unknown storage error";
  }
};

const unavailableFailure = <T>(error: unknown): DraftRecoveryResult<T> => ({
  ok: false,
  error: { kind: "unavailable", message: errorMessage(error) },
});

const storageFailure = <T>(error: unknown): DraftRecoveryResult<T> => {
  let kind: DraftRecoveryError["kind"] = "unknown";
  try {
    if (isObject(error)) {
      const { name, code } = error;
      if (
        name === "QuotaExceededError"
        || name === "NS_ERROR_DOM_QUOTA_REACHED"
        || code === 22
        || code === 1014
      ) {
        kind = "quota";
      } else if (name === "SecurityError") {
        kind = "unavailable";
      }
    }
  } catch {
    kind = "unknown";
  }
  return { ok: false, error: { kind, message: errorMessage(error) } };
};

const resolveStorage = (
  getStorage: () => StorageLike,
): DraftRecoveryResult<StorageLike> => {
  try {
    const storage: unknown = getStorage();
    if (!isStorageLike(storage)) {
      throw new Error("Browser draft storage is unavailable");
    }
    return { ok: true, value: storage };
  } catch (error) {
    return unavailableFailure(error);
  }
};

const malformedFailure = <T>(): DraftRecoveryResult<T> => ({
  ok: false,
  error: { kind: "malformed", message: "Draft recovery record is malformed" },
});

const compareRecords = (a: DraftRecoveryRecord, b: DraftRecoveryRecord): number => {
  if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt ? -1 : 1;
  if (a.path !== b.path) return a.path < b.path ? -1 : 1;
  if (a.draftId !== b.draftId) return a.draftId < b.draftId ? -1 : 1;
  return 0;
};

export function createDraftRecoveryStore(
  getStorage: () => StorageLike = () => window.localStorage,
): DraftRecoveryStore {
  return {
    list(scope) {
      const resolved = resolveStorage(getStorage);
      if (!resolved.ok) return resolved;
      try {
        const storage = resolved.value;
        const prefix = scopePrefix(scope);
        const records: DraftRecoveryRecord[] = [];
        let malformedCount = 0;
        const malformedDraftIds: string[] = [];
        for (let index = 0; index < storage.length; index += 1) {
          const key = storage.key(index);
          if (key === null || !key.startsWith(prefix)) continue;
          const serialized = storage.getItem(key);
          if (serialized === null) continue;
          const record = parseRecord(serialized, key, scope);
          if (record === null) {
            malformedCount += 1;
            try {
              malformedDraftIds.push(decodeURIComponent(key.slice(prefix.length)));
            } catch (error) {
              if (!(error instanceof URIError)) throw error;
            }
          } else {
            records.push(record);
          }
        }
        records.sort(compareRecords);
        return malformedCount === 0
          ? { ok: true, value: records }
          : { ok: true, value: records, malformedCount, malformedDraftIds };
      } catch (error) {
        return storageFailure(error);
      }
    },

    read(scope, draftId) {
      const resolved = resolveStorage(getStorage);
      if (!resolved.ok) return resolved;
      try {
        const key = recordKey(scope, draftId);
        const serialized = resolved.value.getItem(key);
        if (serialized === null) return { ok: true, value: null };
        const record = parseRecord(serialized, key, scope);
        return record === null
          ? malformedFailure()
          : { ok: true, value: cloneRecord(record) };
      } catch (error) {
        return storageFailure(error);
      }
    },

    checkpoint(input) {
      const resolved = resolveStorage(getStorage);
      if (!resolved.ok) return resolved;
      try {
        const scope = { accountId: input.accountId, vaultId: input.vaultId };
        const key = recordKey(scope, input.draftId);
        const record: DraftRecoveryRecord = {
          version: 1,
          accountId: input.accountId,
          vaultId: input.vaultId,
          draftId: input.draftId,
          path: input.path,
          saved: input.saved,
          baseHash: input.baseHash,
          draft: input.draft,
          revision: input.revision,
          updatedAt: input.updatedAt,
        };
        if (!isDraftRecoveryRecord(record, key, scope)) return malformedFailure();

        const serializedExisting = resolved.value.getItem(key);
        if (serializedExisting !== null) {
          const existing = parseRecord(serializedExisting, key, scope);
          if (existing !== null && existing.revision > input.revision) {
            return {
              ok: false,
              error: {
                kind: "stale",
                message: `Stored draft revision ${existing.revision} is newer than revision ${input.revision}`,
              },
            };
          }
        }
        resolved.value.setItem(key, JSON.stringify(record));
        return { ok: true, value: cloneRecord(record) };
      } catch (error) {
        return storageFailure(error);
      }
    },

    removeIfRevision(scope, draftId, expectedRevision) {
      const resolved = resolveStorage(getStorage);
      if (!resolved.ok) return resolved;
      try {
        const storage = resolved.value;
        const key = recordKey(scope, draftId);
        const serialized = storage.getItem(key);
        if (serialized === null) return { ok: true, value: false };
        const record = parseRecord(serialized, key, scope);
        if (record === null || record.revision !== expectedRevision) {
          return { ok: true, value: false };
        }
        storage.removeItem(key);
        return { ok: true, value: true };
      } catch (error) {
        return storageFailure(error);
      }
    },

    remove(scope, draftId) {
      const resolved = resolveStorage(getStorage);
      if (!resolved.ok) return resolved;
      try {
        const storage = resolved.value;
        const key = recordKey(scope, draftId);
        if (storage.getItem(key) === null) return { ok: true, value: false };
        storage.removeItem(key);
        return { ok: true, value: true };
      } catch (error) {
        return storageFailure(error);
      }
    },
  };
}

export const draftRecoveryStore = createDraftRecoveryStore();
export default draftRecoveryStore;

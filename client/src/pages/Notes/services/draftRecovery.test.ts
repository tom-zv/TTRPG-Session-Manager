import { afterEach, describe, expect, test, vi } from "vitest";
import {
  createDraftRecoveryStore,
  type DraftRecoveryInput,
  type DraftRecoveryResult,
  type StorageLike,
} from "./draftRecovery.js";

class MemoryStorage implements StorageLike {
  private readonly values = new Map<string, string>();
  writeError: unknown = null;

  get length(): number {
    return this.values.size;
  }

  key(index: number): string | null {
    return [...this.values.keys()][index] ?? null;
  }

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    if (this.writeError !== null) throw this.writeError;
    this.values.set(key, value);
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }

  setRaw(key: string, value: string): void {
    this.values.set(key, value);
  }

  keys(): string[] {
    return [...this.values.keys()];
  }
}

const scope = { accountId: "gm:primary", vaultId: "vault:campaign" };
const prefix = "ttrpg:notes:draft:v1:gm%3Aprimary:vault%3Acampaign:";
const keyFor = (draftId: string) => `${prefix}${encodeURIComponent(draftId)}`;

const input = (overrides: Partial<DraftRecoveryInput> = {}): DraftRecoveryInput => ({
  accountId: scope.accountId,
  vaultId: scope.vaultId,
  draftId: "draft-1",
  path: "Prep/Session.md",
  saved: "saved text",
  baseHash: "base-hash",
  draft: "edited text",
  revision: 1,
  updatedAt: 100,
  ...overrides,
});

const valueOf = <T>(result: DraftRecoveryResult<T>): T => {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("draft recovery persistence", () => {
  test("Round-trips original bytes, mixed line endings and an empty dirty draft across store instances.", () => {
    const storage = new MemoryStorage();
    const store = createDraftRecoveryStore(() => storage);
    const original = "\uFEFF# Session\r\nFirst\rSecond\nLast";
    const edited = "\uFEFF# Session\r\nFirst revised\rSecond\nLast";

    const textRecord = valueOf(store.checkpoint(input({ saved: original, draft: edited })));
    const emptyRecord = valueOf(store.checkpoint(input({
      draftId: "empty-draft",
      saved: "text",
      draft: "",
      revision: 4,
      updatedAt: 200,
    })));

    textRecord.draft = "mutated return value";
    const freshStore = createDraftRecoveryStore(() => storage);
    const recovered = valueOf(freshStore.read(scope, "draft-1"));
    expect(recovered).toEqual({
      version: 1,
      ...input({ saved: original, draft: edited }),
    });
    expect(valueOf(freshStore.read(scope, "empty-draft"))).toEqual({
      version: 1,
      ...input({
        draftId: "empty-draft",
        saved: "text",
        draft: "",
        revision: 4,
        updatedAt: 200,
      }),
    });
    expect(emptyRecord.draft).toBe("");
  });

  test("Keeps two draft ids for one path independent through list, read and remove.", () => {
    const storage = new MemoryStorage();
    const store = createDraftRecoveryStore(() => storage);
    valueOf(store.checkpoint(input({ draftId: "first:draft", revision: 2, updatedAt: 200 })));
    valueOf(store.checkpoint(input({ draftId: "second:draft", revision: 3, updatedAt: 100 })));

    expect(storage.keys().sort()).toEqual([
      keyFor("first:draft"),
      keyFor("second:draft"),
    ]);
    expect(valueOf(store.list(scope)).map(record => record.draftId)).toEqual([
      "first:draft",
      "second:draft",
    ]);
    expect(valueOf(store.read(scope, "first:draft"))?.revision).toBe(2);
    expect(valueOf(store.remove(scope, "first:draft"))).toBe(true);
    expect(valueOf(store.read(scope, "first:draft"))).toBeNull();
    expect(valueOf(store.read(scope, "second:draft"))?.revision).toBe(3);
  });

  test("Isolates list and read by account and vault.", () => {
    const storage = new MemoryStorage();
    const store = createDraftRecoveryStore(() => storage);
    valueOf(store.checkpoint(input({ draftId: "wanted" })));
    valueOf(store.checkpoint(input({
      accountId: "another-account",
      draftId: "other-account",
    })));
    valueOf(store.checkpoint(input({
      vaultId: "another-vault",
      draftId: "other-vault",
    })));

    expect(valueOf(store.list(scope)).map(record => record.draftId)).toEqual(["wanted"]);
    expect(valueOf(store.read(scope, "other-account"))).toBeNull();
    expect(valueOf(store.read({ ...scope, vaultId: "another-vault" }, "other-vault"))?.draft)
      .toBe("edited text");
  });

  test("Does not let stale removals or out-of-order checkpoints replace a newer record.", () => {
    const storage = new MemoryStorage();
    const store = createDraftRecoveryStore(() => storage);
    valueOf(store.checkpoint(input({
      draftId: "shared",
      draft: "newer",
      revision: 8,
      updatedAt: 300,
    })));
    valueOf(store.checkpoint(input({ draftId: "keep", draft: "separate", revision: 2 })));

    const staleCheckpoint = store.checkpoint(input({
      draftId: "shared",
      draft: "older",
      revision: 7,
      updatedAt: 400,
    }));
    expect(staleCheckpoint).toEqual({
      ok: false,
      error: { kind: "stale", message: expect.any(String) },
    });
    expect(valueOf(store.read(scope, "shared"))?.draft).toBe("newer");
    const equal = input({
      draftId: "shared",
      draft: "equal revision replacement",
      revision: 8,
      updatedAt: 500,
    });
    expect(store.checkpoint(equal)).toEqual({
      ok: true,
      value: { version: 1, ...equal },
    });
    expect(valueOf(store.read(scope, "shared"))).toEqual({ version: 1, ...equal });
    expect(valueOf(store.removeIfRevision(scope, "shared", 7))).toBe(false);
    expect(valueOf(store.read(scope, "shared"))?.draft).toBe("equal revision replacement");
    expect(valueOf(store.removeIfRevision(scope, "shared", 8))).toBe(true);
    expect(valueOf(store.read(scope, "keep"))?.draft).toBe("separate");
  });

  test("Sorts records deterministically by recency, path and draft id.", () => {
    const storage = new MemoryStorage();
    const store = createDraftRecoveryStore(() => storage);
    valueOf(store.checkpoint(input({
      draftId: "z",
      path: "b.md",
      updatedAt: 200,
    })));
    valueOf(store.checkpoint(input({
      draftId: "b",
      path: "a.md",
      updatedAt: 200,
    })));
    valueOf(store.checkpoint(input({
      draftId: "a",
      path: "a.md",
      updatedAt: 200,
    })));
    valueOf(store.checkpoint(input({
      draftId: "newest",
      path: "z.md",
      updatedAt: 300,
    })));

    expect(valueOf(store.list(scope)).map(record => record.draftId))
      .toEqual(["newest", "a", "b", "z"]);
    const listed = valueOf(store.list(scope));
    listed[0]!.draft = "changed outside storage";
    expect(valueOf(store.read(scope, "newest"))?.draft).toBe("edited text");
  });

  test("Reports malformed scoped draft ids and removes them without touching valid siblings.", () => {
    const storage = new MemoryStorage();
    const store = createDraftRecoveryStore(() => storage);
    valueOf(store.checkpoint(input({ draftId: "valid" })));
    storage.setRaw(keyFor("broken-json"), "{not json");
    storage.setRaw(keyFor("wrong-schema"), JSON.stringify({
      version: 1,
      accountId: scope.accountId,
      vaultId: scope.vaultId,
      draftId: "wrong-schema",
      path: "Prep/Session.md",
      saved: "saved",
      baseHash: "hash",
      draft: "draft",
      revision: Number.POSITIVE_INFINITY,
      updatedAt: 1,
    }));
    const undecodableKey = `${prefix}%E0%A4%A`;
    storage.setRaw(undecodableKey, "also corrupt");
    const unrelatedKey = "unrelated-key";
    storage.setRaw(unrelatedKey, "{leave me alone");

    const listed = store.list(scope);
    expect(listed).toEqual({
      ok: true,
      value: [expect.objectContaining({ draftId: "valid" })],
      malformedCount: 3,
      malformedDraftIds: ["broken-json", "wrong-schema"],
    });
    expect(store.read(scope, "broken-json")).toEqual({
      ok: false,
      error: { kind: "malformed", message: expect.any(String) },
    });
    expect(valueOf(store.removeIfRevision(scope, "broken-json", 1))).toBe(false);
    expect(valueOf(store.remove(scope, "broken-json"))).toBe(true);
    expect(storage.getItem(keyFor("broken-json"))).toBeNull();
    expect(valueOf(store.read(scope, "valid"))?.draftId).toBe("valid");
    expect(storage.getItem(keyFor("wrong-schema"))).not.toBeNull();
    expect(storage.getItem(undecodableKey)).toBe("also corrupt");
    expect(storage.getItem(unrelatedKey)).toBe("{leave me alone");
  });

  test("Replaces an existing malformed record with a valid checkpoint.", () => {
    const storage = new MemoryStorage();
    const store = createDraftRecoveryStore(() => storage);
    storage.setRaw(keyFor("recover"), "{not json");

    const replacement = input({
      draftId: "recover",
      draft: "recovered draft",
      revision: 2,
    });
    expect(store.checkpoint(replacement)).toEqual({
      ok: true,
      value: { version: 1, ...replacement },
    });
    expect(valueOf(createDraftRecoveryStore(() => storage).read(scope, "recover")))
      .toEqual({ version: 1, ...replacement });
    expect(createDraftRecoveryStore(() => storage).list(scope)).toEqual({
      ok: true,
      value: [{ version: 1, ...replacement }],
    });
  });

  test("Reports a missing conditional removal without error or changes to siblings.", () => {
    const storage = new MemoryStorage();
    const store = createDraftRecoveryStore(() => storage);
    valueOf(store.checkpoint(input({ draftId: "sibling" })));

    expect(store.removeIfRevision(scope, "missing", 1)).toEqual({
      ok: true,
      value: false,
    });
    expect(valueOf(store.read(scope, "sibling"))).toEqual({
      version: 1,
      ...input({ draftId: "sibling" }),
    });
  });

  test.each([
    ["quota name", Object.assign(new Error("No room"), { name: "QuotaExceededError" })],
    ["legacy quota name", Object.assign(new Error("No room"), { name: "NS_ERROR_DOM_QUOTA_REACHED" })],
    ["quota code 22", Object.assign(new Error("No room"), { code: 22 })],
    ["quota code 1014", Object.assign(new Error("No room"), { code: 1014 })],
  ])("Reports a structured quota error for %s without changing the input.", (_label, error) => {
    const storage = new MemoryStorage();
    storage.writeError = error;
    const store = createDraftRecoveryStore(() => storage);
    const callerInput = Object.freeze(input({ draftId: "quota-draft" }));
    const before = { ...callerInput };

    expect(store.checkpoint(callerInput)).toEqual({
      ok: false,
      error: { kind: "quota", message: "No room" },
    });
    expect(callerInput).toEqual(before);
    expect(valueOf(store.read(scope, "quota-draft"))).toBeNull();
  });

  test("Preserves an existing valid recovery record when a later write exceeds quota.", () => {
    const storage = new MemoryStorage();
    const store = createDraftRecoveryStore(() => storage);
    const initial = input({
      draftId: "quota-existing",
      draft: "last good draft",
      revision: 1,
    });
    valueOf(store.checkpoint(initial));
    storage.writeError = Object.assign(
      new Error("No room for revision 2"),
      { name: "QuotaExceededError" },
    );

    expect(store.checkpoint(input({
      draftId: "quota-existing",
      draft: "unsaved newer draft",
      revision: 2,
    }))).toEqual({
      ok: false,
      error: { kind: "quota", message: "No room for revision 2" },
    });
    const freshStore = createDraftRecoveryStore(() => storage);
    expect(freshStore.read(scope, "quota-existing")).toEqual({
      ok: true,
      value: { version: 1, ...initial },
    });
    expect(freshStore.list(scope)).toEqual({
      ok: true,
      value: [{ version: 1, ...initial }],
    });
  });

  test("Returns unavailable when even accessing window.localStorage throws SecurityError.", () => {
    const securityError = Object.assign(new Error("Storage denied"), { name: "SecurityError" });
    const storageGetter = vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
      throw securityError;
    });
    const store = createDraftRecoveryStore();

    expect(store.list(scope)).toEqual({
      ok: false,
      error: { kind: "unavailable", message: "Storage denied" },
    });
    expect(storageGetter).toHaveBeenCalledOnce();
  });

  test("Returns structured unavailable and unknown write errors without changing caller data.", () => {
    const unavailableStorage = new MemoryStorage();
    const unavailable = Object.assign(new Error("Access denied"), { name: "SecurityError" });
    unavailableStorage.writeError = unavailable;
    const unavailableStore = createDraftRecoveryStore(() => unavailableStorage);
    const unavailableInput = input({ draftId: "security" });
    expect(unavailableStore.checkpoint(unavailableInput)).toEqual({
      ok: false,
      error: { kind: "unavailable", message: "Access denied" },
    });
    expect(unavailableInput).toEqual(input({ draftId: "security" }));

    const unknownStorage = new MemoryStorage();
    unknownStorage.writeError = new Error("Write exploded");
    const unknownStore = createDraftRecoveryStore(() => unknownStorage);
    const unknownInput = input({ draftId: "unknown" });
    expect(unknownStore.checkpoint(unknownInput)).toEqual({
      ok: false,
      error: { kind: "unknown", message: "Write exploded" },
    });
    expect(unknownInput).toEqual(input({ draftId: "unknown" }));
  });
});

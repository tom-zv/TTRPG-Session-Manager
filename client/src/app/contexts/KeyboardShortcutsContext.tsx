import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  hasOpenModalDialog,
  isEditableTarget,
  isInsideMenuOverlay,
  isInteractiveTarget,
  isModifierKey,
  matchesBinding,
  matchesChordPrefix,
  matchesChordSecond,
  shouldSkipInteractiveTarget,
  type ChordHintOption,
  type ShortcutDisplayGroup,
  type ShortcutGroup,
} from "src/services/keyboard/shortcuts.js";

const CHORD_HUD_DELAY_MS = 160;
const CHORD_TIMEOUT_MS = 1500;

export interface PendingChordState {
  prefix: string;
  visible: boolean;
  options: readonly ChordHintOption[];
}

interface ShortcutRegistrySnapshot {
  groups: readonly ShortcutDisplayGroup[];
  pendingChord: PendingChordState | null;
}

function bindingSignature(group: ShortcutGroup): string {
  if (!group.enabled) return `${group.id}:off`;
  const parts = group.shortcuts
    .filter((shortcut) => !shortcut.hidden)
    .map((shortcut) => {
      const keys = shortcut.bindings
        .map((b) =>
          b.chord
            ? `chord:${b.chord[0]}>${b.chord[1]}`
            : `${b.ctrlOrMeta ? "c" : ""}${b.alt ? "a" : ""}${b.shift ? "s" : ""}:${b.code ?? b.key ?? ""}`,
        )
        .join("|");
      return `${shortcut.id}:${shortcut.section}:${shortcut.label}:${shortcut.chordLabel ?? ""}:${keys}`;
    });
  return `${group.id}:${group.title}:${group.priority ?? 0}:${parts.join(";")}`;
}

function buildDisplayGroups(groups: Map<string, ShortcutGroup>): readonly ShortcutDisplayGroup[] {
  const active: ShortcutDisplayGroup[] = [];
  for (const group of groups.values()) {
    if (!group.enabled) continue;
    const items = group.shortcuts
      .filter((shortcut) => !shortcut.hidden)
      .map((shortcut) => ({
        id: shortcut.id,
        label: shortcut.label,
        section: shortcut.section,
        bindings: shortcut.bindings,
      }));
    if (items.length === 0) continue;
    active.push({
      id: group.id,
      title: group.title,
      priority: group.priority ?? 0,
      items,
    });
  }
  active.sort((a, b) => b.priority - a.priority || a.title.localeCompare(b.title));
  return active;
}

class ShortcutRegistry {
  private groups = new Map<string, ShortcutGroup>();
  private signatures = new Map<string, string>();
  private listeners = new Set<() => void>();
  private pendingChord: PendingChordState | null = null;
  private snapshot: ShortcutRegistrySnapshot = { groups: [], pendingChord: null };

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): ShortcutRegistrySnapshot => this.snapshot;

  upsert(group: ShortcutGroup): void {
    this.groups.set(group.id, group);
    const nextSig = bindingSignature(group);
    if (this.signatures.get(group.id) === nextSig) return;
    this.signatures.set(group.id, nextSig);
    this.emit();
  }

  remove(id: string): void {
    if (!this.groups.delete(id)) return;
    this.signatures.delete(id);
    this.emit();
  }

  setPendingChord(chord: PendingChordState | null): void {
    const prev = this.pendingChord;
    if (
      prev === chord ||
      (prev && chord && prev.prefix === chord.prefix && prev.visible === chord.visible && prev.options.length === chord.options.length)
    ) {
      return;
    }
    this.pendingChord = chord;
    this.emit();
  }

  getActiveGroupsSorted(): ShortcutGroup[] {
    const active: ShortcutGroup[] = [];
    for (const group of this.groups.values()) {
      if (group.enabled) active.push(group);
    }
    active.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
    return active;
  }

  getChordOptions(prefix: string): ChordHintOption[] {
    const seen = new Set<string>();
    const options: ChordHintOption[] = [];
    for (const group of this.getActiveGroupsSorted()) {
      for (const shortcut of group.shortcuts) {
        for (const binding of shortcut.bindings) {
          if (!binding.chord) continue;
          if (binding.chord[0].toLowerCase() !== prefix.toLowerCase()) continue;
          const second = binding.chord[1].toLowerCase();
          if (seen.has(second)) continue;
          seen.add(second);
          options.push({
            key: binding.chord[1],
            label: shortcut.chordLabel ?? shortcut.label,
          });
        }
      }
    }
    return options;
  }

  private emit(): void {
    this.snapshot = {
      groups: buildDisplayGroups(this.groups),
      pendingChord: this.pendingChord,
    };
    for (const listener of this.listeners) listener();
  }
}

interface KeyboardShortcutsContextValue {
  registry: ShortcutRegistry;
  helpOpen: boolean;
  openHelp: () => void;
  closeHelp: () => void;
  toggleHelp: () => void;
  setHelpDialogElement: (element: HTMLElement | null) => void;
}

const KeyboardShortcutsContext = createContext<KeyboardShortcutsContextValue | null>(null);

export const KeyboardShortcutsProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [registry] = useState(() => new ShortcutRegistry());
  const [helpOpen, setHelpOpen] = useState(false);
  const helpOpenRef = useRef(helpOpen);
  const helpDialogElRef = useRef<HTMLElement | null>(null);
  const pendingPrefixRef = useRef<string | null>(null);
  const hudTimerRef = useRef<number | null>(null);
  const expireTimerRef = useRef<number | null>(null);

  useEffect(() => {
    helpOpenRef.current = helpOpen;
  }, [helpOpen]);

  const clearPendingChord = useCallback(() => {
    if (hudTimerRef.current !== null) {
      window.clearTimeout(hudTimerRef.current);
      hudTimerRef.current = null;
    }
    if (expireTimerRef.current !== null) {
      window.clearTimeout(expireTimerRef.current);
      expireTimerRef.current = null;
    }
    if (pendingPrefixRef.current !== null) {
      pendingPrefixRef.current = null;
      registry.setPendingChord(null);
    }
  }, [registry]);

  const openHelp = useCallback(() => {
    clearPendingChord();
    setHelpOpen(true);
  }, [clearPendingChord]);

  const closeHelp = useCallback(() => {
    setHelpOpen(false);
  }, []);

  const toggleHelp = useCallback(() => {
    clearPendingChord();
    setHelpOpen((current) => !current);
  }, [clearPendingChord]);

  const setHelpDialogElement = useCallback((element: HTMLElement | null) => {
    helpDialogElRef.current = element;
  }, []);

  useEffect(() => {
    const startChord = (prefix: string, options: ChordHintOption[]) => {
      clearPendingChord();
      pendingPrefixRef.current = prefix;
      registry.setPendingChord({ prefix, visible: false, options });
      hudTimerRef.current = window.setTimeout(() => {
        hudTimerRef.current = null;
        if (pendingPrefixRef.current === prefix) {
          registry.setPendingChord({ prefix, visible: true, options });
        }
      }, CHORD_HUD_DELAY_MS);
      expireTimerRef.current = window.setTimeout(() => {
        clearPendingChord();
      }, CHORD_TIMEOUT_MS);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (isModifierKey(event.key)) return;

      const editable = isEditableTarget(event.target);
      const inMenu = isInsideMenuOverlay(event.target);

      // `?` toggles the shortcuts cheatsheet even while the cheatsheet itself is open.
      if (
        !editable &&
        !inMenu &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        event.key === "?" &&
        pendingPrefixRef.current === null
      ) {
        if (helpOpenRef.current) {
          event.preventDefault();
          setHelpOpen(false);
          return;
        }
        if (!hasOpenModalDialog()) {
          event.preventDefault();
          clearPendingChord();
          setHelpOpen(true);
          return;
        }
      }

      // If any modal dialog is open, do not trigger page or global shortcuts behind it.
      if (hasOpenModalDialog()) {
        clearPendingChord();
        return;
      }

      // Complete or cancel a pending two-key chord.
      const pendingPrefix = pendingPrefixRef.current;
      if (pendingPrefix !== null) {
        clearPendingChord();
        if (event.key === "Escape") {
          event.preventDefault();
          return;
        }
        if (editable || inMenu) return;

        for (const group of registry.getActiveGroupsSorted()) {
          for (const shortcut of group.shortcuts) {
            for (const binding of shortcut.bindings) {
              if (!binding.chord) continue;
              if (binding.chord[0].toLowerCase() !== pendingPrefix.toLowerCase()) continue;
              if (!matchesChordSecond(event, binding.chord[1])) continue;
              const result = shortcut.action(event);
              if (result !== false) {
                event.preventDefault();
                return;
              }
            }
          }
        }
        // Swallow unrecognized plain letter after a chord prefix so typos do not fire single-key actions.
        if (!event.ctrlKey && !event.metaKey && !event.altKey && event.key.length === 1) {
          event.preventDefault();
        }
        return;
      }

      if (inMenu) return;

      const activeGroups = registry.getActiveGroupsSorted();
      const interactive = isInteractiveTarget(event.target);

      // Check for single-stroke shortcuts first.
      for (const group of activeGroups) {
        for (const shortcut of group.shortcuts) {
          for (const binding of shortcut.bindings) {
            if (binding.chord) continue;
            if (editable && !(binding.allowInInput ?? shortcut.allowInInput)) continue;
            if (!matchesBinding(event, binding)) continue;
            if (interactive && !editable && shouldSkipInteractiveTarget(shortcut, binding)) continue;
            const result = shortcut.action(event);
            if (result !== false) {
              event.preventDefault();
              return;
            }
          }
        }
      }

      // Otherwise check if this key begins an active chord (e.g. `g`).
      if (!editable && !event.repeat && event.key.length === 1) {
        const prefix = event.key.toLowerCase();
        if (matchesChordPrefix(event, prefix)) {
          const options = registry.getChordOptions(prefix);
          if (options.length > 0) {
            event.preventDefault();
            startChord(prefix, options);
          }
        }
      }
    };

    const handleCancel = () => clearPendingChord();

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("pointerdown", handleCancel);
    window.addEventListener("blur", handleCancel);
    return () => {
      clearPendingChord();
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("pointerdown", handleCancel);
      window.removeEventListener("blur", handleCancel);
    };
  }, [clearPendingChord, registry]);

  const value = useMemo<KeyboardShortcutsContextValue>(
    () => ({
      registry,
      helpOpen,
      openHelp,
      closeHelp,
      toggleHelp,
      setHelpDialogElement,
    }),
    [registry, helpOpen, openHelp, closeHelp, toggleHelp, setHelpDialogElement],
  );

  return (
    <KeyboardShortcutsContext.Provider value={value}>
      {children}
    </KeyboardShortcutsContext.Provider>
  );
};

export function useKeyboardShortcutsContext(): KeyboardShortcutsContextValue | null {
  return useContext(KeyboardShortcutsContext);
}

export function useShortcutRegistrySnapshot(): ShortcutRegistrySnapshot {
  const ctx = useContext(KeyboardShortcutsContext);
  const fallback = useMemo<ShortcutRegistrySnapshot>(() => ({ groups: [], pendingChord: null }), []);
  return useSyncExternalStore(
    ctx ? ctx.registry.subscribe : () => () => {},
    ctx ? ctx.registry.getSnapshot : () => fallback,
    () => fallback,
  );
}

/**
 * Registers a scoped group of keyboard shortcuts with the app-wide registry.
 * Safe to call inside pages that stay mounted while hidden: pass `enabled: isActive`.
 */
export function useKeyboardShortcuts(group: ShortcutGroup): void {
  const ctx = useContext(KeyboardShortcutsContext);
  const registry = ctx?.registry;
  const groupId = group.id;

  useEffect(() => {
    if (!registry) return;
    registry.upsert(group);
  });

  useEffect(() => {
    if (!registry) return;
    return () => registry.remove(groupId);
  }, [registry, groupId]);
}

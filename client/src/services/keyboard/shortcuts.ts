export type ShortcutSection = "view" | "navigation" | "global";

export interface ShortcutBinding {
  /** Key matched against `event.key` (case-insensitive for letters). Ignored when `chord` is set. */
  key?: string;
  /** Physical key matched against `event.code` (useful for Alt+Shift combos on macOS). */
  code?: string;
  /** Two-key sequence such as `["g", "s"]` ("press g, then s"). */
  chord?: readonly [string, string];
  ctrlOrMeta?: boolean;
  shift?: boolean;
  alt?: boolean;
  /** Override `ShortcutDefinition.allowInInput` for this specific binding (e.g. Ctrl+K alongside `/`). */
  allowInInput?: boolean;
}

export interface ShortcutDefinition {
  id: string;
  /** Primary binding and optional aliases (e.g. `["/", "Ctrl+K"]`). */
  bindings: readonly ShortcutBinding[];
  /** Human-readable action description shown in the shortcuts modal. */
  label: string;
  /** Short hint shown in the chord HUD (only for chord shortcuts). */
  chordLabel?: string;
  /** Section grouping in the shortcuts modal. */
  section: ShortcutSection;
  /** Run when matched. Return `false` to decline handling and allow lower-priority shortcuts. */
  action: (event: KeyboardEvent) => boolean | void;
  /** Allow firing while focus is in an input/textarea/select/contentEditable. */
  allowInInput?: boolean;
  /**
   * When false, do not fire if focus is on an interactive control (button, link, tab, etc.).
   * Defaults to true for letters/modifiers, and false for Space and Enter.
   */
  allowOnInteractive?: boolean;
  /** Hide from the shortcuts help dialog (e.g. redundant alias or background helper). */
  hidden?: boolean;
}

export interface ShortcutGroup {
  id: string;
  /** Heading for "view" shortcuts (e.g. "Sound Manager", "Live Encounter"). */
  title: string;
  /** Higher priority runs first when multiple active groups bind the same key. */
  priority?: number;
  /** Only active groups handle events and appear in the shortcuts help dialog. */
  enabled: boolean;
  shortcuts: readonly ShortcutDefinition[];
}

export interface ShortcutDisplayItem {
  id: string;
  label: string;
  section: ShortcutSection;
  bindings: readonly ShortcutBinding[];
}

export interface ShortcutDisplayGroup {
  id: string;
  title: string;
  priority: number;
  items: readonly ShortcutDisplayItem[];
}

export interface ChordHintOption {
  key: string;
  label: string;
}

const NON_EDITABLE_INPUT_TYPES = new Set(["button", "submit", "reset"]);

/** True when the event target is an element where typing belongs to the control itself. */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target.tagName === "TEXTAREA" || target.tagName === "SELECT") return true;
  if (target.tagName === "INPUT") {
    const type = (target as HTMLInputElement).type.toLowerCase();
    return !NON_EDITABLE_INPUT_TYPES.has(type);
  }
  return false;
}

const INTERACTIVE_SELECTOR = [
  "a[href]",
  "button",
  "summary",
  "input",
  "select",
  "textarea",
  "[contenteditable='true']",
  "[contenteditable='']",
  "[role='button']",
  "[role='link']",
  "[role='tab']",
  "[role='menuitem']",
  "[role='menuitemradio']",
  "[role='menuitemcheckbox']",
  "[role='option']",
  "[role='checkbox']",
  "[role='radio']",
  "[role='switch']",
  "[role='slider']",
  "[role='combobox']",
].join(",");

/** True when the event target is a natively or ARIA-interactive element. */
export function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.closest(INTERACTIVE_SELECTOR) !== null;
}

/** True when focus is inside an open popup menu or picker that owns its own keyboard navigation. */
export function isInsideMenuOverlay(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.closest("[role='menu'], [data-picker-unsaved]") !== null;
}

/** True when a modal dialog (either native `<dialog>` via showModal or custom `aria-modal="true"`) is open. */
export function hasOpenModalDialog(excludeElement?: HTMLElement | null): boolean {
  const modals = document.querySelectorAll<HTMLElement>("dialog:modal, [role='dialog'][aria-modal='true']");
  for (const modal of modals) {
    if (excludeElement && modal === excludeElement) continue;
    return true;
  }
  return false;
}

/** True when the key is a bare modifier key (Shift, Control, Alt, Meta). */
export function isModifierKey(key: string): boolean {
  return key === "Shift" || key === "Control" || key === "Alt" || key === "Meta";
}

function normalizeKey(key: string): string {
  return key.length === 1 ? key.toLowerCase() : key;
}

/**
 * Characters produced with Shift on standard layouts (e.g. `?`, `>`, `<`, `!`) do not require
 * matching `shift: false` because Shift is what produces the character itself.
 */
const SHIFT_PRODUCED_SYMBOLS = new Set(["?", ">", "<", "!", "@", "#", "$", "%", "^", "&", "*", "(", ")", "_", "+", "{", "}", "|", ":", "\"", "~"]);

/** Match a single-stroke (non-chord) binding against a KeyboardEvent. */
export function matchesBinding(event: KeyboardEvent, binding: ShortcutBinding): boolean {
  if (binding.chord) return false;

  const wantCtrlOrMeta = binding.ctrlOrMeta === true;
  const hasCtrlOrMeta = event.ctrlKey || event.metaKey;
  if (wantCtrlOrMeta !== hasCtrlOrMeta) return false;

  const wantAlt = binding.alt === true;
  if (wantAlt !== event.altKey) return false;

  if (binding.code) {
    const wantShift = binding.shift === true;
    if (wantShift !== event.shiftKey) return false;
    return event.code === binding.code;
  }

  if (!binding.key) return false;
  const eventKey = event.key;

  if (SHIFT_PRODUCED_SYMBOLS.has(binding.key)) {
    return eventKey === binding.key;
  }

  const wantShift = binding.shift === true;
  if (wantShift !== event.shiftKey) return false;

  return normalizeKey(eventKey) === normalizeKey(binding.key);
}

/** Match the first key of a chord (must have no modifiers). */
export function matchesChordPrefix(event: KeyboardEvent, prefix: string): boolean {
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return false;
  return normalizeKey(event.key) === normalizeKey(prefix);
}

/** Match the second key of a chord (must have no Ctrl/Meta/Alt). */
export function matchesChordSecond(event: KeyboardEvent, second: string): boolean {
  if (event.ctrlKey || event.metaKey || event.altKey) return false;
  if (SHIFT_PRODUCED_SYMBOLS.has(second)) return event.key === second;
  if (event.shiftKey) return false;
  return normalizeKey(event.key) === normalizeKey(second);
}

export function isApplePlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const platform = nav.userAgentData?.platform ?? navigator.platform ?? "";
  return /mac|iphone|ipad|ipod/i.test(platform);
}

const KEY_LABELS: Record<string, string> = {
  ArrowLeft: "←",
  ArrowRight: "→",
  ArrowUp: "↑",
  ArrowDown: "↓",
  Enter: "Enter",
  Escape: "Esc",
  " ": "Space",
  Space: "Space",
  Backspace: "⌫",
  Delete: "Del",
  Tab: "Tab",
};

function formatSingleKey(key: string): string {
  if (KEY_LABELS[key]) return KEY_LABELS[key];
  if (key.length === 1 && /[a-z]/i.test(key)) return key.toUpperCase();
  return key;
}

/**
 * Formats a binding into display tokens for `<KeyHint>`.
 * Chords return `{ kind: "chord", parts: ["G", "S"] }`; combos return `{ kind: "combo", parts: ["Ctrl", "K"] }`.
 */
export function formatBindingTokens(
  binding: ShortcutBinding,
  apple = isApplePlatform(),
): { kind: "chord" | "combo"; parts: string[] } {
  if (binding.chord) {
    return {
      kind: "chord",
      parts: [formatSingleKey(binding.chord[0]), formatSingleKey(binding.chord[1])],
    };
  }
  const parts: string[] = [];
  if (binding.ctrlOrMeta) parts.push(apple ? "⌘" : "Ctrl");
  if (binding.alt) parts.push(apple ? "⌥" : "Alt");
  if (binding.shift) parts.push("Shift");
  if (binding.code && /^Key[A-Z]$/.test(binding.code)) {
    parts.push(binding.code.slice(3));
  } else if (binding.key) {
    parts.push(formatSingleKey(binding.key));
  }
  return { kind: "combo", parts };
}

/** Formats a binding as plain text for tooltips (e.g. `g then s`, `Shift+←`, `Ctrl+K`). */
export function formatBindingText(binding: ShortcutBinding, apple = isApplePlatform()): string {
  const formatted = formatBindingTokens(binding, apple);
  if (formatted.kind === "chord") {
    return `${formatted.parts[0].toLowerCase()} then ${formatted.parts[1].toLowerCase()}`;
  }
  return formatted.parts.join("+");
}

/** Whether a shortcut should skip firing when focus sits on an interactive element. */
export function shouldSkipInteractiveTarget(shortcut: ShortcutDefinition, binding: ShortcutBinding): boolean {
  if (shortcut.allowOnInteractive === false) return true;
  if (shortcut.allowOnInteractive === true) return false;
  return binding.key === " " || binding.key === "Enter";
}

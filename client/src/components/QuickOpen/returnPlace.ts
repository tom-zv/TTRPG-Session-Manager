/** The way back from what the box opened: one place, kept in memory. */
export interface ReturnPlace {
  /** Path and search. */
  address: string;
  /** The open entry's name, when a loaded list had it. */
  label?: string;
}

type Section = "compendium" | "notes";

export interface ReturnMemory {
  place: ReturnPlace | null;
  /** The section the box last looked something up in, while the GM stays there. */
  chain: Section | null;
}

export const emptyMemory: ReturnMemory = { place: null, chain: null };

const SECTION_NAMES: Record<string, string> = {
  "": "Home",
  "sound-manager": "Sound Manager",
  "encounter-manager": "Encounter Manager",
  compendium: "Compendium",
  notes: "Notes",
  gallery: "Gallery",
  campaigns: "Campaigns",
};

const sectionOf = (address: string) => address.split("?")[0].split("/")[1] ?? "";

const lookupSection = (address: string): Section | null => {
  const section = sectionOf(address);
  return section === "compendium" || section === "notes" ? section : null;
};

export const sectionName = (address: string) => SECTION_NAMES[sectionOf(address)] ?? "the last page";

/** The key of the entry an address shows, as far as the address says. */
export function entryKeyFor(address: string): string | null {
  const [pathname, search = ""] = address.split("?");
  const params = new URLSearchParams(search);
  const [, section, , encounterId] = pathname.split("/");
  if (section === "encounter-manager") return encounterId ? `encounter:${encounterId}` : null;
  if (section === "notes") return params.has("note") ? `note:${params.get("note")}` : null;
  if (section !== "compendium") return null;
  for (const name of ["entity", "spell", "item"]) {
    const id = params.get(name);
    if (id) return `${name}:${id}`;
  }
  return null;
}

/**
 * Opening `target` from `here`. A lookup made from a page the box opened keeps the place the GM
 * first left; opening an encounter is a move, so the place left becomes the way back.
 */
export function opened(memory: ReturnMemory, here: ReturnPlace, target: string): ReturnMemory {
  if (target === here.address) return memory;
  const chain = lookupSection(target);
  const kept = chain !== null && memory.chain === sectionOf(here.address) ? memory.place : null;
  return { place: kept ?? here, chain };
}

/** A lookup chain ends when the GM leaves the section the box last opened. */
export function movedTo(memory: ReturnMemory, address: string): ReturnMemory {
  return memory.chain !== null && memory.chain !== sectionOf(address) ? { ...memory, chain: null } : memory;
}

/** The place an empty box offers: none while the GM is there. */
export function wayBack(memory: ReturnMemory, address: string): ReturnPlace | null {
  return memory.place && memory.place.address !== address ? memory.place : null;
}

const NAMES: Record<string, string> = {
  G: "General feat", O: "Origin feat", FS: "Fighting style", EB: "Epic Boon", D: "Dragonmark", DG: "Dark Gift",
  AI: "Artificer infusion", AS: "Arcane shot", ED: "Elemental discipline", EI: "Eldritch invocation",
  MM: "Metamagic", MV: "Maneuver", PB: "Pact boon", RN: "Rune", RP: "Renown perk",
  "PSI:T": "Psionic talent", "PSI:D": "Psionic discipline",
};

/** A feat or option family code in words ("O" is an Origin feat, "FS:B" a Fighting style); an unknown code stays as it is. */
export function familyName(code: string): string {
  return NAMES[code] ?? NAMES[code.split(":")[0]] ?? code;
}

/** The foot's quiet hint for decisions left blank on a stop: they are not required, and they stay open after the save. */
export function blankHint(blank: number): string | undefined {
  if (blank <= 0) return undefined;
  return blank === 1 ? "1 choice left blank: it stays open on this stop" : `${blank} choices left blank: they stay open on this stop`;
}

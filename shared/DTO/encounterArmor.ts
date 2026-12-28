/** Public overrides for visible copies. Every other member uses its template. */
export interface EncounterArmor {
  version: number;
  armor: { instanceId: number; ac: number }[];
}

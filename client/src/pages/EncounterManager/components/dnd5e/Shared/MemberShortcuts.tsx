import type { CombatTargets } from "../../../hooks/useCombatTargets.js";

/** The sets a selection can jump to. */
export function memberSets({ ids, members: all, allows }: CombatTargets) {
  const members = all.filter(member => allows(member.instanceId));
  const anchor = members.find(member => member.instanceId === ids.at(-1));
  return [
    { name: "Party + allies", members: members.filter(m => m.affiliation === "party" || m.affiliation === "ally") },
    { name: "Enemies", members: members.filter(m => m.affiliation === "enemy") },
    { name: "Same creature", members: members.filter(m => m.templateId === anchor?.templateId) },
  ];
}

export function MemberShortcuts({ targets }: { targets: CombatTargets }) {
  const sets = memberSets(targets);
  return (
    <select aria-label="Selection shortcuts" value="" disabled={targets.draft?.pending}
      onChange={event => targets.replace(sets[Number(event.target.value)].members.map(m => m.instanceId))}>
      <option value="" disabled>Select…</option>
      {sets.map((set, i) => <option key={set.name} value={i} disabled={!set.members.length}>{set.name}</option>)}
    </select>
  );
}

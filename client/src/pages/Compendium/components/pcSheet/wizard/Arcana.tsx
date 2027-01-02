import { Group, PaySlot, usesLeft, type WizardPanel } from "./controls.js";

export function Conjurer({ panel }: { panel: WizardPanel }) {
  const { has, entry, pool } = panel;
  return <>
    <Group title={"Benign Transposition" + usesLeft(pool("teleport"))}>
      <p>Bonus Action · within {has("distant") ? 60 : 30} ft. to an unoccupied space you can see, or swap with a willing Medium or smaller creature.</p>
      {has("distant") && !!pool("teleport")?.spent && <PaySlot panel={panel} minimum={3} label="Restore teleport"
        action={slot => ({ kind: "recharge", feature: "teleport", slot })} />}
    </Group>
    {has("durable") && <Group title="Durable Summons">
      <p>Creatures created or summoned by a slotted Conjuration appear with {entry.level * 2} temporary HP. While those remain they resist all damage except Force, Necrotic, Psychic and Radiant.</p>
      {has("focused") && <p>Damage can’t break your concentration on a Conjuration.</p>}
    </Group>}
    {has("splinter") && <Group title={"Splintered Summons" + usesLeft(pool("splinter"))}>
      <p>Choose two half-HP spirits in the cast options of a qualifying summon. They occupy separate spaces and share concentration.</p>
      {!!pool("splinter")?.spent && <PaySlot panel={panel} minimum={5} label="Restore split"
        action={slot => ({ kind: "recharge", feature: "splinter", slot })} />}
    </Group>}
  </>;
}

export function Enchanter({ panel }: { panel: WizardPanel }) {
  const { has, pool, dc, intelligence } = panel;
  return <>
    <Group title={"Hypnotic Presence" + usesLeft(pool("hypnotic"))}>
      <p>Magic action · visible creature within 10 ft. that can see or hear you · Wisdom DC {dc}.</p>
      <p>On failure, Charmed and Incapacitated with Speed 0. Ends on damage, leaving range, loss of both sight and hearing, or after 1 minute.</p>
    </Group>
    {has("split") && <p>Split Enchantment{usesLeft(pool("split"))}. Tick when casting a qualifying Enchantment with a slot for +1 effective level.</p>}
    {has("charm") && <Group title={"Instinctive Charm · Reaction" + usesLeft(pool("charm"))}>
      <p>Visible attacker within 30 ft. · Wisdom DC {dc}. On failure, the attack misses you. Choose another target in reach if possible and reuse the attack roll.</p>
      {!pool("charm")?.current && <p>Restored by a slotted Enchantment or a Long Rest.</p>}
    </Group>}
    {has("memories") && <Group title="Alter Memories">
      <p>One creature charmed by a slotted Enchantment can be unaware of it. Magic action · Intelligence DC {dc}. On failure it forgets
        up to {Math.max(1, intelligence + 1)} hours within the spell’s duration.</p>
    </Group>}
  </>;
}

export function Necromancer({ panel }: { panel: WizardPanel }) {
  const { has, entry, intelligence, pool, dc } = panel;
  return <>
    {has("harvest") && <Group title="Harvest Undead">
      <p>Reaction when damage makes you Bloodied above 0 HP. Reduce one visible Undead you control to 0 HP and regain {entry.level} HP.</p>
    </Group>}
    <Group title="Undead Familiar">
      <p>Find Familiar can also bring a Skeleton, a Zombie or a regular form that is Undead. Trade one of your attacks for the familiar’s Reaction attack.</p>
    </Group>
    <Group title="Undead Vitality">
      <p>A slotted Necromancy heals one visible Undead within 60 ft. by {entry.level} + slot level.</p>
      {has("thralls") && <>
        <p>Holding your spellbook, summoned Undead gain {intelligence + Math.floor(entry.level / 2)} current and maximum HP. Controlled Undead within 60 ft. add {Math.max(1, intelligence)} Necrotic per hit.</p>
        <p>Ignore Necrotic resistance with Wizard spells and features. Arcane Recovery also lowers Exhaustion by 1.</p>
      </>}
    </Group>
    {has("deathsMaster") && <Group title={"Death’s Master · hold spellbook" + usesLeft(pool("deathsMaster"))}>
      <p>Bonus Action · {entry.level} temporary HP to Undead you created or summoned with Necromancy within 60 ft.</p>
      <p>Extinguish Undead · one of your Undead, or with a Reaction and a level 5+ slot another’s, drops to 0 HP. 10 ft. Emanation · Dexterity DC {dc}.
        d6s equal to half its unspent Hit Dice, rounded up, as Necrotic damage and no reactions until the start of the target’s next turn. Save · half the damage.</p>
    </Group>}
  </>;
}

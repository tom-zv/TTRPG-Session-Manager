import { impose, manual, minutes, next, remind, repeat, whileConcentrating, type Decision } from "./spellVariants.js";

// Edition-specific decisions. A scaling entry shares the spell's rules unless
// a slot option below changes its clock. Apply after resolving the initial roll.
export const decisions: Decision[] = [
  { name: "Acid Splash", scaling: "cantrip", excluded: "Resolve the hit, damage or destruction immediately." },
  {
    name: "Aid",
    scaling: "slot",
    rules: { duration: minutes(480), ...remind("Add five current and maximum HP per slot level above first to each recipient. Reverse at expiry.") },
  },
  {
    name: "Alarm",
    rules: { duration: minutes(480), ...remind("Record the perimeter, exempt creatures and alert method.") },
    modes: [
      { section: "entries", name: "Audible Alarm", rules: { ...remind("A touch or entry by a creature that isn't exempt rings a handbell for 10 seconds, heard within 60 feet of the ward.") } },
      { section: "entries", name: "Mental Alarm", rules: { ...remind("A touch or entry by a creature that isn't exempt pings the caster within 1 mile of the ward and wakes them if asleep.") } },
    ],
  },
  {
    name: "Alter Self",
    rules: { duration: minutes(60), concentration: true },
    modes: [
      { section: "entries", name: "Aquatic Adaptation", rules: { ...remind("Breathes underwater and has a Swim Speed equal to Speed. A Magic action switches option.") } },
      { section: "entries", name: "Change Appearance", rules: { ...remind("Record the new appearance. A Magic action changes it again or switches option.") } },
      { section: "entries", name: "Natural Weapons", rules: { ...remind("Unarmed Strikes with the growth deal 1d6 damage (claws Slashing, fangs or horns Piercing, hooves Bludgeoning) and use the spellcasting ability for attack and damage. A Magic action switches option.") } },
    ],
  },
  {
    name: "Animal Friendship",
    scaling: "slot",
    rules: { duration: minutes(1440), ...impose("charmed"), ...remind("End for a recipient harmed by the caster or allies. Add one recipient per extra slot level.") },
  },
  {
    name: "Animal Messenger",
    scaling: "slot",
    rules: { duration: minutes(1440), ...remind("Record delivery and add 48 hours per extra slot level.") },
  },
  {
    name: "Animal Shapes",
    rules: { duration: minutes(1440), ...remind("Grant Temporary HP equal to the first form's HP once, never again on a later transformation, and clear what remains when the spell ends. Each target can revert as a Bonus Action, which ends it for that target only. Transformed targets can't cast spells or use their equipment. A Magic action on later turns transforms them again.") },
  },
  {
    name: "Animate Dead",
    scaling: "slot",
    rules: { duration: minutes(1440), ...remind("Raise one servant, or renew control of up to four before their 24 hours end, plus two per slot level above 3. A Bonus Action commands them within 60 feet. Without orders they Dodge.") },
  },
  {
    name: "Animate Objects",
    scaling: "slot",
    rules: { duration: minutes(1), concentration: true, ...remind("A Bonus Action commands the objects within 500 feet. At 0 HP an object reverts and takes the excess damage. Slam damage rises per slot level above 5 by 1d4 (Medium or smaller), 1d6 (Large) or 1d12 (Huge).") },
  },
  {
    name: "Antilife Shell",
    rules: { duration: minutes(60), concentration: true, ...remind("A 10-foot Emanation: creatures other than Constructs and Undead can't pass or reach through, though spells and Ranged or Reach weapons can. The spell ends if your movement forces an affected creature through.") },
  },
  {
    name: "Antimagic Field",
    rules: { duration: minutes(60), concentration: true, ...remind("Inside the 10-foot Emanation spells and magic don't work. Suppressed effects keep using up their duration, so restore only what hasn't expired. Effects cast by an Artifact or deity are unaffected.") },
  },
  {
    name: "Antipathy/Sympathy",
    rules: { duration: minutes(14400), ...remind("Creatures of the chosen kind make a Wisdom save on coming within 120 feet of the target. Apply Antipathy or Sympathy to each failure.") },
    modes: [
      { section: "entries", name: "Antipathy", rules: { duration: manual, ...impose("frightened"), ...remind("Uses its movement to get as far from the target as possible by the safest route. Ending its turn more than 120 feet away, it makes a Wisdom save; success ends the effect with 1 minute of immunity. Ends with the spell.") } },
      { section: "entries", name: "Ending the Effect", rules: { duration: minutes(1), ...remind("Saved: immune to this target for 1 minute, then it can be affected again.") } },
      { section: "entries", name: "Sympathy", rules: { duration: manual, ...impose("charmed"), ...remind("Uses its movement to get as close as possible by the safest route and can't willingly leave once within 5 feet. It can make a Wisdom save when the target damages it, and makes one on ending its turn more than 120 feet away. Success ends the effect with 1 minute of immunity. Ends with the spell.") } },
    ],
  },
  {
    name: "Arcane Eye",
    rules: { duration: minutes(60), concentration: true, ...remind("Move the invisible sensor separately. Its caster remains visible.") },
  },
  { name: "Arcane Gate", rules: { duration: minutes(10), concentration: true, ...remind("The portals block sight and work only from their open sides. A Bonus Action changes the facing.") } },
  { name: "Arcane Lock", rules: { duration: manual, ...remind("Record who can open it and any password until dispelled. The password spoken within 5 feet unlocks it for 1 minute.") } },
  { name: "Arcane Vigor", scaling: "slot", excluded: "Resolve damage, healing, movement or vitals immediately." },
  {
    name: "Armor of Agathys",
    scaling: "slot",
    rules: { duration: minutes(60), ...remind("Grant 5 Temporary HP per slot level. A creature hitting with a melee attack roll takes the same amount of Cold damage. Ends when no Temporary HP remain.") },
  },
  {
    name: "Arms of Hadar",
    scaling: "slot",
    rules: { duration: next("target", "start"), ...remind("No reactions.") },
    instant: ["Initial damage"],
  },
  {
    name: "Astral Projection",
    rules: { duration: manual, ...remind("Track each sleeping body apart from its astral form. Either dropping to 0 HP ends the spell for that traveler, a Magic action by the caster ends it for all, and a cut silver cord kills both.") },
    modes: [
      { name: "Resting body", rules: { ...impose("unconscious"), ...remind("Clear when the traveler returns: body or astral form at 0 HP, or the caster dismisses the spell.") } },
    ],
  },
  {
    name: "Augury",
    rules: { duration: manual, ...remind("Count this caster's uses of this spell. Each cast after the first adds 25% to the risk of no answer. Reset after a long rest.") },
    instant: ["Omen"],
  },
  {
    name: "Aura of Life",
    rules: { duration: minutes(10), concentration: true, ...remind("You and allies within 30 feet have Resistance to Necrotic damage and can't have Hit Point maximums reduced. An ally starting its turn there with 0 HP regains 1.") },
  },
  {
    name: "Aura of Purity",
    rules: { duration: minutes(10), concentration: true, ...remind("You and allies within 30 feet have Resistance to Poison damage and Advantage on saves to avoid or end Blinded, Charmed, Deafened, Frightened, Paralyzed, Poisoned or Stunned.") },
  },
  {
    name: "Aura of Vitality",
    rules: { duration: minutes(1), concentration: true, ...remind("On casting and at the start of each of your turns, you can restore 2d6 HP to one creature within 30 feet.") },
  },
  { name: "Awaken", rules: { duration: minutes(43200), ...impose("charmed"), ...remind("The charm ends early only if you or your allies damage the target.") } },
  {
    name: "Bane",
    scaling: "slot",
    rules: { duration: minutes(1), concentration: true, ...remind("Subtract d4 on attacks and saves for each failed target. Add one recipient per extra slot level.") },
  },
  {
    name: "Banishing Smite",
    rules: { duration: minutes(1), concentration: true, ...impose("incapacitated"), ...remind("Only on a failed save after the HP threshold. Return on expiry.") },
    instant: ["Initial damage"],
  },
  {
    name: "Banishment",
    scaling: "slot",
    rules: { duration: minutes(1), concentration: true, ...impose("incapacitated"), ...remind("Track each failed target. An Aberration, Celestial, Elemental, Fey or Fiend kept away the full minute doesn't return and goes to a plane of its type; anyone else returns. Add one target per slot level above 4.") },
  },
  { name: "Barkskin", rules: { duration: minutes(60), ...remind("AC is 17 if it would be lower.") } },
  {
    name: "Beacon of Hope",
    rules: { duration: minutes(1), concentration: true, ...remind("Maximize healing and check Wisdom and death saves.") },
  },
  { name: "Beast Sense", rules: { duration: minutes(60), concentration: true } },
  {
    name: "Befuddlement",
    rules: { duration: manual, ...remind("Can't cast spells or take the Magic action. Repeat the Intelligence save every 30 days, ending on success. Greater Restoration, Heal or Wish also ends it.") },
    instant: ["Initial damage"],
  },
  {
    name: "Bestow Curse",
    scaling: "slot",
    rules: { duration: minutes(1), concentration: true, ...remind("Record curse and ability. Slot 4 lasts ten minutes. From slot 5 drop concentration and use eight hours, one day at 7 or until dispelled at 9. A compelled Dodge curse asks for a Wisdom save at the start of each of the target's turns in combat.") },
    modes: [
      { name: "Ability penalty", rules: { ...remind("Disadvantage on checks and saves with the chosen ability.") } },
      { name: "Attack penalty", rules: { ...remind("Disadvantage on attack rolls against the caster.") } },
      { name: "Compelled dodge", rules: { ...repeat("wis", "start", "manual", "manual"), ...remind("In combat, on a failed save it must take the Dodge action this turn. The curse continues either way.", "start") } },
      { name: "Extra necrotic damage", rules: { ...remind("Takes an extra 1d8 Necrotic damage when the caster damages it with an attack roll or spell.") } },
      { name: "Slot 4", rules: { duration: minutes(10), ...remind("Record the chosen curse separately. If it is compelled Dodge, Wisdom save at the start of each turn in combat or take the Dodge action.") } },
      { name: "Slot 5-6", rules: { duration: minutes(480), concentration: false, ...remind("Record the chosen curse separately. If it is compelled Dodge, Wisdom save at the start of each turn in combat or take the Dodge action.") } },
      { name: "Slot 7-8", rules: { duration: minutes(1440), concentration: false, ...remind("Record the chosen curse separately. If it is compelled Dodge, Wisdom save at the start of each turn in combat or take the Dodge action.") } },
      { name: "Slot 9", rules: { duration: manual, concentration: false, ...remind("Record the curse until dispelled. If it is compelled Dodge, Wisdom save at the start of each turn in combat or take the Dodge action.") } },
    ],
  },
  {
    name: "Bigby's Hand",
    scaling: "slot",
    rules: { duration: minutes(1), concentration: true, ...remind("The hand has AC 20 and HP equal to your Hit Point maximum; the spell ends at 0. A Bonus Action moves it up to 60 feet and uses one maneuver.") },
    skipped: {"Clenched Fist": "Hand maneuver resolves immediately.", "Forceful Hand": "Hand maneuver resolves immediately."},
    modes: [
      { section: "entries", name: "Grasping Hand", rules: { ...impose("grappled"), ...remind("Escape DC is the caster's spell save DC. A Bonus Action crushes for 4d6 plus spellcasting modifier Bludgeoning, +2d6 per slot level above 5.") } },
      { section: "entries", name: "Interposing Hand", rules: { ...remind("Half Cover against attacks and effects from or through the hand. Its space is Difficult Terrain for enemies.") } },
    ],
  },
  { name: "Blade Barrier", rules: { duration: minutes(10), concentration: true, ...remind("The wall gives Three-Quarters Cover and is Difficult Terrain. Once per turn, a creature in it on casting, entering it or ending a turn there makes a Dexterity save: 6d10 Force, half on success.") } },
  {
    name: "Blade Ward",
    rules: { duration: minutes(1), concentration: true, ...remind("Subtract d4 from incoming attacks.") },
  },
  {
    name: "Bless",
    scaling: "slot",
    rules: { duration: minutes(1), concentration: true, ...remind("Add 1d4 to attack rolls and saves. Up to three creatures, plus one per slot level above 1.") },
  },
  { name: "Blight", scaling: "slot", excluded: "Resolve the hit, damage or destruction immediately." },
  { name: "Blinding Smite", scaling: "slot", rules: { duration: minutes(1), ...impose("blinded"), ...repeat("con") } },
  {
    name: "Blindness/Deafness",
    scaling: "slot",
    rules: { duration: minutes(1), ...repeat("con"), ...remind("Choose sight or hearing loss before applying. Add one recipient per extra slot level.") },
    modes: [
      { name: "Blinded", rules: { ...impose("blinded") } },
      { name: "Deafened", rules: { ...impose("deafened") } },
    ],
  },
  { name: "Blink", rules: { duration: minutes(1), ...remind("Roll 1d6 at the end of each turn. On 4-6 the caster is in the Ethereal Plane until the start of their next turn or the spell ends, then returns within 10 feet of the space left.") } },
  {
    name: "Blur",
    rules: { duration: minutes(1), concentration: true, ...remind("Check attacker senses before applying disadvantage.") },
  },
  { name: "Burning Hands", scaling: "slot", excluded: "Resolve damage immediately; unworn, uncarried flammable objects in the Cone start burning." },
  {
    name: "Call Lightning",
    scaling: "slot",
    rules: { duration: minutes(10), concentration: true, ...remind("A Magic action calls another bolt: Dexterity save within 5 feet of the point, 3d10 Lightning, half on success, +1d10 per slot level above 3 and +1d10 more if the spell took over a storm.") },
  },
  {
    name: "Calm Emotions",
    rules: { duration: minutes(1), concentration: true, ...remind("Choose immunity to charm and fear or indifference for each creature that fails.") },
    modes: [
      { name: "Suppress charm and fear", rules: { ...remind("Immune to Charmed and Frightened. Existing ones are suppressed and resume if still running when this ends.") } },
      { name: "Indifference", rules: { ...remind("Indifferent toward the chosen creatures. Ends if the target takes damage or sees its allies take damage.") } },
    ],
  },
  { name: "Chain Lightning", scaling: "slot", excluded: "Resolve the hit, damage or destruction immediately." },
  {
    name: "Charm Monster",
    scaling: "slot",
    rules: { duration: minutes(60), ...impose("charmed"), ...remind("Friendly to the caster. Ends for a recipient the caster or allies damage. It then knows it was charmed. Add one recipient per extra slot level.") },
  },
  {
    name: "Charm Person",
    scaling: "slot",
    rules: { duration: minutes(60), ...impose("charmed"), ...remind("Friendly to the caster. Ends for a recipient the caster or allies damage. It then knows it was charmed. Add one recipient per extra slot level.") },
  },
  { name: "Chill Touch", scaling: "cantrip", rules: { duration: next("source", "end"), ...remind("Block healing.") } },
  { name: "Chromatic Orb", scaling: "slot", excluded: "Resolve the hit, damage or destruction immediately." },
  { name: "Circle of Death", scaling: "slot", excluded: "Resolve the hit, damage or destruction immediately." },
  { name: "Circle of Power", rules: { duration: minutes(10), concentration: true, ...remind("You and allies within 30 feet have Advantage on saves against spells and magical effects, and take no damage on a successful save that would halve it.") } },
  {
    name: "Clairvoyance",
    rules: { duration: minutes(10), concentration: true },
    modes: [
      { name: "Hearing", rules: { ...remind("Listen through the sensor.") } },
      { name: "Seeing", rules: { ...remind("Watch through the sensor.") } },
    ],
  },
  { name: "Clone", rules: { duration: manual, ...remind("Record maturation after 120 days and check vessel on death.") } },
  {
    name: "Cloud of Daggers",
    scaling: "slot",
    rules: { duration: minutes(1), concentration: true, ...remind("4d4 Slashing, +2d4 per slot level above 2, to creatures in the Cube on casting, entering it, ending a turn there or when it moves onto them, once per turn. A Magic action moves it up to 30 feet.") },
  },
  {
    name: "Cloudkill",
    scaling: "slot",
    rules: { duration: minutes(10), concentration: true, ...remind("Heavily Obscured. Once per turn, a creature in it on casting, when it moves onto them, on entering or ending a turn there makes a Constitution save: 5d8 Poison (+1d8 per slot level above 5), half on success. It moves 10 feet away at the start of your turns. Strong wind ends the spell.") },
  },
  {
    name: "Color Spray",
    rules: { duration: next("source", "end"), ...impose("blinded"), ...remind("Apply only after failed Constitution saves.") },
  },
  {
    name: "Command",
    scaling: "slot",
    rules: { duration: next("target", "end"), ...remind("Resolve on the next turn. Apply prone during Grovel only. Add one recipient per extra slot level.") },
    modes: [
      { section: "entries", name: "Approach", rules: { ...remind("Moves toward the caster by the shortest route and ends its turn within 5 feet of them.") } },
      { section: "entries", name: "Drop", rules: { ...remind("Drops whatever it is holding and ends its turn.") } },
      { section: "entries", name: "Flee", rules: { ...remind("Spends the turn moving away by the fastest means.") } },
      { section: "entries", name: "Grovel", rules: { ...remind("Apply prone on the ordered turn and retain until standing, then end the turn.") } },
      { section: "entries", name: "Halt", rules: { ...remind("Doesn't move and takes no action or Bonus Action on the ordered turn.") } },
    ],
  },
  { name: "Commune", rules: { duration: minutes(1), ...remind("Ask up to three yes-or-no questions. Count this caster's uses of this spell. Each cast after the first adds 25% to the risk of no answer. Reset after a long rest.") } },
  { name: "Commune with Nature", excluded: "Information or communication only." },
  {
    name: "Compelled Duel",
    rules: { duration: minutes(1), concentration: true, ...remind("Disadvantage attacking anyone but the caster and can't willingly move more than 30 feet from them. Ends if the caster makes an attack roll against another creature, casts a spell on another enemy or ends a turn more than 30 feet away, or an ally damages the target.") },
  },
  { name: "Comprehend Languages", rules: { duration: minutes(60) } },
  {
    name: "Compulsion",
    rules: { duration: minutes(1), concentration: true, ...impose("charmed"), ...remind("Choose direction and repeat Wisdom save after compelled movement.") },
  },
  { name: "Cone of Cold", scaling: "slot", excluded: "Resolve damage immediately; a creature killed becomes a frozen statue until it thaws." },
  {
    name: "Confusion",
    scaling: "slot",
    rules: { duration: minutes(1), concentration: true, ...repeat("wis"), reminders: [
      { context: "active", text: "No Bonus Actions or Reactions." },
      { context: "start", text: "Roll 1d10: 1, move in a random direction (1d4) with no action; 2-6, no movement or action; 7-8, one melee attack on a random creature in reach without moving; 9-10, act freely. The area radius grows 5 feet per slot level above 4." },
    ] },
  },
  {
    name: "Conjure Animals",
    scaling: "slot",
    rules: { duration: minutes(10), concentration: true, ...remind("Once per turn, when the pack moves within 10 feet of a creature you see, or one enters that range or ends a turn there, you can force a Dexterity save: 3d10 Slashing on failure, +1d10 per slot level above 3. You have Advantage on Strength saves within 5 feet of it and, when you move on your turn, can move it up to 30 feet to an unoccupied space you can see.") },
  },
  { name: "Conjure Barrage", scaling: "slot", excluded: "Resolve the hit, damage or destruction immediately." },
  {
    name: "Conjure Celestial",
    scaling: "slot",
    rules: { duration: minutes(10), concentration: true, ...remind("Once per turn, for a creature you see in the Cylinder on casting, when it moves onto them, on entering or ending a turn there: heal 4d12 plus spellcasting modifier, or Dexterity save for 6d12 Radiant, half on success. Both rise 1d12 per slot level above 7. When you move on your turn, you can move it up to 30 feet.") },
    skipped: {"Healing Light": "Resolve healing or damage on exposure.", "Searing Light": "Resolve healing or damage on exposure."},
  },
  {
    name: "Conjure Elemental",
    scaling: "slot",
    rules: { duration: minutes(10), concentration: true, ...remind("Choose an element. While the spirit restrains no one, you can force a Dexterity save when a creature you see enters its space or starts a turn within 5 feet: 8d8 (+1d8 per slot level above 5) and Restrained on failure.") },
    modes: [
      { name: "Air", rules: { ...remind("Lightning damage. While the spirit restrains no one, you can force a Dexterity save when a creature you see enters its space or starts a turn within 5 feet: 8d8 (+1d8 per slot level above 5) and Restrained on failure.") } },
      { name: "Earth", rules: { ...remind("Thunder damage. While the spirit restrains no one, you can force a Dexterity save when a creature you see enters its space or starts a turn within 5 feet: 8d8 (+1d8 per slot level above 5) and Restrained on failure.") } },
      { name: "Fire", rules: { ...remind("Fire damage. While the spirit restrains no one, you can force a Dexterity save when a creature you see enters its space or starts a turn within 5 feet: 8d8 (+1d8 per slot level above 5) and Restrained on failure.") } },
      { name: "Water", rules: { ...remind("Cold damage. While the spirit restrains no one, you can force a Dexterity save when a creature you see enters its space or starts a turn within 5 feet: 8d8 (+1d8 per slot level above 5) and Restrained on failure.") } },
      { name: "Captured", rules: { duration: manual, concentration: false, ...whileConcentrating(), ...impose("restrained"), ...repeat("dex", "start"), ...remind("A failed repeat deals 4d8 (+1d8 per slot level above 5) of the spirit's type. Success frees the target.") } },
    ],
  },
  {
    name: "Conjure Fey",
    scaling: "slot",
    rules: { duration: minutes(10), concentration: true, ...remind("On appearing, and on later turns by a Bonus Action teleport of up to 30 feet, make a melee spell attack within 5 feet of the spirit: 3d12 plus spellcasting modifier Psychic (+1d12 per slot level above 6) and Frightened on a hit.") },
    modes: [
      { name: "Spirit fear", rules: { duration: next("source", "start"), concentration: false, ...impose("frightened"), ...remind("Frightened of both the caster and the spirit.") } },
    ],
  },
  {
    name: "Conjure Minor Elementals",
    scaling: "slot",
    rules: { duration: minutes(10), concentration: true, ...remind("Every attack of yours that hits a creature within 15 feet deals an extra 2d8 (+1d8 per slot level above 4) Acid, Cold, Fire or Lightning, chosen per attack. The ground there is Difficult Terrain for your enemies.") },
  },
  { name: "Conjure Volley", excluded: "Resolve the hit, damage or destruction immediately." },
  {
    name: "Conjure Woodland Beings",
    scaling: "slot",
    rules: { duration: minutes(10), concentration: true, ...remind("Once per turn, when the 10-foot Emanation moves onto a creature you see, or one enters it or ends a turn there, you can force a Wisdom save: 5d8 Force (+1d8 per slot level above 4), half on success. You can Disengage as a Bonus Action.") },
  },
  {
    name: "Contact Other Plane",
    rules: { duration: minutes(1), ...remind("DC 15 Intelligence save on casting. Success allows five questions within the minute.") },
    modes: [
      { name: "Failed contact", rules: { duration: manual, ...impose("incapacitated"), ...remind("6d6 Psychic damage on the failure. Incapacitated until a Long Rest ends or Greater Restoration.") } },
    ],
  },
  {
    name: "Contagion",
    rules: { duration: minutes(10080), ...impose("poisoned"), ...repeat("con", "end", "manual", "manual"), ...remind("Choose an ability; Disadvantage on its saves while Poisoned. Three successes end the spell, three failures keep it for 7 days. Any effect that would end Poisoned needs a successful Constitution save.") },
    modes: [
      { name: "Persistent poison", rules: { saves: [], ...remind("Three failures: stop rolling. Disadvantage on the chosen saves while Poisoned, and removing Poisoned needs a successful Constitution save.") } },
    ],
  },
  {
    name: "Contingency",
    rules: { duration: minutes(14400), ...remind("The stored spell takes effect on you at the first trigger, wanted or not, and then this ends. Recasting replaces it, and it ends if the material component leaves your person.") },
  },
  { name: "Continual Flame", rules: { duration: manual, ...remind("Record light source until dispelled.") } },
  {
    name: "Control Water",
    rules: { duration: minutes(10), concentration: true },
    modes: [
      { section: "entries", name: "Flood", rules: { ...remind("A wave repeats at the start of your next turn while the flood lasts. A Magic action switches or repeats the effect.") } },
      { section: "entries", name: "Part Water", rules: { ...remind("When it ends or you switch, the water refills the trench over one round. A Magic action switches or repeats the effect.") } },
      { section: "entries", name: "Redirect Flow", rules: { ...remind("Water in the area flows as directed until you switch with a Magic action.") } },
      { section: "entries", name: "Whirlpool", rules: { ...remind("Creatures in water within 25 feet are pulled 10 feet. On first entering on a turn or ending one inside: Strength save, 2d8 Bludgeoning, half on success. Leaving takes an action and Athletics against your spell save DC.") } },
    ],
  },
  {
    name: "Control Weather",
    rules: { duration: minutes(480), concentration: true, ...remind("Record the weather stage. A change takes 1d4 × 10 minutes. The spell ends if you go indoors.") },
  },
  {
    name: "Cordon of Arrows",
    scaling: "slot",
    rules: { duration: minutes(480), ...remind("Ignores you and designated creatures. Others within 30 feet, on first entering on a turn or ending one there, take a shot: Dexterity save or 2d4 Piercing. Each shot uses one piece; the spell ends when none remain. Two extra pieces per slot level above 2.") },
  },
  { name: "Counterspell", excluded: "Interrupt or remove an existing effect directly." },
  { name: "Create Food and Water", rules: { duration: minutes(1440), ...remind("Mark food spoilage after 24 hours.") } },
  {
    name: "Create or Destroy Water",
    scaling: "slot",
    excluded: "Immediate change to objects or materials.",
    skipped: {"Create Water": "Immediate change to objects or materials.", "Destroy Water": "Immediate change to objects or materials."},
  },
  {
    name: "Create Undead",
    scaling: "slot",
    rules: { duration: minutes(1440), ...remind("Raise, or renew within 24 hours, 3 Ghouls (slot 7: 4; slot 8: 5, or 2 Ghasts or Wights; slot 9: 6, or 3 Ghasts or Wights, or 2 Mummies). A Bonus Action commands them within 120 feet. Without orders they Dodge.") },
  },
  {
    name: "Creation",
    scaling: "slot",
    rules: { duration: manual, ...remind("Lasts by material, the shortest if mixed: vegetable 24 hours, stone or crystal 12 hours, precious metals 1 hour, gems 10 minutes, adamantine or mithral 1 minute. The Cube grows 5 feet per slot level above 5.") },
  },
  {
    name: "Crown of Madness",
    rules: { duration: minutes(1), concentration: true, ...impose("charmed"), ...repeat("wis"), ...remind("Before moving, it must use its action for a melee attack on a creature you choose; it acts normally if none is chosen or in reach. Take the Magic action on each of your turns or the spell ends.") },
  },
  { name: "Crusader's Mantle", rules: { duration: minutes(1), concentration: true, ...remind("You and allies within 30 feet deal an extra 1d4 Radiant damage on weapon and Unarmed Strike hits.") } },
  { name: "Cure Wounds", scaling: "slot", excluded: "Resolve damage, healing, movement or vitals immediately." },
  { name: "Dancing Lights", rules: { duration: minutes(1), concentration: true, ...remind("A Bonus Action moves the lights up to 60 feet. Each stays within 20 feet of another and vanishes beyond range.") } },
  { name: "Darkness", rules: { duration: minutes(10), concentration: true, ...remind("Darkvision can't see through it and nonmagical light can't fill it. Covering a source object blocks it. Dispels overlapping light from spells of level 2 or lower.") } },
  { name: "Darkvision", rules: { duration: minutes(480), ...remind("Darkvision out to 150 feet.") } },
  { name: "Daylight", rules: { duration: minutes(60), ...remind("Sunlight: 60 feet Bright, 60 more Dim. Covering a source object blocks it. Dispels overlapping Darkness from spells of level 3 or lower.") } },
  { name: "Death Ward", rules: { duration: minutes(480), ...remind("The first time the target would drop to 0 HP it drops to 1 instead and the spell ends. It also negates one instant death without damage, then ends.") } },
  {
    name: "Delayed Blast Fireball",
    scaling: "slot",
    rules: { duration: minutes(1), concentration: true, reminders: [
      { context: "end", text: "Damage rises 1d6 at the end of each of your turns while the bead waits." },
      { context: "active", text: "Base 12d6 Fire, +1d6 per slot level above 7. A creature touching the bead makes a Dexterity save: failure detonates it; success lets it throw the bead 40 feet, detonating on a creature's space or a solid object. When it ends, 20-foot radius Dexterity save, half on success; unworn, uncarried flammables burn." },
    ] },
  },
  { name: "Demiplane", rules: { duration: minutes(60), ...remind("When the door vanishes, creatures inside stay unless they take the chance to be shunted out, landing Prone beside the doorway.") } },
  {
    name: "Destructive Wave",
    rules: { duration: manual, ...impose("prone"), ...remind("Apply after failed save. Clear when the recipient stands.") },
    instant: ["Initial damage"],
  },
  { name: "Detect Evil and Good", rules: { duration: minutes(10), concentration: true } },
  { name: "Detect Magic", rules: { duration: minutes(10), concentration: true } },
  { name: "Detect Poison and Disease", rules: { duration: minutes(10), concentration: true } },
  {
    name: "Detect Thoughts",
    rules: { duration: minutes(1), concentration: true, ...remind("A Magic action on later turns activates either detection effect.") },
    modes: [
      { section: "entries", name: "Read Thoughts", rules: { ...remind("A target with no language or telepathy yields nothing. A Magic action on your next turn can probe deeper, forcing a Wisdom save; success ends the spell. The target knows, and until your attention shifts it can use an action for Intelligence (Arcana) against your spell save DC to end the spell.") } },
      { section: "entries", name: "Sense Thoughts", rules: { ...remind("Senses thinking creatures within 30 feet that know a language or are telepathic. 1 foot of stone, dirt or wood, 1 inch of metal or thin lead blocks it. A Magic action switches effect.") } },
    ],
  },
  { name: "Dimension Door", excluded: "Resolve travel and arrival immediately." },
  { name: "Disguise Self", rules: { duration: minutes(60) } },
  { name: "Disintegrate", scaling: "slot", excluded: "Resolve damage immediately; a creature reduced to dust can be revived only by True Resurrection or Wish." },
  {
    name: "Dispel Evil and Good",
    rules: { duration: minutes(1), concentration: true, ...remind("Celestials, Elementals, Fey, Fiends and Undead have Disadvantage attacking you. Break Enchantment or Dismissal ends the spell early.") },
    skipped: {"Break Enchantment": "Discharge protection and resolve removal or travel immediately.", "Dismissal": "Discharge protection and resolve removal or travel immediately."},
  },
  { name: "Dispel Magic", scaling: "slot", excluded: "Interrupt or remove an existing effect directly." },
  { name: "Dissonant Whispers", scaling: "slot", excluded: "Resolve the hit, damage or destruction immediately." },
  {
    name: "Divination",
    rules: { duration: manual, ...remind("Count this caster's uses of this spell. Each cast after the first adds 25% to the risk of no answer. Reset after a long rest.") },
    instant: ["Answer"],
  },
  { name: "Divine Favor", rules: { duration: minutes(1), ...remind("Your weapon hits deal an extra 1d4 Radiant damage.") } },
  { name: "Divine Smite", scaling: "slot", excluded: "Resolve the hit, damage or destruction immediately." },
  {
    name: "Divine Word",
    rules: { duration: manual, ...remind("Apply by current HP on a failed Charisma save. A failed Celestial, Elemental, Fey or Fiend also returns to its home plane, whatever its HP, and can't come back for 24 hours except by Wish. Resolve lethal results immediately.") },
    instant: ["Lethal"],
    modes: [
      { name: "21-30 HP", rules: { duration: minutes(60), ...impose("blinded", "deafened", "stunned") } },
      { name: "31-40 HP", rules: { duration: minutes(10), ...impose("blinded", "deafened") } },
      { name: "41-50 HP", rules: { duration: minutes(1), ...impose("deafened") } },
      { name: "Planar exclusion", rules: { duration: minutes(1440), ...remind("Sent home regardless of HP. Can't return to this plane for 24 hours except by Wish.") } },
    ],
  },
  {
    name: "Dominate Beast",
    scaling: "slot",
    rules: { duration: minutes(1), concentration: true, ...impose("charmed"), ...remind("Repeat Wisdom on damage and check caster reaction use.", "damage") },
    modes: [
      { name: "Slot 5", rules: { duration: minutes(10) } },
      { name: "Slot 6", rules: { duration: minutes(60) } },
      { name: "Slot 7+", rules: { duration: minutes(480) } },
    ],
  },
  {
    name: "Dominate Monster",
    scaling: "slot",
    rules: { duration: minutes(60), concentration: true, ...impose("charmed"), ...remind("Repeat Wisdom on damage and check caster reaction use.", "damage") },
    modes: [
      { name: "Slot 9", rules: { duration: minutes(480) } },
    ],
  },
  {
    name: "Dominate Person",
    scaling: "slot",
    rules: { duration: minutes(1), concentration: true, ...impose("charmed"), ...remind("Repeat Wisdom on damage and check caster reaction use.", "damage") },
    modes: [
      { name: "Slot 6", rules: { duration: minutes(10) } },
      { name: "Slot 7", rules: { duration: minutes(60) } },
      { name: "Slot 8+", rules: { duration: minutes(480) } },
    ],
  },
  {
    name: "Dragon's Breath",
    scaling: "slot",
    rules: { duration: minutes(1), concentration: true, ...remind("A Magic action exhales a 15-foot Cone: Dexterity save, 3d6 (+1d6 per slot level above 2) of the chosen type, half on success.") },
    modes: [
      { name: "Acid", rules: { ...remind("A Magic action exhales a 15-foot Cone: Dexterity save, 3d6 (+1d6 per slot level above 2) Acid, half on success.") } },
      { name: "Cold", rules: { ...remind("A Magic action exhales a 15-foot Cone: Dexterity save, 3d6 (+1d6 per slot level above 2) Cold, half on success.") } },
      { name: "Fire", rules: { ...remind("A Magic action exhales a 15-foot Cone: Dexterity save, 3d6 (+1d6 per slot level above 2) Fire, half on success.") } },
      { name: "Lightning", rules: { ...remind("A Magic action exhales a 15-foot Cone: Dexterity save, 3d6 (+1d6 per slot level above 2) Lightning, half on success.") } },
      { name: "Poison", rules: { ...remind("A Magic action exhales a 15-foot Cone: Dexterity save, 3d6 (+1d6 per slot level above 2) Poison, half on success.") } },
    ],
  },
  {
    name: "Drawmij's Instant Summons",
    rules: { duration: manual, ...remind("Record sapphire and object. End on activation or dispelling.") },
  },
  {
    name: "Dream",
    rules: { duration: minutes(480), ...impose("incapacitated"), ...remind("Track the immobile messenger until the trance ends. For a nightmare, resolve the Wisdom save after the message.") },
    modes: [
      { name: "Nightmare", rules: { duration: manual, conditions: [], ...remind("Wisdom save after the message. Only on failure, deny rest benefits and apply 3d6 psychic damage on waking, then clear.") } },
    ],
  },
  {
    name: "Druidcraft",
    rules: { duration: next("source", "start"), ...remind("Only the forecast has a round timer.") },
    skipped: {"Bloom": "Immediate sensory or physical change.", "Fire Play": "Immediate sensory or physical change.", "Sensory Effect": "Immediate sensory or physical change."},
    modes: [
      { section: "entries", name: "Weather Sensor", rules: { ...remind("Remove forecast after one round.") } },
    ],
  },
  {
    name: "Earthquake",
    rules: { duration: minutes(1), concentration: true, ...remind("Difficult Terrain. On casting and at the end of each of your turns, grounded creatures make a Dexterity save or fall Prone and lose Concentration.") },
    modes: [
      { section: "entries", name: "Fissures", rules: { ...remind("At the end of the casting turn 1d6 fissures open; a creature in one's space makes a Dexterity save or falls in.") } },
      { section: "entries", name: "Structures", rules: { ...remind("Structures take 50 Bludgeoning on casting and at each of your turn ends and collapse at 0 HP. Creatures within half its height make a Dexterity save: 12d6 Bludgeoning, Prone and buried (action and DC 20 Athletics to escape); success halves the damage only.") } },
      { name: "Knocked prone", rules: { duration: manual, concentration: false, ...impose("prone"), ...remind("Clear when standing.") } },
    ],
  },
  { name: "Eldritch Blast", scaling: "cantrip", excluded: "Resolve the hit, damage or destruction immediately." },
  {
    name: "Elemental Weapon",
    scaling: "slot",
    rules: { duration: minutes(60), concentration: true, ...remind("The weapon has +1 to attacks and 1d4 extra damage of the chosen element (slot 5-6: +2 and 2d4; slot 7+: +3 and 3d4).") },
    modes: [
      { name: "Acid", rules: { ...remind("+1 to attacks and 1d4 extra Acid damage (slot 5-6: +2 and 2d4; slot 7+: +3 and 3d4).") } },
      { name: "Cold", rules: { ...remind("+1 to attacks and 1d4 extra Cold damage (slot 5-6: +2 and 2d4; slot 7+: +3 and 3d4).") } },
      { name: "Fire", rules: { ...remind("+1 to attacks and 1d4 extra Fire damage (slot 5-6: +2 and 2d4; slot 7+: +3 and 3d4).") } },
      { name: "Lightning", rules: { ...remind("+1 to attacks and 1d4 extra Lightning damage (slot 5-6: +2 and 2d4; slot 7+: +3 and 3d4).") } },
      { name: "Thunder", rules: { ...remind("+1 to attacks and 1d4 extra Thunder damage (slot 5-6: +2 and 2d4; slot 7+: +3 and 3d4).") } },
    ],
  },
  {
    name: "Elementalism",
    rules: { duration: manual, ...remind("Choose the lasting creation and track its expiry.") },
    skipped: {"Beckon Air": "Immediate sensory or physical change.", "Beckon Earth": "Immediate sensory or physical change."},
    modes: [
      { section: "entries", name: "Beckon Fire", rules: { duration: minutes(1) } },
      { section: "entries", name: "Beckon Water", rules: { duration: minutes(1) } },
      { section: "entries", name: "Sculpt Element", rules: { duration: minutes(60) } },
    ],
  },
  {
    name: "Enhance Ability",
    scaling: "slot",
    rules: { duration: minutes(60), concentration: true, ...remind("Choose one ability per recipient for check advantage. Add one recipient per extra slot level.") },
    modes: [
      { name: "Strength", rules: { ...remind("Grant advantage on Strength checks.") } },
      { name: "Dexterity", rules: { ...remind("Grant advantage on Dexterity checks.") } },
      { name: "Intelligence", rules: { ...remind("Grant advantage on Intelligence checks.") } },
      { name: "Wisdom", rules: { ...remind("Grant advantage on Wisdom checks.") } },
      { name: "Charisma", rules: { ...remind("Grant advantage on Charisma checks.") } },
    ],
  },
  {
    name: "Enlarge/Reduce",
    rules: { duration: minutes(1), concentration: true },
    modes: [
      { section: "entries", name: "Enlarge", rules: { ...remind("One size larger. Advantage on Strength checks and saves. Hits with weapons resized with it, or with Unarmed Strikes, deal an extra 1d4.") } },
      { section: "entries", name: "Reduce", rules: { ...remind("One size smaller. Disadvantage on Strength checks and saves. Hits with weapons resized with it, or with Unarmed Strikes, deal 1d4 less, to a minimum of 1.") } },
    ],
  },
  {
    name: "Ensnaring Strike",
    scaling: "slot",
    rules: { duration: minutes(1), concentration: true, ...impose("restrained"), ...remind("1d6 Piercing (+1d6 per slot level above 1) at the start of its turns. It or a creature in reach can use an action for Athletics against the spell DC to end the spell.", "start") },
  },
  {
    name: "Entangle",
    rules: { duration: minutes(1), concentration: true, ...remind("Mark difficult terrain. Select initial failure for creatures other than the caster that fail the Strength save at casting.") },
    modes: [
      { name: "Initial failure", rules: { ...impose("restrained"), ...remind("Keep difficult terrain. On a successful Strength (Athletics) action check against the spell DC, release only that recipient.") } },
    ],
  },
  {
    name: "Enthrall",
    rules: { duration: minutes(1), concentration: true, ...remind("Failed targets have -10 to Wisdom (Perception) checks and Passive Perception.") },
  },
  {
    name: "Etherealness",
    scaling: "slot",
    rules: { duration: minutes(480), ...remind("From slot 8, up to three willing creatures including you per slot level above 7, all within 10 feet. Check occupied spaces on return.") },
  },
  {
    name: "Evard's Black Tentacles",
    rules: { duration: minutes(1), concentration: true, ...remind("Difficult Terrain. Once per turn, a creature in the area on casting, entering it or ending a turn there makes a Strength save: 3d6 Bludgeoning and Restrained on failure.") },
    modes: [
      { name: "Trapped", rules: { duration: manual, concentration: false, ...whileConcentrating(), ...impose("restrained"), ...remind("An action and Athletics against the spell save DC ends it for that creature. Ends with the area.") } },
    ],
  },
  { name: "Expeditious Retreat", rules: { duration: minutes(10), concentration: true, ...remind("Can take the Dash action as a Bonus Action.") } },
  {
    name: "Eyebite",
    rules: { duration: minutes(1), concentration: true, ...remind("A Magic action on each later turn targets another creature within 60 feet, never one that already saved against this casting.") },
    modes: [
      { section: "entries", name: "Asleep", rules: { ...impose("unconscious"), ...remind("Wakes on damage or when another creature uses an action to shake it.") } },
      { section: "entries", name: "Panicked", rules: { ...impose("frightened"), ...remind("Each turn it must Dash away by the safest, shortest route. Ends once it is at least 60 feet away and can't see the caster.") } },
      { section: "entries", name: "Sickened", rules: { ...impose("poisoned"), ...remind("Track poison for the remaining spell time.") } },
    ],
  },
  { name: "Fabricate", excluded: "Immediate change to objects or materials." },
  {
    name: "Faerie Fire",
    rules: { duration: minutes(1), concentration: true, ...remind("Objects in the area and creatures that fail the save shed Dim Light in 10 feet and gain nothing from being Invisible. Attackers who can see them have Advantage.") },
  },
  {
    name: "False Life",
    scaling: "slot",
    rules: { duration: manual, ...remind("2d4 + 4 Temporary HP, +5 per slot level above 1. Keep the old amount or take the new one. The new grant ends when depleted, replaced or after a Long Rest.") },
  },
  {
    name: "Fear",
    rules: { duration: minutes(1), concentration: true, ...impose("frightened"), ...remind("Drops what it holds. Each turn it Dashes away by the safest route unless it can't move. Ending a turn without line of sight to the caster, it makes a Wisdom save; success ends the spell on it.") },
  },
  { name: "Feather Fall", rules: { duration: minutes(1), ...remind("Falls 60 feet per round and takes no damage from landing. The spell ends for each creature as it lands.") } },
  {
    name: "Feign Death",
    rules: { duration: minutes(60), ...impose("blinded", "incapacitated"), ...remind("Appears dead. Speed 0, Resistance to all damage except Psychic, and Immunity to Poisoned.") },
  },
  {
    name: "Find Familiar",
    rules: { duration: manual, ...remind("Record form and link. The familiar rolls its own Initiative and can't attack. Recasting changes its form instead of adding one. At 0 HP it disappears until recast.") },
    skipped: {"Combat": "Companion management rule without an additional timer.", "One Familiar Only": "Companion management rule without an additional timer."},
    modes: [
      { section: "entries", name: "Disappearance of the Familiar", rules: { ...remind("Track temporary dismissal and equipment left behind.") } },
      { section: "entries", name: "Telepathic Connection", rules: { duration: next("source", "start"), ...remind("Check borrowed senses until next turn and range for touch spells.") } },
    ],
  },
  {
    name: "Find Steed",
    scaling: "slot",
    rules: { duration: manual, endsWhen: ["sourceDead"], ...remind("Record form and link. The steed shares your Initiative and, if you are Incapacitated, takes its own turn right after yours. It disappears at 0 HP, on your death or when a new cast replaces it.") },
    skipped: {"Combat": "Companion management rule without an additional timer."},
    modes: [
      { section: "entries", name: "Disappearance of the Steed", rules: { ...remind("Remove at 0 HP, on the caster's death or on a replacing cast. Carried items stay behind.") } },
    ],
  },
  {
    name: "Find the Path",
    rules: { duration: minutes(1440), concentration: true, ...remind("While on the same plane you know the distance and direction to the destination and the most direct path at each choice.") },
  },
  { name: "Find Traps", excluded: "Information or communication only." },
  {
    name: "Finger of Death",
    rules: { duration: next("source", "start"), ...remind("Only a Humanoid killed by this spell rises, at the start of your next turn, as a Zombie that follows your verbal orders.") },
  },
  { name: "Fire Bolt", scaling: "cantrip", excluded: "Resolve damage immediately; a flammable unworn, uncarried object that is hit starts burning." },
  {
    name: "Fire Shield",
    rules: { duration: minutes(10) },
    modes: [
      { name: "Warm", rules: { ...remind("Resistance to Cold damage. A creature within 5 feet that hits you with a melee attack roll takes 2d8 Fire damage.") } },
      { name: "Chill", rules: { ...remind("Resistance to Fire damage. A creature within 5 feet that hits you with a melee attack roll takes 2d8 Cold damage.") } },
    ],
  },
  { name: "Fire Storm", excluded: "Resolve damage immediately; unworn, uncarried flammable objects in the area start burning." },
  { name: "Fireball", scaling: "slot", excluded: "Resolve damage immediately; unworn, uncarried flammable objects in the area start burning." },
  { name: "Flame Blade", scaling: "slot", rules: { duration: minutes(10), concentration: true, ...remind("A Magic action makes a melee spell attack: 3d6 plus spellcasting modifier Fire, +1d6 per slot level above 2. A released blade vanishes; a Bonus Action evokes it again.") } },
  { name: "Flame Strike", scaling: "slot", excluded: "Resolve the hit, damage or destruction immediately." },
  { name: "Flaming Sphere", scaling: "slot", rules: { duration: minutes(1), concentration: true, ...remind("A Bonus Action moves it up to 30 feet; entering a creature's space forces its save and stops the sphere for the turn, even on a success. That creature, or one ending a turn within 5 feet, makes a Dexterity save: 2d6 Fire (+1d6 per slot level above 2), half on success. Unworn, uncarried flammables it touches burn.") } },
  {
    name: "Flesh to Stone",
    rules: { duration: minutes(1), concentration: true, ...impose("restrained"), ...repeat("con", "end", "manual", "manual"), ...remind("Count three successes or failures. At three failures switch to stone for remaining duration and check permanence.") },
    modes: [
      { name: "Initial success", rules: { duration: next("source", "start"), saves: [], conditions: [], concentration: false, ...remind("Speed zero.") } },
      { name: "Stone", rules: { saves: [], ...impose("petrified"), ...remind("Petrified. If Concentration lasts the full duration, switch to Permanent stone.") } },
      { name: "Permanent stone", rules: { duration: manual, concentration: false, saves: [], ...impose("petrified"), ...remind("Petrified until Greater Restoration or similar magic ends it.") } },
    ],
  },
  {
    name: "Fly",
    scaling: "slot",
    rules: { duration: minutes(10), concentration: true, ...remind("Fly Speed 60 feet and can hover; falls if still aloft when it ends. Add one recipient per extra slot level.") },
  },
  {
    name: "Fog Cloud",
    scaling: "slot",
    rules: { duration: minutes(60), concentration: true, ...remind("Add twenty feet of radius per extra slot level. Check wind dispersal.") },
  },
  {
    name: "Forbiddance",
    rules: { duration: minutes(1440), ...remind("No teleporting, portals or planar travel into the area. Chosen creature types take 5d10 Radiant or Necrotic on first entering on a turn or ending one inside, unless they spoke the password. Thirty daily castings make it last until dispelled.") },
  },
  {
    name: "Forcecage",
    rules: { duration: minutes(60), concentration: true, ...remind("No nonmagical exit. A teleport or planar exit needs a Charisma save; failure wastes it. Dispel Magic has no effect.") },
    modes: [
      { name: "Box", rules: { ...remind("Solid walls block matter and spells. No nonmagical exit. A teleport or planar exit needs a Charisma save; failure wastes it. Dispel Magic has no effect.") } },
      { name: "Cage", rules: { ...remind("Barred cage. No nonmagical exit. A teleport or planar exit needs a Charisma save; failure wastes it. Dispel Magic has no effect.") } },
    ],
  },
  { name: "Foresight", rules: { duration: minutes(480), ...remind("Advantage on D20 Tests, and attack rolls against the target have Disadvantage. Ends if the spell is cast again.") } },
  {
    name: "Fount of Moonlight",
    rules: { duration: minutes(10), concentration: true, ...remind("Resistance to Radiant damage; melee hits add 2d6 Radiant. A Reaction after damage from a visible creature within 60 feet forces a Constitution save or Blinded.") },
    modes: [
      { name: "Retaliation", rules: { duration: next("source", "end"), concentration: false, ...impose("blinded"), ...remind("Blinded until the end of the caster's next turn.") } },
    ],
  },
  {
    name: "Freedom of Movement",
    scaling: "slot",
    rules: { duration: minutes(60), ...remind("Ignores Difficult Terrain; magic can't reduce Speed, Paralyze or Restrain. Swim Speed equals Speed. 5 feet of movement escapes nonmagical restraints or a grapple. Add one recipient per extra slot level.") },
  },
  {
    name: "Friends",
    rules: { duration: minutes(1), concentration: true, ...impose("charmed"), ...remind("Ends if the target takes damage or the caster makes an attack roll, deals damage or forces a save. The target then knows it was Charmed. It succeeds automatically against this caster's Friends for 24 hours.") },
    modes: [
      { name: "Repeat immunity", rules: { duration: minutes(1440), concentration: false, conditions: [], ...remind("Automatically succeeds against this caster's Friends.") } },
    ],
  },
  {
    name: "Gaseous Form",
    scaling: "slot",
    rules: { duration: minutes(60), concentration: true, ...remind("Only movement is a 10-foot hovering Fly Speed. Can't talk, handle objects, attack or cast. Resistance to Bludgeoning, Piercing and Slashing, Immunity to Prone, Advantage on Strength, Dexterity and Constitution saves. Ends for a target at 0 HP or by its Magic action. Add one recipient per extra slot level.") },
  },
  { name: "Gate", rules: { duration: minutes(1), concentration: true, ...remind("Travel only through the front of the portal; a traveller appears in the nearest unoccupied space on the other plane.") } },
  {
    name: "Geas",
    scaling: "slot",
    rules: { duration: minutes(43200), ...impose("charmed"), ...remind("Acting directly against the command deals 5d10 Psychic damage, at most once a day. Ends on Remove Curse, Greater Restoration, Wish or a suicidal command.") },
    modes: [
      { name: "Slot 7-8", rules: { duration: minutes(525600) } },
      { name: "Slot 9", rules: { duration: manual, ...remind("Acting directly against the command deals 5d10 Psychic damage, at most once a day. Until Remove Curse, Greater Restoration or Wish, or a suicidal command.") } },
    ],
  },
  { name: "Gentle Repose", rules: { duration: minutes(14400), ...remind("No decay or undeath; these days don't count against raising the dead.") } },
  {
    name: "Giant Insect",
    scaling: "slot",
    rules: { duration: minutes(10), concentration: true, ...remind("Select form and slot statistics. Act after caster and dismiss at zero HP.") },
    modes: [
      { name: "Centipede", rules: { ...remind("Use Centipede statistics for the slot. Act after caster and remove at zero HP.") } },
      { name: "Spider", rules: { ...remind("Use Spider statistics for the slot. Act after caster and remove at zero HP.") } },
      { name: "Wasp", rules: { ...remind("Use Wasp statistics for the slot. Act after caster and remove at zero HP.") } },
    ],
  },
  { name: "Glibness", rules: { duration: minutes(60), ...remind("On Charisma checks you may replace the roll with 15. Magic that tests truth reads you as truthful.") } },
  {
    name: "Globe of Invulnerability",
    scaling: "slot",
    rules: { duration: minutes(1), concentration: true, ...remind("The 10-foot barrier doesn't move. Spells of level 5 or lower cast from outside (+1 level per slot above 6) have no effect inside.") },
  },
  {
    name: "Glyph of Warding",
    scaling: "slot",
    rules: { duration: manual, ...remind("Record trigger and payload. The glyph breaks if its surface or object is moved more than 10 feet, and the spell ends when triggered.") },
    modes: [
      { section: "entries", name: "Explosive Rune", rules: { ...remind("Record element, trigger and exceptions. On trigger the spell ends: 20-foot radius, Dexterity save, 5d8 (+1d8 per slot level above 3), half on success. Breaks if moved more than 10 feet.") } },
      { section: "entries", name: "Set the Trigger", rules: { ...remind("Record the trigger and who doesn't activate it, then track the Explosive Rune or Spell Glyph. Breaks if moved more than 10 feet.") } },
      { section: "entries", name: "Spell Glyph", rules: { ...remind("Record the stored spell, trigger and exceptions. On trigger the glyph ends: a targeted spell targets the intruder, an area centers on them, and hostile summons or harmful objects and traps appear as close as possible and attack. A Concentration spell lasts its full duration. Breaks if moved more than 10 feet.") } },
    ],
  },
  { name: "Goodberry", rules: { duration: minutes(1440), ...remind("Ten berries. A Bonus Action eats one and restores 1 HP.") } },
  {
    name: "Grasping Vine",
    scaling: "slot",
    rules: { duration: minutes(1), concentration: true, ...remind("A melee spell attack within 30 feet of the vine on casting and by a Bonus Action later: 4d8 Bludgeoning, pull 30 feet, grapple if Huge or smaller. One grapple, +1 per slot level above 4.") },
    modes: [
      { name: "Held", rules: { duration: manual, concentration: false, ...whileConcentrating(), ...impose("grappled"), ...remind("Escape DC is the caster's spell save DC. Release on escape, dismissal or loss of the vine.") } },
    ],
  },
  {
    name: "Grease",
    rules: { duration: minutes(1), ...remind("Difficult Terrain. Creatures in it when it appears, or entering or ending a turn there, make a Dexterity save or fall Prone.") },
    modes: [
      { name: "Knocked prone", rules: { duration: manual, concentration: false, ...impose("prone"), ...remind("Clear when standing.") } },
    ],
  },
  { name: "Greater Invisibility", rules: { duration: minutes(1), concentration: true, ...impose("invisible") } },
  { name: "Greater Restoration", excluded: "Remove an existing condition, penalty or curse." },
  { name: "Guardian of Faith", rules: { duration: minutes(480), ...remind("An enemy first moving within 10 feet on a turn, or starting its turn there, makes a Dexterity save: 20 Radiant, half on success. Gone after 60 damage dealt.") } },
  {
    name: "Guards and Wards",
    rules: { duration: minutes(1440), ...remind("Record the area, exempt creatures and password. Dispel Magic ends one of the four effects, never the ward itself, which ends when all four are gone.") },
    modes: [
      { section: "entries", name: "Corridors", rules: { ...remind("Heavily Obscured. At each branch a creature other than you has a 50% chance to believe it goes the opposite way from the one chosen.") } },
      { section: "entries", name: "Doors", rules: { ...remind("Track locked and concealed exits.") } },
      { section: "entries", name: "Other Spell Effect", rules: { ...remind("Record added magic and affected locations.") } },
      { section: "entries", name: "Stairs", rules: { ...remind("Start a ten-minute regrowth timer after web destruction.") } },
    ],
  },
  { name: "Guidance", rules: { duration: minutes(1), concentration: true, ...remind("Add 1d4 to ability checks using the chosen skill.") } },
  {
    name: "Guiding Bolt",
    scaling: "slot",
    rules: { duration: next("source", "end"), ...remind("Spend advantage on the next attack against this target.") },
  },
  { name: "Gust of Wind", rules: { duration: minutes(1), concentration: true, ...remind("Strength save when it appears and at the end of a turn in the Line, or pushed 15 feet. Moving toward the caster costs double. A Bonus Action changes direction.") } },
  { name: "Hail of Thorns", scaling: "slot", excluded: "Resolve the hit, damage or destruction immediately." },
  {
    name: "Hallow",
    rules: { duration: manual, ...remind("Record ward and optional extra effect until dispelled. Apply only to selected groups.") },
    modes: [
      { section: "entries", name: "Extra Effect", rules: { ...remind("Record which of the ten listed extra effects applies.") } },
      { section: "extra", name: "Courage", rules: { ...remind("Prevent new fear for selected groups inside.") } },
      { section: "extra", name: "Darkness", rules: { ...remind("Check vision and conflicting light effects.") } },
      { section: "extra", name: "Daylight", rules: { ...remind("Check illumination and competing darkness.") } },
      { section: "extra", name: "Extradimensional Interference", rules: { ...remind("Chosen types can't teleport or travel between planes into or out of the area.") } },
      { section: "extra", name: "Fear", rules: { ...impose("frightened"), ...remind("Clear fear on exit.") } },
      { section: "extra", name: "Peaceful Rest", rules: { ...remind("Check protection against undeath.") } },
      { section: "extra", name: "Resistance", rules: { ...remind("Record protected type and groups.") } },
      { section: "extra", name: "Silence", rules: { ...remind("Block sound across the boundary.") } },
      { section: "extra", name: "Tongues", rules: { ...remind("Check shared speech inside.") } },
      { section: "extra", name: "Vulnerability", rules: { ...remind("Record damage type and affected groups.") } },
      { section: "entries", name: "Hallowed Ward", rules: { ...remind("Chosen types can't willingly enter; their possession, Charmed and Frightened don't affect creatures inside.") } },
    ],
  },
  { name: "Hallucinatory Terrain", rules: { duration: minutes(1440), ...remind("Touch is unchanged. A Study action with Intelligence (Investigation) against the spell DC disbelieves it.") } },
  {
    name: "Harm",
    rules: { duration: manual, ...remind("Record maximum HP loss on failure until restored.") },
    instant: ["Initial damage"],
  },
  {
    name: "Haste",
    rules: { duration: minutes(1), concentration: true, ...remind("Speed doubled, +2 AC, Advantage on Dexterity saves and an extra action each turn: one attack only, Dash, Disengage, Hide or Utilize. When the spell ends, apply Lethargy.") },
    modes: [
      { name: "Lethargy", rules: { duration: next("target", "end"), concentration: false, ...impose("incapacitated"), ...remind("Speed zero.") } },
    ],
  },
  { name: "Heal", scaling: "slot", excluded: "Restore vitals and clear existing conditions immediately." },
  { name: "Healing Word", scaling: "slot", excluded: "Resolve damage, healing, movement or vitals immediately." },
  {
    name: "Heat Metal",
    scaling: "slot",
    rules: { duration: minutes(1), concentration: true, ...remind("2d8 Fire on contact (+1d8 per slot level above 2), again by Bonus Action while in range. A holder or wearer damaged by it makes a Constitution save or drops it if able; otherwise apply Retained object.") },
    modes: [
      { name: "Retained object", rules: { duration: next("source", "start"), concentration: false, ...remind("Disadvantage on attack rolls and ability checks until the caster's next turn starts.") } },
    ],
  },
  { name: "Hellish Rebuke", scaling: "slot", excluded: "Resolve the hit, damage or destruction immediately." },
  {
    name: "Heroes' Feast",
    rules: { duration: minutes(1440), ...remind("After the hour-long meal: Resistance to Poison, Immunity to Frightened and Poisoned, +2d10 maximum HP and that many HP.") },
  },
  {
    name: "Heroism",
    scaling: "slot",
    rules: { duration: minutes(1), concentration: true, ...remind("Immune to Frightened. Gains Temporary HP equal to the caster's spellcasting modifier at the start of its turns. Add one recipient per extra slot level.") },
  },
  {
    name: "Hex",
    scaling: "slot",
    rules: { duration: minutes(60), concentration: true, ...remind("Your attack hits on the target add 1d6 Necrotic; it has Disadvantage on checks with the chosen ability. If the target drops to 0 HP, even while making death saves, you may transfer the curse to a new creature as a Bonus Action on a later turn. Keep concentration and remaining time.") },
    modes: [
      { name: "Slot 2", rules: { duration: minutes(240) } },
      { name: "Slot 3-4", rules: { duration: minutes(480) } },
      { name: "Slot 5+", rules: { duration: minutes(1440) } },
    ],
  },
  {
    name: "Hold Monster",
    scaling: "slot",
    rules: { duration: minutes(1), concentration: true, ...impose("paralyzed"), ...repeat("wis"), ...remind("Select only failed targets. Each repeat save releases that recipient independently. Add one recipient per extra slot level.") },
  },
  {
    name: "Hold Person",
    scaling: "slot",
    rules: { duration: minutes(1), concentration: true, ...impose("paralyzed"), ...repeat("wis"), ...remind("Select only failed targets. Each repeat save releases that recipient independently. Add one recipient per extra slot level.") },
  },
  {
    name: "Holy Aura",
    rules: { duration: minutes(1), concentration: true, ...remind("Chosen creatures within 30 feet have Advantage on saves and attack rolls against them have Disadvantage. A Fiend or Undead hitting one with a melee attack roll makes a Constitution save or is Blinded until the end of its next turn.") },
    modes: [
      { name: "Attacker", rules: { duration: next("target", "end"), concentration: false, ...impose("blinded"), ...remind("A Fiend or Undead that failed its Constitution save after a melee attack roll hit a protected creature.") } },
    ],
  },
  {
    name: "Hunger of Hadar",
    scaling: "slot",
    rules: { duration: minutes(1), concentration: true, ...remind("Difficult Terrain; Blinded while fully inside. Starting a turn there deals 2d6 Cold; ending one needs a Dexterity save or 2d6 Acid. One of the two gains 1d6 per slot level above 3.") },
    modes: [
      { name: "Fully inside", rules: { duration: manual, concentration: false, ...whileConcentrating(), ...impose("blinded") } },
    ],
  },
  {
    name: "Hunter's Mark",
    scaling: "slot",
    rules: { duration: minutes(60), concentration: true, ...remind("Your attack hits add 1d6 Force; Advantage on Perception and Survival to find the target. If it drops to 0 HP, a Bonus Action moves the mark to a creature you see in range. Keep the remaining time.") },
    modes: [
      { name: "Slot 3-4", rules: { duration: minutes(480) } },
      { name: "Slot 5+", rules: { duration: minutes(1440) } },
    ],
  },
  {
    name: "Hypnotic Pattern",
    rules: { duration: minutes(1), concentration: true, conditions: [{ name: "charmed" }, { name: "incapacitated", dependsOn: "charmed" }], ...remind("Speed 0 while Charmed. Ends for a creature that takes damage or that someone uses an action to shake.") },
  },
  { name: "Ice Knife", scaling: "slot", excluded: "Resolve the hit, damage or destruction immediately." },
  {
    name: "Ice Storm",
    scaling: "slot",
    rules: { duration: next("source", "end"), ...remind("Mark difficult terrain.") },
    instant: ["Initial damage"],
  },
  { name: "Identify", excluded: "Information or communication only." },
  { name: "Illusory Script", rules: { duration: minutes(14400), ...remind("Record authorized readers. Truesight reads the hidden message.") } },
  {
    name: "Imprisonment",
    rules: { duration: manual, ...remind("Record release terms and chosen prison until freed.") },
    modes: [
      { name: "Successful save", rules: { duration: minutes(1440), ...remind("Target is immune to Imprisonment from any caster.") } },
      { section: "entries", name: "Burial", rules: { ...remind("Record burial location. No teleporting or Divination finding; needs no air, food or drink and doesn't age. Ends on the chosen trigger or a level 9 Dispel Magic on prison or component.") } },
      { section: "entries", name: "Chaining", rules: { ...impose("restrained"), ...remind("Can't be moved. No teleporting or Divination finding; needs no air, food or drink and doesn't age. Ends on the chosen trigger or a level 9 Dispel Magic on prison or component.") } },
      { section: "entries", name: "Ending the Spell", rules: { ...remind("Record the trigger. A level 9 Dispel Magic on the prison or component also ends it.") } },
      { section: "entries", name: "Hedged Prison", rules: { ...remind("Record the demiplane. No teleporting or Divination finding; needs no air, food or drink and doesn't age. Ends on the chosen trigger or a level 9 Dispel Magic on prison or component.") } },
      { section: "entries", name: "Minimus Containment", rules: { ...remind("Record the container. No teleporting or Divination finding; needs no air, food or drink and doesn't age. Ends on the chosen trigger or a level 9 Dispel Magic on prison or component.") } },
      { section: "entries", name: "Slumber", rules: { ...impose("unconscious"), ...remind("Can't be woken. No teleporting or Divination finding; needs no air, food or drink and doesn't age. Ends on the chosen trigger or a level 9 Dispel Magic on prison or component.") } },
    ],
  },
  {
    name: "Incendiary Cloud",
    rules: { duration: minutes(1), concentration: true, ...remind("Heavily Obscured. Once per turn, on appearing or moving onto a creature, or on entering or ending a turn inside: Dexterity save, 10d8 Fire, half on success. At your turn start it moves 10 feet away in a direction you choose. Strong wind ends it.") },
  },
  { name: "Inflict Wounds", scaling: "slot", excluded: "Resolve the hit, damage or destruction immediately." },
  {
    name: "Insect Plague",
    scaling: "slot",
    rules: { duration: minutes(10), concentration: true, ...remind("Lightly Obscured, Difficult Terrain; the swarm doesn't move. Once per turn, on appearing, first entry or ending a turn inside: Constitution save, 4d10 Piercing (+1d10 per slot level above 5), half on success.") },
  },
  {
    name: "Invisibility",
    scaling: "slot",
    rules: { duration: minutes(60), concentration: true, ...impose("invisible"), ...remind("Ends for a recipient after it makes an attack roll, deals damage or casts a spell. Add one recipient per extra slot level.") },
  },
  {
    name: "Jallarzi's Storm of Radiance",
    scaling: "slot",
    rules: { duration: minutes(1), concentration: true, ...remind("Inside: Blinded, Deafened, no Verbal components. Constitution save once per turn when it appears, on first entry or ending a turn inside: 2d10 Radiant plus 2d10 Thunder (each +1d10 per slot level above 5), half on success.") },
    modes: [
      { name: "Inside", rules: { duration: manual, concentration: false, ...whileConcentrating(), ...impose("blinded", "deafened"), ...remind("Also can't cast spells with a Verbal component while inside.") } },
    ],
  },
  { name: "Jump", scaling: "slot", rules: { duration: minutes(1), ...remind("Once on each of its own turns, a recipient can jump up to 30 feet for 10 feet of movement. Add one recipient per extra slot level.") } },
  {
    name: "Knock",
    rules: { duration: minutes(10), ...remind("Suppress an Arcane Lock only. Ordinary unlocking is immediate.") },
    instant: ["Mundane lock"],
  },
  { name: "Legend Lore", excluded: "Information or communication only." },
  { name: "Leomund's Secret Chest", rules: { duration: manual, ...remind("After 60 days there is a cumulative 5% chance at the end of each day that the spell ends. It also ends if recast or the replica is destroyed.") } },
  { name: "Leomund's Tiny Hut", rules: { duration: minutes(480), ...remind("Only creatures and objects inside at casting pass through. Spells of level 3 or lower can't be cast through it, nor their effects extend in. Opaque outside, clear inside. Ends if the caster leaves or recasts.") } },
  { name: "Lesser Restoration", excluded: "Clear a condition without imposing a replacement." },
  { name: "Levitate", rules: { duration: minutes(10), concentration: true, ...remind("Moves only by pushing or pulling on surfaces in reach. The caster can change height up to 20 feet per turn (Magic action, or part of the move on self). Floats down when it ends.") } },
  { name: "Light", rules: { duration: minutes(60), ...remind("Bright Light 20 feet, Dim 20 more. Opaque cover blocks it. Ends if recast.") } },
  { name: "Lightning Arrow", scaling: "slot", excluded: "Resolve the hit, damage or destruction immediately." },
  { name: "Lightning Bolt", scaling: "slot", excluded: "Resolve the hit, damage or destruction immediately." },
  { name: "Locate Animals or Plants", excluded: "Information or communication only." },
  { name: "Locate Creature", rules: { duration: minutes(60), concentration: true, ...remind("Know the direction to the creature within 1,000 feet. Fails through lead or if the creature has changed form.") } },
  { name: "Locate Object", rules: { duration: minutes(10), concentration: true, ...remind("Know the direction to the object within 1,000 feet. Fails through lead.") } },
  { name: "Longstrider", scaling: "slot", rules: { duration: minutes(60), ...remind("Speed +10 feet. Add one recipient per extra slot level.") } },
  { name: "Mage Armor", rules: { duration: minutes(480), ...remind("Base AC 13 plus Dexterity modifier. Ends if the target dons armor.") } },
  { name: "Mage Hand", rules: { duration: minutes(1), ...remind("A Magic action controls the hand and moves it 30 feet. It can't attack, activate magic items or carry over 10 pounds. Vanishes beyond 30 feet or on recast.") } },
  {
    name: "Magic Circle",
    scaling: "slot",
    rules: { duration: minutes(60), ...remind("Choose direction and creature types. Add an hour per extra slot level.") },
    modes: [
      { name: "Normal", rules: { ...remind("Chosen types can't willingly enter (teleport or planar entry needs a Charisma save), have Disadvantage attacking those inside and can't possess, Charm or Frighten them. Add an hour per extra slot level.") } },
      { name: "Reversed", rules: { ...remind("Chosen types can't willingly leave (teleport or planar exit needs a Charisma save), have Disadvantage attacking those outside and can't possess, Charm or Frighten them. Add an hour per extra slot level.") } },
    ],
  },
  {
    name: "Magic Jar",
    rules: { duration: manual, ...remind("In the container: no movement or Reactions, only projecting up to 100 feet. In a host: use its HP, Hit Dice, Str, Dex, Con, Speed and senses. If the host dies, Charisma save against your own DC: success returns you to a container within 100 feet, else you die. When it ends, you die if your body is more than 100 feet away or dead.") },
    modes: [
      { name: "Trapped soul", rules: { ...impose("incapacitated"), ...remind("The soul can't move. The host body still acts under the caster.") } },
      { name: "Resisted possession", rules: { duration: minutes(1440), ...remind("Block another attempt against this target.") } },
    ],
  },
  { name: "Magic Missile", scaling: "slot", excluded: "Resolve the hit, damage or destruction immediately." },
  {
    name: "Magic Mouth",
    rules: { duration: manual, ...remind("Record message, trigger and whether it resets after playback.") },
  },
  {
    name: "Magic Weapon",
    scaling: "slot",
    rules: { duration: minutes(60), ...remind("Use +2 at slots 3\u20135 or +3 above that. Clear on recast.") },
  },
  {
    name: "Major Image",
    scaling: "slot",
    rules: { duration: minutes(10), concentration: true, ...remind("A Magic action moves and changes the image. Touch or a Study action with Investigation against the spell DC reveals it. It can't deal damage or cause conditions.") },
    modes: [
      { name: "Slot 4+", rules: { duration: manual, concentration: false, ...remind("Lasts until dispelled. A Magic action moves it. Touch or a Study action with Investigation against the spell DC reveals it. It can't deal damage or cause conditions.") } },
    ],
  },
  { name: "Mass Cure Wounds", scaling: "slot", excluded: "Resolve damage, healing, movement or vitals immediately." },
  { name: "Mass Heal", excluded: "Restore vitals and clear existing conditions immediately." },
  { name: "Mass Healing Word", scaling: "slot", excluded: "Resolve damage, healing, movement or vitals immediately." },
  {
    name: "Mass Suggestion",
    scaling: "slot",
    rules: { duration: minutes(1440), ...impose("charmed"), ...remind("Record the suggestion. Release a target when it completes the task or takes damage from the caster or the caster's allies.") },
    modes: [
      { name: "Slot 7", rules: { duration: minutes(14400) } },
      { name: "Slot 8", rules: { duration: minutes(43200) } },
      { name: "Slot 9", rules: { duration: minutes(527040) } },
    ],
  },
  { name: "Maze", rules: { duration: minutes(10), concentration: true, ...remind("A Study action with a DC 20 Intelligence (Investigation) check escapes and ends the spell. Returns to the space left or the nearest free one.") } },
  {
    name: "Meld into Stone",
    rules: { duration: minutes(480), ...remind("Can't move or see outside; Disadvantage to hear outside; can cast on self. 5 feet of movement leaves and ends it. Expelled Prone with 6d6 Force if the stone no longer fits, 50 Force if destroyed.") },
    modes: [
      { name: "Knocked prone", rules: { duration: manual, concentration: false, ...impose("prone"), ...remind("Clear when standing.") } },
    ],
  },
  {
    name: "Melf's Acid Arrow",
    scaling: "slot",
    rules: { duration: next("target", "end"), ...remind("Only after a hit: 2d4 Acid (+1d4 per slot level above 2) at the end of this turn.", "end") },
    instant: ["Miss"],
  },
  { name: "Mending", excluded: "Immediate change to objects or materials." },
  { name: "Message", excluded: "The whispered exchange resolves immediately." },
  { name: "Meteor Swarm", excluded: "Resolve damage immediately; unworn, uncarried flammable objects in the area start burning." },
  { name: "Mind Blank", rules: { duration: minutes(1440), ...remind("Immune to Psychic damage and Charmed. No magic can read, locate, observe or control the target.") } },
  {
    name: "Mind Sliver",
    scaling: "cantrip",
    rules: { duration: next("source", "end"), ...remind("Spend the d4 penalty on the next save.") },
  },
  { name: "Mind Spike", scaling: "slot", rules: { duration: minutes(60), concentration: true, ...remind("The caster knows the target's location on the same plane. It can't hide from the caster and gains nothing from being Invisible against them.") } },
  {
    name: "Minor Illusion",
    rules: { duration: minutes(1) },
    modes: [
      { section: "entries", name: "Image", rules: { ...remind("Physical interaction reveals the image; a Study action with Investigation against the spell DC too. Ends if recast. Only Improved Illusions lets one casting hold both sound and image.") } },
      { section: "entries", name: "Sound", rules: { ...remind("A Study action with Investigation against the spell DC reveals the sound. Ends if recast. Only Improved Illusions lets one casting hold both sound and image.") } },
    ],
  },
  { name: "Mirage Arcane", rules: { duration: minutes(14400), ...remind("The illusion is tangible and can make or remove Difficult Terrain. Truesight sees through it but it can still be touched.") } },
  { name: "Mirror Image", rules: { duration: minutes(1), ...remind("When hit, roll 1d6 per duplicate; any 3+ destroys a duplicate instead. No effect against Blinded attackers, Blindsight or Truesight. Ends when none remain.") } },
  {
    name: "Mislead",
    rules: { duration: minutes(60), concentration: true, ...impose("invisible"), ...remind("Invisibility ends after an attack roll, damage dealt or any spell cast; keep the effect for the double. A Magic action moves the double up to twice Speed; you see and hear through it.") },
  },
  { name: "Misty Step", excluded: "Resolve travel and arrival immediately." },
  { name: "Modify Memory", scaling: "slot", rules: { duration: minutes(1), concentration: true, conditions: [{ name: "charmed" }, { name: "incapacitated", dependsOn: "charmed" }], ...remind("Unaware of surroundings but hears the caster. Damage, or another spell targeting it, ends it with no memory changed. The target must understand your language for changes to take root. A finished new memory takes hold when it ends and lasts until Remove Curse or Greater Restoration.") } },
  { name: "Moonbeam", scaling: "slot", rules: { duration: minutes(1), concentration: true, ...remind("Constitution save once per turn when it appears or moves onto a creature, or on entering or ending a turn inside: 2d10 Radiant (+1d10 per slot level above 2), half on success. An already shape-shifted creature that fails also reverts and can't shape-shift again until it leaves. A Magic action moves it 60 feet.") } },
  { name: "Mordenkainen's Faithful Hound", rules: { duration: minutes(480), ...remind("At your turn start one enemy within 5 feet makes a Dexterity save or takes 4d8 Force. A Magic action moves it 30 feet. It barks at Small or larger creatures within 30 feet without the password; Truesight 30 feet. Ends beyond 300 feet from you.") } },
  { name: "Mordenkainen's Magnificent Mansion", rules: { duration: minutes(1440), ...remind("Only the caster and designated creatures enter while the door is open. At the end everything inside is expelled to the entrance.") } },
  { name: "Mordenkainen's Private Sanctum", scaling: "slot", rules: { duration: minutes(1440), ...remind("Record the Cube (up to 100 feet, +100 per slot level above 4) and which protections are active: sound, vision, sensors, Divination targeting, teleporting, planar travel.") } },
  { name: "Mordenkainen's Sword", rules: { duration: minutes(1), concentration: true, ...remind("On casting and by a Bonus Action after moving it 30 feet: melee spell attack within 5 feet, 4d12 plus spellcasting modifier Force.") } },
  { name: "Move Earth", rules: { duration: minutes(120), concentration: true, ...remind("A change takes 10 minutes; every 10 minutes of Concentration you may choose a new area. Not natural stone or stone construction.") } },
  { name: "Nondetection", rules: { duration: minutes(480), ...remind("Can't be targeted by Divination spells or seen through scrying sensors.") } },
  {
    name: "Nystul's Magic Aura",
    rules: { duration: minutes(1440) },
    modes: [
      { section: "entries", name: "False Aura (Object)", rules: { ...remind("Record apparent school. Thirty daily castings make it last until dispelled.") } },
      { section: "entries", name: "Mask (Creature)", rules: { ...remind("Record assumed creature type. Thirty daily castings make it last until dispelled.") } },
    ],
  },
  {
    name: "Otiluke's Freezing Sphere",
    scaling: "slot",
    rules: { duration: minutes(1), ...remind("Track an unthrown globe separately from ice and trapped swimmers.") },
    instant: ["Immediate blast"],
    modes: [
      { name: "Delayed globe", rules: { ...remind("Explodes on impact or after 1 minute: 60-foot radius, Constitution save, 10d6 Cold (+1d6 per slot level above 6), half on success.") } },
      { name: "Frozen surface", rules: { ...remind("Track melting and trapped swimmers.") } },
      { name: "Trapped swimmer", rules: { ...impose("restrained"), ...remind("An action and Athletics against the spell save DC breaks free.") } },
    ],
  },
  { name: "Otiluke's Resilient Sphere", rules: { duration: minutes(1), concentration: true, ...remind("Nothing passes in or out and nothing inside or outside is damaged across it. An action rolls the sphere at half Speed. Disintegrate on it destroys it harmlessly.") } },
  {
    name: "Otto's Irresistible Dance",
    rules: { duration: minutes(1), concentration: true, ...impose("charmed"), ...remind("All movement is spent dancing in place. Disadvantage on Dexterity saves and attacks; attacks against it have Advantage. It can use an action for a Wisdom save to end the spell.") },
    modes: [
      { name: "Initial success", rules: { duration: next("target", "end"), concentration: false, conditions: [], ...remind("Spend movement dancing in place.") } },
    ],
  },
  { name: "Pass without Trace", rules: { duration: minutes(60), concentration: true, ...remind("You and chosen creatures within 30 feet have +10 to Stealth checks and leave no tracks.") } },
  { name: "Passwall", rules: { duration: minutes(60), ...remind("When the passage closes, creatures and objects inside are ejected safely to the nearest free space.") } },
  {
    name: "Phantasmal Force",
    rules: { duration: minutes(1), concentration: true, ...remind("A Study action with Investigation against the spell DC ends it. On your turns a dangerous phantasm can deal 2d8 Psychic if the target is in it or within 5 feet.") },
  },
  {
    name: "Phantasmal Killer",
    scaling: "slot",
    rules: { duration: minutes(1), concentration: true, ...repeat("wis"), ...remind("Disadvantage on ability checks and attack rolls. A failed repeat deals 4d10 Psychic (+1d10 per slot level above 4).") },
  },
  { name: "Phantom Steed", rules: { duration: minutes(60), ...remind("A Riding Horse with Speed 100 feet. Ends early if it takes any damage. The rider has 1 minute to dismount when it fades.") } },
  { name: "Planar Ally", rules: { duration: manual, ...remind("Record service terms and agreed end.") } },
  {
    name: "Planar Binding",
    scaling: "slot",
    rules: { duration: minutes(1440), ...remind("Record service and slot duration. Extend linked summon accordingly.") },
    modes: [
      { name: "Slot 6", rules: { duration: minutes(14400) } },
      { name: "Slot 7", rules: { duration: minutes(43200) } },
      { name: "Slot 8", rules: { duration: minutes(259200) } },
      { name: "Slot 9", rules: { duration: minutes(527040) } },
    ],
  },
  { name: "Plane Shift", excluded: "Resolve travel and arrival immediately." },
  {
    name: "Plant Growth",
    rules: { duration: manual, ...remind("Mark overgrown terrain or record one year of enrichment.") },
    modes: [
      { section: "entries", name: "Enrichment", rules: { duration: minutes(525600), ...remind("Plants within half a mile yield double when harvested.") } },
      { section: "entries", name: "Overgrowth", rules: { ...remind("Each foot moved costs 4 feet. Record excluded areas.") } },
    ],
  },
  { name: "Poison Spray", scaling: "cantrip", excluded: "Resolve the hit, damage or destruction immediately." },
  { name: "Polymorph", rules: { duration: minutes(60), concentration: true, ...remind("Temporary HP equal to the Beast's HP; the spell ends on the target when they are gone, and remove what is left when the spell ends. Use the Beast's statistics but keep HP and creature type. No speech, spellcasting or gear.") } },
  { name: "Power Word Fortify", excluded: "Resolve damage, healing, movement or vitals immediately." },
  { name: "Power Word Heal", excluded: "Restore vitals and clear existing conditions immediately." },
  { name: "Power Word Kill", excluded: "Resolve the hit, damage or destruction immediately." },
  {
    name: "Power Word Stun",
    rules: { duration: manual, ...impose("stunned"), ...repeat("con"), ...remind("Choose the brief speed loss above 150 HP. Otherwise repeat until released.") },
    modes: [
      { name: "Above 150 HP", rules: { duration: next("source", "start"), saves: [], conditions: [], ...remind("Speed zero.") } },
    ],
  },
  {
    name: "Prayer of Healing",
    scaling: "slot",
    rules: { duration: manual, ...remind("Can't be affected by Prayer of Healing again, healing included, until it finishes a Long Rest.") },
  },
  {
    name: "Prestidigitation",
    rules: { duration: minutes(60), ...remind("Up to three lasting creations at once across mark, sensation and creation.") },
    skipped: {"Clean or Soil": "Immediate sensory or physical change.", "Fire Play": "Immediate sensory or physical change.", "Sensory Effect": "Immediate sensory or physical change."},
    modes: [
      { section: "entries", name: "Magic Mark", rules: { ...remind("The mark lasts one hour. It counts toward the three lasting creations.") } },
      { section: "entries", name: "Minor Creation", rules: { duration: next("source", "end"), ...remind("The trinket or image lasts until the end of your next turn. It counts toward the three lasting creations.") } },
      { section: "entries", name: "Minor Sensation", rules: { ...remind("Temperature or flavor lasts one hour. It counts toward the three lasting creations.") } },
    ],
  },
  {
    name: "Prismatic Spray",
    rules: { duration: manual, ...remind("Choose a lingering ray result.") },
    instant: ["Red", "Orange", "Yellow", "Green", "Blue"],
    modes: [
      { name: "Indigo", rules: { duration: manual, ...impose("restrained"), ...repeat("con", "end", "manual", "manual"), ...remind("Count successes and failures separately. Three successes end it; three failures turn it Petrified until Greater Restoration or similar.") } },
      { name: "Petrified", rules: { duration: manual, ...impose("petrified"), ...remind("Clear when restored.") } },
      { name: "Violet", rules: { duration: next("source", "start"), ...impose("blinded"), ...remind("At expiry make a Wisdom save. Blindness ends either way; a failure sends it to another plane.") } },
    ],
  },
  {
    name: "Prismatic Wall",
    rules: { duration: minutes(10), ...remind("You and designated creatures pass unharmed. Others that see it, on coming within 20 feet or starting there, make a Constitution save or are Blinded. Crossing makes a Dexterity save per layer. Layers are destroyed one at a time, red to violet; track which remain.") },
    instant: ["Red", "Orange", "Yellow", "Green", "Blue"],
    modes: [
      { name: "Nearby", rules: { duration: minutes(1), ...impose("blinded"), ...remind("Blinded for 1 minute after the failed save near the wall.") } },
      { name: "Indigo", rules: { duration: manual, ...impose("restrained"), ...repeat("con", "end", "manual", "manual"), ...remind("Count successes and failures separately. Three successes end it; three failures turn it Petrified until Greater Restoration or similar.") } },
      { name: "Petrified", rules: { duration: manual, ...impose("petrified"), ...remind("Clear when restored.") } },
      { name: "Violet", rules: { duration: next("source", "start"), ...impose("blinded"), ...remind("At expiry make a Wisdom save. Blindness ends either way; a failure sends it to another plane.") } },
    ],
  },
  {
    name: "Produce Flame",
    scaling: "cantrip",
    rules: { duration: minutes(10), ...remind("Bright Light 20 feet, Dim 20 more. A Magic action hurls it up to 60 feet: ranged spell attack, 1d8 Fire (2d8 at level 5, 3d8 at 11, 4d8 at 17). Ends if recast.") },
  },
  {
    name: "Programmed Illusion",
    rules: { duration: manual, ...remind("Performs up to 5 minutes when triggered, then lies dormant 10 minutes and can rearm until dispelled. Touch or a Study action with Investigation against the spell DC reveals it.") },
  },
  {
    name: "Project Image",
    rules: { duration: minutes(1440), concentration: true, ...remind("Ends if the duplicate takes any damage. See and hear through it. A Magic action moves it 60 feet. Touch or a Study action with Investigation against the spell DC reveals it.") },
  },
  {
    name: "Protection from Energy",
    rules: { duration: minutes(60), concentration: true },
    modes: [
      { name: "Acid", rules: { ...remind("Resist damage of type acid.") } },
      { name: "Cold", rules: { ...remind("Resist damage of type cold.") } },
      { name: "Fire", rules: { ...remind("Resist damage of type fire.") } },
      { name: "Lightning", rules: { ...remind("Resist damage of type lightning.") } },
      { name: "Thunder", rules: { ...remind("Resist damage of type thunder.") } },
    ],
  },
  {
    name: "Protection from Evil and Good",
    rules: { duration: minutes(10), concentration: true, ...remind("Aberrations, Celestials, Elementals, Fey, Fiends and Undead have Disadvantage attacking it and can't possess, Charm or Frighten it. It has Advantage on new saves against such effects already on it.") },
  },
  {
    name: "Protection from Poison",
    rules: { duration: minutes(60), ...remind("Clear existing poison. Grant poison damage resistance and advantage against poisoning.") },
    instant: ["Cure poison"],
  },
  { name: "Purify Food and Drink", excluded: "Immediate change to objects or materials." },
  {
    name: "Raise Dead",
    rules: { duration: manual, ...remind("-4 to D20 Tests, easing by 1 after each Long Rest until gone.") },
  },
  {
    name: "Rary's Telepathic Bond",
    rules: { duration: minutes(60), ...remind("Up to eight willing creatures that know a language. Telepathy at any distance on the same plane.") },
  },
  {
    name: "Ray of Enfeeblement",
    rules: { duration: minutes(1), concentration: true, ...repeat("con"), ...remind("Disadvantage on Strength D20 Tests and subtract 1d8 from damage rolls.") },
    modes: [
      { name: "Initial success", rules: { duration: next("source", "start"), saves: [], ...remind("Disadvantage on its next attack roll.") } },
    ],
  },
  {
    name: "Ray of Frost",
    scaling: "cantrip",
    rules: { duration: next("source", "start"), ...remind("Reduce speed by ten.") },
  },
  {
    name: "Ray of Sickness",
    scaling: "slot",
    rules: { duration: next("source", "end"), ...impose("poisoned") },
    instant: ["Initial damage"],
  },
  {
    name: "Regenerate",
    rules: { duration: minutes(60), ...remind("Regains 1 HP. Severed parts regrow after 2 minutes.", "start") },
  },
  { name: "Reincarnate", excluded: "Restore the creature and update its sheet." },
  { name: "Remove Curse", excluded: "Interrupt or remove an existing effect directly." },
  {
    name: "Resistance",
    rules: { duration: minutes(1), concentration: true, ...remind("Record the damage type. Reduce damage of that type by 1d4, once per turn.") },
  },
  {
    name: "Resurrection",
    rules: { duration: manual, ...remind("-4 to D20 Tests, easing by 1 after each Long Rest until gone.") },
    modes: [
      { name: "Caster fatigue", rules: { ...remind("Only if the dead creature had been dead 365 days or more: no spellcasting and Disadvantage on D20 Tests until a Long Rest.") } },
    ],
  },
  {
    name: "Reverse Gravity",
    rules: { duration: minutes(1), concentration: true, ...remind("Creatures fall up unless anchored; a Dexterity save grabs a fixed object. At the top they hover until the spell ends, then fall.") },
  },
  { name: "Revivify", excluded: "Restore the creature and update its sheet." },
  {
    name: "Rope Trick",
    rules: { duration: minutes(60), ...remind("Up to eight Medium or smaller creatures. No attacks or effects cross the portal; occupants see out. Contents drop out when it ends.") },
  },
  { name: "Sacred Flame", scaling: "cantrip", excluded: "Resolve the hit, damage or destruction immediately." },
  {
    name: "Sanctuary",
    rules: { duration: minutes(1), ...remind("A creature targeting it with an attack roll or damaging spell makes a Wisdom save or picks a new target or loses it. Areas still affect it. Ends if the warded creature makes an attack roll, casts a spell or deals damage.") },
  },
  { name: "Scorching Ray", scaling: "slot", excluded: "Resolve the hit, damage or destruction immediately." },
  {
    name: "Scrying",
    rules: { duration: minutes(10), concentration: true, ...remind("See and hear through an invisible sensor that stays within 10 feet of the target, or stays put at a location.") },
    modes: [
      { name: "Successful save", rules: { duration: minutes(1440), concentration: false, ...remind("Only this caster is barred from scrying on this target.") } },
    ],
  },
  {
    name: "Searing Smite",
    scaling: "slot",
    rules: { duration: minutes(1), ...repeat("con", "start"), ...remind("Take 1d6 Fire per slot level, then make the save.", "start") },
  },
  {
    name: "See Invisibility",
    rules: { duration: minutes(60), ...remind("Sees Invisible creatures and objects, and into the Ethereal Plane.") },
  },
  { name: "Seeming", rules: { duration: minutes(480) } },
  {
    name: "Sending",
    rules: { duration: minutes(480), ...remind("Apply only if the recipient blocks this sender. Further attempts by that sender fail.") },
    instant: ["Message"],
  },
  {
    name: "Sequester",
    rules: { duration: manual, ...impose("invisible"), ...remind("Can't be targeted by Divination, detected by magic or viewed remotely. Ends on damage or the recorded trigger. Select Creature for suspended animation.") },
    modes: [
      { name: "Creature", rules: { ...impose("invisible", "unconscious") } },
    ],
  },
  {
    name: "Shapechange",
    rules: { duration: minutes(60), concentration: true, ...remind("Temporary HP equal to the first form's HP, granted once; remove what is left when the spell ends. A Magic action changes form without a new grant. Keep HP and your Intelligence, Wisdom and Charisma.") },
  },
  { name: "Shatter", scaling: "slot", excluded: "Resolve the hit, damage or destruction immediately." },
  {
    name: "Shield",
    rules: { duration: next("source", "start"), ...remind("Raise AC by five including the triggering attack. Block Magic Missile.") },
  },
  {
    name: "Shield of Faith",
    rules: { duration: minutes(10), concentration: true, ...remind("+2 AC.") },
  },
  {
    name: "Shillelagh",
    scaling: "cantrip",
    rules: { duration: minutes(1), ...remind("The held club or quarterstaff may use the spellcasting ability for attack and damage, with a d8 die (d10 at level 5, d12 at 11, 2d6 at 17), dealing Force or its normal type. Ends if recast or released.") },
  },
  {
    name: "Shining Smite",
    scaling: "slot",
    rules: { duration: minutes(1), concentration: true, ...remind("Attack rolls against it have Advantage. It sheds Bright Light 5 feet and gains nothing from being Invisible.") },
  },
  {
    name: "Shocking Grasp",
    scaling: "cantrip",
    rules: { duration: next("target", "start"), ...remind("Block opportunity attacks only.") },
  },
  {
    name: "Silence",
    rules: { duration: minutes(10), concentration: true, ...remind("No sound in or through the sphere. Wholly inside: Deafened, immune to Thunder damage and unable to cast with a Verbal component.") },
    modes: [
      { name: "Inside", rules: { duration: manual, concentration: false, ...whileConcentrating(), ...impose("deafened"), ...remind("Immune to Thunder damage and can't cast with a Verbal component while wholly inside.") } },
    ],
  },
  {
    name: "Silent Image",
    rules: { duration: minutes(10), concentration: true, ...remind("Visual only. A Magic action moves it. Touch, or a Study action with Investigation against the spell DC, reveals it and lets the viewer see through it.") },
  },
  {
    name: "Simulacrum",
    rules: { duration: manual, ...remind("A Construct with half HP maximum that obeys and acts on your turn. No rests or levels; repaired only during your Long Rest within 5 feet, 100 GP per HP. Gone at 0 HP or on recast.") },
  },
  {
    name: "Sleep",
    rules: { duration: minutes(1), concentration: true, ...impose("incapacitated"), ...repeat("wis", "end", "endRecipient", "manual"), ...remind("After one repeat save switch failures to unconscious for remaining time. Ends on damage or an action to shake within 5 feet. Creatures that don't sleep or are immune to Exhaustion succeed.") },
    modes: [
      { name: "Second failure", rules: { saves: [], ...impose("unconscious"), ...remind("Keep remaining time. Ends on damage or an action to shake within 5 feet.") } },
    ],
  },
  {
    name: "Sleet Storm",
    rules: { duration: minutes(1), concentration: true, ...remind("40-foot-tall, 20-foot-radius area: Heavily Obscured, Difficult Terrain, flames doused. On first entering on a turn or starting one there: Dexterity save or Prone and lose Concentration.") },
    modes: [
      { name: "Knocked prone", rules: { duration: manual, concentration: false, ...impose("prone"), ...remind("Clear when standing.") } },
    ],
  },
  {
    name: "Slow",
    rules: { duration: minutes(1), concentration: true, ...repeat("wis"), ...remind("Speed halved, -2 AC and Dexterity saves, no Reactions, an action or a Bonus Action but not both, only one attack when taking the Attack action, 25% chance a Somatic spell fails.") },
  },
  { name: "Sorcerous Burst", scaling: "cantrip", excluded: "Resolve the hit, damage or destruction immediately." },
  { name: "Spare the Dying", scaling: "cantrip", excluded: "Resolve immediately: a creature at 0 HP becomes Stable." },
  {
    name: "Speak with Animals",
    rules: { duration: minutes(10), ...remind("Understand and speak with Beasts, and use any Influence skill option on them.") },
  },
  {
    name: "Speak with Dead",
    rules: { duration: minutes(10), ...remind("Ask up to five questions. The same corpse can't be targeted again for 10 days.") },
  },
  {
    name: "Speak with Plants",
    rules: { duration: minutes(10), ...remind("Choose terrain change and track plant assistance.") },
  },
  {
    name: "Spider Climb",
    scaling: "slot",
    rules: { duration: minutes(60), concentration: true, ...remind("Climb Speed equal to Speed, on walls and ceilings with hands free. Add one recipient per extra slot level.") },
  },
  {
    name: "Spike Growth",
    rules: { duration: minutes(10), concentration: true, ...remind("20-foot radius, Difficult Terrain: 2d4 Piercing per 5 feet moved into or within it. Unseen casting: Search with Perception or Survival against the spell DC to spot it.") },
  },
  {
    name: "Spirit Guardians",
    scaling: "slot",
    rules: { duration: minutes(10), concentration: true, ...remind("Designated creatures are unaffected. Others within 15 feet have halved Speed and, once per turn on contact, entry or ending a turn there, make a Wisdom save: 3d8 Radiant (Necrotic if you are evil), +1d8 per slot level above 3, half on success.") },
  },
  {
    name: "Spiritual Weapon",
    scaling: "slot",
    rules: { duration: minutes(1), concentration: true, ...remind("On casting and by a Bonus Action after moving it 20 feet: melee spell attack within 5 feet, 1d8 plus spellcasting modifier Force, +1d8 per slot level above 2.") },
  },
  {
    name: "Staggering Smite",
    scaling: "slot",
    rules: { duration: next("source", "end"), ...impose("stunned"), ...remind("Apply only after a failed Wisdom save.") },
    instant: ["Initial damage"],
  },
  {
    name: "Starry Wisp",
    scaling: "cantrip",
    rules: { duration: next("source", "end"), ...remind("Sheds Dim Light 10 feet and gains nothing from being Invisible.") },
  },
  { name: "Steel Wind Strike", excluded: "Resolve travel and arrival immediately." },
  {
    name: "Stinking Cloud",
    rules: { duration: minutes(1), concentration: true, ...remind("Heavily Obscured, 20-foot radius; strong wind disperses it. Constitution save on starting a turn inside, or Poisoned until that turn ends with no action or Bonus Action.") },
    modes: [
      { name: "Poison", rules: { duration: manual, concentration: false, ...impose("poisoned"), ...remind("No action or Bonus Action. Clear at this turn’s end.") } },
    ],
  },
  { name: "Stone Shape", excluded: "Immediate change to objects or materials." },
  {
    name: "Stoneskin",
    rules: { duration: minutes(60), concentration: true, ...remind("Resistance to Bludgeoning, Piercing and Slashing damage.") },
  },
  {
    name: "Storm of Vengeance",
    rules: { duration: minutes(1), concentration: true, ...remind("On casting, creatures under it make a Constitution save or take 2d6 Thunder and are Deafened. Change stage at your turn start.") },
    modes: [
      { section: "entries", name: "Turn 2", rules: { ...remind("Keep the storm's original expiry. 4d6 Acid to every creature and object under the cloud.") } },
      { section: "entries", name: "Turn 3", rules: { ...remind("Keep the storm's original expiry. Six different targets: Dexterity save, 10d6 Lightning, half on success.") } },
      { section: "entries", name: "Turn 4", rules: { ...remind("Keep the storm's original expiry. 2d6 Bludgeoning to every creature under the cloud.") } },
      { section: "entries", name: "Turns 5-10", rules: { ...remind("Keep the storm's original expiry. 1d6 Cold each turn. Difficult Terrain, Heavily Obscured, strong wind, no ranged weapon attacks.") } },
      { name: "Initial failure", rules: { ...impose("deafened"), ...remind("Deafened for as long as the storm lasts. Change the storm's stage at your turn start.") } },
    ],
  },
  {
    name: "Suggestion",
    rules: { duration: minutes(480), concentration: true, ...impose("charmed"), ...remind("Record the suggestion. Ends when the task is completed or the caster or the caster's allies damage the target.") },
  },
  {
    name: "Summon Aberration",
    scaling: "slot",
    rules: { duration: minutes(60), concentration: true, ...remind("Select form and slot statistics. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") },
    modes: [
      { name: "Beholderkin", rules: { ...remind("Use Beholderkin statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Mind Flayer", rules: { ...remind("Use Mind Flayer statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Slaad", rules: { ...remind("Use Slaad statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
    ],
  },
  {
    name: "Summon Beast",
    scaling: "slot",
    rules: { duration: minutes(60), concentration: true, ...remind("Select form and slot statistics. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") },
    modes: [
      { name: "Air", rules: { ...remind("Use Air statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Land", rules: { ...remind("Use Land statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Water", rules: { ...remind("Use Water statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
    ],
  },
  {
    name: "Summon Celestial",
    scaling: "slot",
    rules: { duration: minutes(60), concentration: true, ...remind("Select form and slot statistics. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") },
    modes: [
      { name: "Avenger", rules: { ...remind("Use Avenger statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Defender", rules: { ...remind("Use Defender statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
    ],
  },
  {
    name: "Summon Construct",
    scaling: "slot",
    rules: { duration: minutes(60), concentration: true, ...remind("Select form and slot statistics. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") },
    modes: [
      { name: "Clay", rules: { ...remind("Use Clay statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Metal", rules: { ...remind("Use Metal statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Stone", rules: { ...remind("Use Stone statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
    ],
  },
  {
    name: "Summon Dragon",
    scaling: "slot",
    rules: { duration: minutes(60), concentration: true, ...remind("Select form and slot statistics. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") },
  },
  {
    name: "Summon Elemental",
    scaling: "slot",
    rules: { duration: minutes(60), concentration: true, ...remind("Select form and slot statistics. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") },
    modes: [
      { name: "Air", rules: { ...remind("Use Air statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Earth", rules: { ...remind("Use Earth statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Fire", rules: { ...remind("Use Fire statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Water", rules: { ...remind("Use Water statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
    ],
  },
  {
    name: "Summon Fey",
    scaling: "slot",
    rules: { duration: minutes(60), concentration: true, ...remind("Select form and slot statistics. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") },
    modes: [
      { name: "Fuming", rules: { ...remind("Use Fuming statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Mirthful", rules: { ...remind("Use Mirthful statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Tricksy", rules: { ...remind("Use Tricksy statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
    ],
  },
  {
    name: "Summon Fiend",
    scaling: "slot",
    rules: { duration: minutes(60), concentration: true, ...remind("Select form and slot statistics. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") },
    modes: [
      { name: "Demon", rules: { ...remind("Use Demon statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Devil", rules: { ...remind("Use Devil statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Yugoloth", rules: { ...remind("Use Yugoloth statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
    ],
  },
  {
    name: "Summon Undead",
    scaling: "slot",
    rules: { duration: minutes(60), concentration: true, ...remind("Select form and slot statistics. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") },
    modes: [
      { name: "Ghostly", rules: { ...remind("Use Ghostly statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Putrid", rules: { ...remind("Use Putrid statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Skeletal", rules: { ...remind("Use Skeletal statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
    ],
  },
  {
    name: "Sunbeam",
    rules: { duration: minutes(1), concentration: true, ...remind("A Magic action fires another 60-by-5-foot Line: Constitution save, 6d8 Radiant and Blinded on failure, half on success. Sunlight: Bright 30 feet, Dim 30 more.") },
    modes: [
      { name: "Beam", rules: { duration: next("source", "start"), concentration: false, ...impose("blinded"), ...remind("Blinded until the start of the caster's next turn.") } },
    ],
  },
  {
    name: "Sunburst",
    rules: { duration: minutes(1), ...impose("blinded"), ...repeat("con"), ...remind("Repeat Constitution save at turn end on blinded recipients.") },
  },
  {
    name: "Swift Quiver",
    rules: { duration: minutes(1), concentration: true, ...remind("On casting and by a Bonus Action, make two attacks with an Arrow or Bolt weapon. The spell supplies nonmagical ammunition that vanishes after use.") },
  },
  {
    name: "Symbol",
    rules: { duration: manual, ...remind("Mark the trigger. Moving an inscribed object over 10 feet or dispelling ends a dormant glyph.") },
    skipped: {"Death": "Damage per exposure, reminded on the activated glyph."},
    modes: [
      { section: "entries", name: "Discord", rules: { duration: minutes(1), ...remind("Argues, can't communicate meaningfully and has Disadvantage on attacks and ability checks.") } },
      { section: "entries", name: "Fear", rules: { duration: minutes(1), ...impose("frightened"), ...remind("Moves at least 30 feet away from the glyph each turn if able.") } },
      { section: "entries", name: "Pain", rules: { duration: minutes(1), ...impose("incapacitated"), ...remind("Incapacitated for 1 minute.") } },
      { section: "entries", name: "Set the Trigger", rules: { ...remind("Record trigger and exceptions. Moving an inscribed object over 10 feet or dispelling ends the glyph.") } },
      { section: "entries", name: "Sleep", rules: { duration: minutes(10), ...impose("unconscious"), ...remind("Wakes on damage or an action to shake it awake.") } },
      { section: "entries", name: "Stunning", rules: { duration: minutes(1), ...impose("stunned"), ...remind("Stunned for 1 minute.") } },
      { name: "Activated", rules: { duration: minutes(10), ...remind("Creatures in the 60-foot glow at activation, or first entering or ending a turn there, are targeted once per turn. Death: Constitution save, 10d10 Necrotic, half on success. Con save for Pain; Wisdom for the others.") } },
    ],
  },
  {
    name: "Synaptic Static",
    rules: { duration: minutes(1), ...repeat("int"), ...remind("Apply d6 penalty on attacks, ability checks and concentration saves.") },
  },
  {
    name: "Tasha's Bubbling Cauldron",
    rules: { duration: minutes(10), ...remind("Immobile. A Bonus Action by you or an ally withdraws one potion; spellcasting modifier potions (minimum 1), the last ends the spell. Unused potions vanish if recast.") },
  },
  {
    name: "Tasha's Hideous Laughter",
    scaling: "slot",
    rules: { duration: minutes(1), concentration: true, ...impose("prone", "incapacitated"), ...repeat("wis"), ...remind("Repeat Wisdom save with advantage on damage. Prevent standing until released. Add one recipient per extra slot level.", "damage") },
  },
  {
    name: "Telekinesis",
    rules: { duration: minutes(10), concentration: true, ...remind("A Magic action acts on one creature or object; switching releases the last.") },
    modes: [
      { section: "entries", name: "Creature", rules: { duration: next("source", "end"), concentration: false, ...whileConcentrating(), ...impose("restrained"), ...remind("Strength save or moved up to 30 feet; Restrained, and suspended if lifted, until the end of your next turn. Huge or smaller only. Falls unless renewed by another failed save. Switching targets releases the previous one at once, even one suspended.") } },
      { section: "entries", name: "Object", rules: { ...remind("Huge or smaller only: an unattended object moves 30 feet; a worn or carried one needs the bearer to fail a Strength save. Switching targets releases the previous one at once, even a suspended creature.") } },
    ],
  },
  {
    name: "Telepathy",
    rules: { duration: minutes(1440), ...remind("Words and senses pass between you. Ends at once if you are no longer on the same plane.") },
  },
  {
    name: "Teleport",
    excluded: "Resolve travel and arrival immediately.",
    skipped: {"Familiarity": "Resolve travel and arrival immediately.", "Mishap": "Resolve travel and arrival immediately.", "Off Target": "Resolve travel and arrival immediately.", "On Target": "Resolve travel and arrival immediately.", "Similar Area": "Resolve travel and arrival immediately."},
  },
  {
    name: "Teleportation Circle",
    rules: { duration: next("source", "end"), ...remind("Close the portal after the caster's next turn.") },
  },
  {
    name: "Tenser's Floating Disk",
    rules: { duration: minutes(60), ...remind("Follows beyond 20 feet. Can't cross elevation changes of 10 feet or more. Ends over 500 pounds or if you are over 100 feet away.") },
  },
  {
    name: "Thaumaturgy",
    rules: { duration: minutes(1) },
    skipped: {"Invisible Hand": "Immediate sensory or physical change.", "Phantom Sound": "Immediate sensory or physical change."},
    modes: [
      { section: "entries", name: "Altered Eyes", rules: { ...remind("Record eye appearance. At most three one-minute effects at once.") } },
      { section: "entries", name: "Booming Voice", rules: { ...remind("Advantage on Intimidation checks. At most three one-minute effects at once.") } },
      { section: "entries", name: "Fire Play", rules: { ...remind("Track changes to flames. At most three one-minute effects at once.") } },
      { section: "entries", name: "Tremors", rules: { ...remind("Mark area of harmless shaking. At most three one-minute effects at once.") } },
    ],
  },
  { name: "Thorn Whip", scaling: "cantrip", excluded: "Resolve damage, healing, movement or vitals immediately." },
  { name: "Thunderclap", scaling: "cantrip", excluded: "Resolve the hit, damage or destruction immediately." },
  {
    name: "Thunderous Smite",
    scaling: "slot",
    rules: { duration: manual, ...impose("prone"), ...remind("Apply after failed save. Clear when the recipient stands.") },
    instant: ["Initial damage"],
  },
  { name: "Thunderwave", scaling: "slot", excluded: "Resolve damage, healing, movement or vitals immediately." },
  {
    name: "Time Stop",
    rules: { duration: manual, ...remind("Take 1d4 + 1 turns in a row. Ends if an action or effect affects another creature or what it wears or carries, or if you move over 1,000 feet from where you cast it.") },
  },
  { name: "Toll the Dead", scaling: "cantrip", excluded: "Resolve the hit, damage or destruction immediately." },
  {
    name: "Tongues",
    rules: { duration: minutes(60), ...remind("Understands any spoken or signed language. Anyone who knows a language understands its speech or signs.") },
  },
  {
    name: "Transport via Plants",
    rules: { duration: minutes(1), ...remind("Any creature can spend 5 feet of movement to step into the plant and out of the destination plant.") },
  },
  {
    name: "Tree Stride",
    rules: { duration: minutes(1), concentration: true, ...remind("Once on each of your turns, 5 feet of movement to enter a same-kind tree and 5 to leave one within 500 feet. Must end each turn outside.") },
  },
  {
    name: "True Polymorph",
    rules: { duration: minutes(60), concentration: true, ...remind("Ends if the target dies or is destroyed. Held the full hour, switch to Sustained.") },
    modes: [
      { section: "entries", name: "Creature into Creature", rules: { ...remind("Temporary HP equal to the new form's HP, removed at the end. Keeps HP, Hit Dice, alignment and personality; no speech, spells or gear. In the first hour it also ends if the target dies or is destroyed. Held the full hour, switch to Sustained.") } },
      { section: "entries", name: "Creature into Object", rules: { ...remind("Uses the object's statistics; gear transforms too and no memory of the time remains. In the first hour it also ends if the target dies or is destroyed. Held the full hour, switch to Sustained.") } },
      { section: "entries", name: "Object into Creature", rules: { ...remind("Friendly, CR 9 or lower, obeys and acts after you. In the first hour it also ends if the target dies or is destroyed. Held the full hour, switch to Sustained and control ends.") } },
      { name: "Sustained", rules: { duration: manual, concentration: false, ...remind("Until dispelled. A creature made from an object is no longer controlled. Temporary HP from a new form vanishes when the spell ends.") } },
    ],
  },
  { name: "True Resurrection", excluded: "Restore the creature and update its sheet." },
  {
    name: "True Seeing",
    rules: { duration: minutes(60), ...remind("Truesight out to 120 feet.") },
  },
  { name: "True Strike", scaling: "cantrip", excluded: "Resolve the hit, damage or destruction immediately." },
  {
    name: "Tsunami",
    rules: { duration: { kind: "rounds", count: 6, anchor: "source", boundary: "start" }, concentration: true, ...remind("On appearing, creatures in it make a Strength save for 6d10 Bludgeoning, half on success. At your turn start the wall and those in it move 50 feet away; Huge or smaller creatures inside or swept into make a Strength save or take 5d10 Bludgeoning once per round. At the end of that turn of yours it loses 50 feet of height and later rounds lose 1d10 damage, ending at 0 height. Caught creatures need Athletics against the spell DC to move; leaving the wall they fall.") },
  },
  {
    name: "Unseen Servant",
    rules: { duration: minutes(60), ...remind("AC 10, 1 HP. A Bonus Action moves it 15 feet to interact; it can't attack. Ends at 0 HP or if a task takes it over 60 feet from you.") },
  },
  {
    name: "Vampiric Touch",
    scaling: "slot",
    rules: { duration: minutes(1), concentration: true, ...remind("A Magic action each turn repeats the melee spell attack: 3d6 Necrotic (+1d6 per slot level above 3), healing you half.") },
  },
  {
    name: "Vicious Mockery",
    scaling: "cantrip",
    rules: { duration: next("target", "end"), ...remind("Spend disadvantage on the next attack.") },
  },
  {
    name: "Vitriolic Sphere",
    scaling: "slot",
    rules: { duration: next("target", "end"), ...remind("Only after a failed save: 5d4 Acid at the end of this turn, whatever the slot.", "end") },
    instant: ["Successful save"],
  },
  {
    name: "Wall of Fire",
    scaling: "slot",
    rules: { duration: minutes(1), concentration: true, ...remind("Opaque. A creature entering the wall first time on a turn or ending a turn inside or within 10 feet of the hot side takes 5d8 Fire (+1d8 per slot level above 4).") },
  },
  {
    name: "Wall of Force",
    rules: { duration: minutes(10), concentration: true, ...remind("Invisible. Nothing passes physically or ethereally. Immune to damage and Dispel Magic; Disintegrate destroys it.") },
  },
  {
    name: "Wall of Ice",
    scaling: "slot",
    rules: { duration: minutes(10), concentration: true, ...remind("AC 12, 30 HP per 10-foot section; immune Cold, Poison and Psychic, vulnerable to Fire. A destroyed section leaves frigid air: first crossing each turn, Constitution save, 5d6 Cold (+1d6 per slot level above 6), half on success.") },
  },
  {
    name: "Wall of Stone",
    rules: { duration: minutes(10), concentration: true, ...remind("Each panel: AC 15, 30 HP per inch, immune Poison and Psychic. Held the full duration it becomes permanent.") },
    modes: [
      { name: "Permanent", rules: { duration: manual, concentration: false, ...remind("Wall persists until destroyed. It can't be dispelled.") } },
    ],
  },
  {
    name: "Wall of Thorns",
    scaling: "slot",
    rules: { duration: minutes(10), concentration: true, ...remind("Blocks sight; each foot through it costs 4. Once per turn, on first entering a space in it on a turn or ending a turn there: Dexterity save, 7d8 Slashing (+1d8 per slot level above 6), half on success.") },
  },
  {
    name: "Warding Bond",
    rules: { duration: minutes(60), ...remind("Within 60 feet the target has +1 AC and saves and Resistance to all damage, and you take the same damage it takes. Ends if you drop to 0 HP, you separate over 60 feet or it is recast on either of you.") },
  },
  {
    name: "Water Breathing",
    rules: { duration: minutes(1440), ...remind("Up to ten creatures breathe underwater and keep normal breathing.") },
  },
  {
    name: "Water Walk",
    rules: { duration: minutes(60), ...remind("Up to ten creatures walk on liquids; a Bonus Action passes into or out of them. A fall goes through the surface. Lava still burns.") },
  },
  {
    name: "Web",
    rules: { duration: minutes(60), concentration: true, ...remind("Difficult Terrain, Lightly Obscured. First entry on a turn or starting one in the webs: Dexterity save or Restrained. Unless anchored between two solid masses or layered across a floor, wall or ceiling, the webs collapse and the spell ends at your next turn start.") },
    modes: [
      { name: "Trapped", rules: { duration: manual, concentration: false, ...whileConcentrating(), ...impose("restrained"), ...remind("Ends on leaving or losing the webs, or an action with Athletics against the spell save DC.") } },
      { name: "Burning", rules: { duration: manual, concentration: false, ...whileConcentrating(), ...remind("Note when the 5-foot cube caught fire; it burns away 1 round later, so clear it then. A creature starting its turn in the fire takes 2d4 Fire.") } },
    ],
  },
  {
    name: "Weird",
    rules: { duration: minutes(1), concentration: true, ...impose("frightened"), ...repeat("wis"), ...remind("A failed repeat save deals 5d10 Psychic damage.") },
  },
  {
    name: "Wind Walk",
    rules: { duration: minutes(480), ...remind("You and up to ten: Fly Speed 300 feet, hover, immune to Prone, Resistance to Bludgeoning, Piercing and Slashing; only Dash or a Magic action to revert. Track transformations per traveler.") },
    modes: [
      { name: "Transformation", rules: { duration: minutes(1), ...impose("stunned"), ...remind("Reverting from cloud takes this minute Stunned. Returning to cloud also takes a Magic action and a minute, with no stun. The spell's own expiry is unchanged.") } },
      { name: "Descent", rules: { duration: minutes(1), ...remind("Flying as the spell ends, it descends 60 feet a round and lands safely; still aloft after 1 minute, it falls.") } },
    ],
  },
  {
    name: "Wind Wall",
    rules: { duration: minutes(1), concentration: true, ...remind("Keeps out gases and gaseous creatures; Small or smaller flyers can't pass. Arrows and similar miss targets behind it; boulders and siege shot pass.") },
  },
  {
    name: "Wish",
    rules: { duration: manual, ...remind("Stress only from a use other than duplicating a spell: until a Long Rest each spell you cast deals you 1d10 Necrotic per spell level, which nothing can reduce or prevent. Separately, Strength is 3 for 2d4 days (each day of light rest counts as two). Also roll the 33% chance that you can never cast Wish again.") },
    skipped: {"Instant Health": "Resolve the change on the sheet or in the scene.", "Object Creation": "Resolve the change on the sheet or in the scene.", "Roll Redo": "Resolve the change on the sheet or in the scene.", "Sudden Learning": "Resolve the change on the sheet or in the scene."},
    modes: [
      { section: "entries", name: "Reshape Reality", rules: { ...remind("Record the agreed change and ending criteria.") } },
      { section: "entries", name: "Resistance", rules: { ...remind("Up to ten creatures, permanent Resistance to one damage type.") } },
      { section: "entries", name: "Spell Immunity", rules: { duration: minutes(480), ...remind("Up to ten creatures, all immune to the same spell or magical effect.") } },
    ],
  },
  {
    name: "Witch Bolt",
    scaling: "slot",
    rules: { duration: minutes(1), concentration: true, ...remind("A Bonus Action on later turns deals 1d12 Lightning automatically, even after a miss. Ends if the target leaves range or has Total Cover. Only the first hit scales with the slot.") },
  },
  { name: "Word of Radiance", scaling: "cantrip", excluded: "Resolve the hit, damage or destruction immediately." },
  { name: "Word of Recall", excluded: "Resolve travel immediately; it fails unless an earlier casting designated the sanctuary." },
  { name: "Wrathful Smite", scaling: "slot", rules: { duration: minutes(1), ...impose("frightened"), ...repeat("wis") } },
  {
    name: "Yolande's Regal Presence",
    rules: { duration: minutes(1), concentration: true, ...remind("Once per turn, when the 10-foot Emanation moves onto a creature you see, or one enters or ends a turn there, you can force a Wisdom save: 4d6 Psychic, Prone and an optional 10-foot push; half damage only on success.") },
    modes: [
      { name: "Knocked prone", rules: { duration: manual, concentration: false, ...impose("prone"), ...remind("Clear when standing.") } },
    ],
  },
  {
    name: "Zone of Truth",
    rules: { duration: minutes(10), ...remind("Charisma save on first entering on a turn or starting one inside, even after an earlier failure. You know the result. A creature that failed can't deliberately lie inside.") },
  },
];

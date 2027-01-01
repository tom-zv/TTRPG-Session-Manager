import { changeEffects } from './combat/applications.js';
import type { ActiveUse, EffectsState } from './combat/effectsState.js';
import { withFollowUps } from './combat/followUps.js';
import { expect, test } from 'vitest';
import { normalizeDnD5eEncounterState } from './normalizeEncounterState.js';
import { applyRosterChange } from './combat/roster.js';
import { state } from './testSupport.js';
import { type NamedCombatant, effectNameFor, effectsForPlayer, withoutCreature, turnAccess, controlsEntity, isVisibleTo, hpDisplayFor, getHpStatus, hasControlledCombatant, mayAdjustHp, mayRunEntity, maySetHpValues } from './view.js';
import { resolveEncounterSettings } from './settings.js';

test("A GM controls every entity and a player controls only entities explicitly assigned to their user ID.", () => {
  for (const userId of [undefined, 0, 2, 3]) {
    for (const controllerUserIds of [undefined, [], [2], [0]]) {
      expect(controlsEntity({ userId, isGm: true }, { controllerUserIds })).toBe(true);
      expect(controlsEntity({ userId, isGm: false }, { controllerUserIds })).toBe(userId !== undefined && (controllerUserIds ?? []).includes(userId));
    }
  }
});

test("Hidden entities are visible only to the GM, even when a player controls them.", () => {
  for (const isGm of [false, true]) {
    for (const hidden of [false, true]) {
      const entity = { hidden, controllerUserIds: [2] };
      expect(isVisibleTo({ userId: 2, isGm }, entity)).toBe(isGm || !hidden);
      expect(isVisibleTo({ userId: undefined, isGm }, entity)).toBe(isGm || !hidden);
    }
  }
});

test("GMs and every player viewing a PC see exact HP, while NPCs and creatures follow every monster HP visibility mode, also for the player controlling them.", () => {
  for (const mode of ['exact', 'status', 'hidden'] as const) {
    const settings = resolveEncounterSettings({ visibility: { monsterHp: mode } });
    for (const role of ['pc', 'npc', 'creature']) {
      const entity = { role, controllerUserIds: [2] };
      expect(hpDisplayFor({ userId: 1, isGm: true }, entity, settings)).toBe('exact');
      for (const userId of [2, 3, undefined]) expect(hpDisplayFor({ userId, isGm: false }, entity, settings)).toBe(role === 'pc' ? 'exact' : mode);
    }
  }
});

test("HP status is down at zero, bloodied at or below half, and healthy above half.", () => {
  for (const [currentHp, maxHp, expected] of [[0, 10, 'down'], [1, 10, 'bloodied'], [5, 10, 'bloodied'],
    [6, 10, 'healthy'], [10, 10, 'healthy'], [4, 9, 'bloodied'], [5, 9, 'healthy'], [0, 0, 'down'], [1, 0, 'healthy']] as const) {
    expect(getHpStatus({ currentHp, maxHp })).toBe(expected);
  }
});


test("A player acts only during a running fight on entities in play (not hidden, not buried): damage and healing with a combatant of their own in play, initiative on their own, and HP values on their own with exact HP; the GM always may.", () => {
  type E = { id: number; hidden: boolean; inGrave: boolean; mine: boolean; exact: boolean };
  const entity = (id: number, overrides: Partial<E>): E => ({ id, hidden: false, inGrave: false, mine: false, exact: true, ...overrides });
  const mine = entity(0, { mine: true });
  const hiddenMine = entity(1, { hidden: true, mine: true });
  const buriedMine = entity(2, { inGrave: true, mine: true });
  const concealedMine = entity(3, { mine: true, exact: false });
  const theirs = entity(4, {});
  const lurker = entity(5, { hidden: true });
  const buried = entity(6, { inGrave: true });
  const inPlay = (e: E) => !e.hidden && !e.inGrave;
  for (const running of [false, true]) {
    for (const isGm of [false, true]) {
      const context = {
        isGm,
        running,
        controls: (e: E) => e.mine,
        hpDisplay: (e: E) => (e.exact ? "exact" as const : "status" as const),
      };
      for (const entities of [
        [mine, theirs, lurker, buried],
        [hiddenMine, theirs],
        [buriedMine, theirs, buried],
        [concealedMine, theirs],
        [theirs, lurker],
      ]) {
        const hasOwn = entities.some((e) => e.mine && inPlay(e));
        expect(hasControlledCombatant(context, entities)).toBe(hasOwn);
        for (const target of entities) {
          const runs = isGm || (running && inPlay(target) && target.mine);
          expect(mayAdjustHp(context, entities, target)).toBe(isGm || (running && inPlay(target) && hasOwn));
          expect(mayRunEntity(context, target)).toBe(runs);
          expect(maySetHpValues(context, target)).toBe(isGm || (runs && target.exact));
        }
      }
    }
  }
});

test("Affiliation and shared initiative give an observer no actions while their only PC is in reserve", () => {
  const viewer = { userId: 2, isGm: false };
  const reserve = { inReserve: true, hidden: false, inGrave: false, controllerUserIds: [2], affiliation: "party" };
  const ally = { ...reserve, inReserve: false, controllerUserIds: [] };
  const context = {
    ...viewer, running: true, controls: (member: typeof reserve) => controlsEntity(viewer, member),
    hpDisplay: () => "exact" as const,
  };
  expect(isVisibleTo(viewer, reserve)).toBe(false);
  expect(hasControlledCombatant(context, [reserve, ally])).toBe(false);
  expect(mayRunEntity(context, ally)).toBe(false);
  expect(maySetHpValues(context, reserve)).toBe(false);
  expect(mayAdjustHp(context, [reserve, ally], ally)).toBe(false);
  const deployed = { ...reserve, inReserve: false, affiliation: "enemy" };
  expect(mayAdjustHp(context, [deployed, ally], ally)).toBe(true);
  expect(mayAdjustHp(context, [deployed, reserve], reserve)).toBe(false);
});

test("Only the sole controller of every visible active member may end a shared turn", () => {
  const grouped = applyRosterChange(normalizeDnD5eEncounterState(state()), {
    type: "group", name: "Pair", rollerId: 0, memberIds: [0, 1],
  })!;
  const viewer = { userId: 2, isGm: false };
  const mine = () => ({ controllerUserIds: [2], controllerRevision: 3 });
  expect(turnAccess(grouped, viewer, id => id === 102 ? undefined : mine())?.eligible).toBe(true);
  expect(turnAccess(grouped, viewer, () => ({ controllerUserIds: [2] }))).toBeNull();
  for (const ids of [[], [3], [2, 3]]) {
    const mixed = (id: number) => id === 101 ? { controllerUserIds: ids, controllerRevision: 4 } : mine();
    expect(turnAccess(grouped, viewer, mixed)?.eligible).toBe(false);
    expect(turnAccess(grouped, { ...viewer, isGm: true }, mixed)?.eligible).toBe(true);
  }
  const hidden = applyRosterChange(grouped, { type: "edit", instanceId: 1, hidden: true })!;
  expect(turnAccess(hidden, viewer, mine)?.eligible).toBe(false);
  expect(turnAccess({ ...grouped, phase: "ended" }, viewer, mine)).toBeNull();
});

test("A buried or parked member of a shared turn leaves it with whoever runs the rest, and a turn with nobody in play is nobody's", () => {
  const trio = normalizeDnD5eEncounterState(state());
  const last = trio.entityStates.at(-1)!;
  trio.entityStates.push({ ...structuredClone(last), instanceId: last.instanceId + 1, templateId: 109 });
  const memberIds = trio.entityStates.map(row => row.instanceId);
  const grouped = applyRosterChange(normalizeDnD5eEncounterState(trio), { type: "group", name: "Trio", rollerId: memberIds[0], memberIds })!;
  const viewer = { userId: 2, isGm: false };
  const mine = () => ({ controllerUserIds: [2], controllerRevision: 3 });
  const away = (id: number, where: "inGrave" | "inReserve" | "hidden") =>
    ({ ...grouped, entityStates: grouped.entityStates.map(row => row.instanceId === id ? { ...row, [where]: true } : row) });
  const [, , third] = memberIds;
  const others = (id: number) => id === grouped.entityStates.find(row => row.instanceId === third)!.templateId ? { controllerUserIds: [3], controllerRevision: 4 } : mine();
  expect(turnAccess(grouped, viewer, others)?.eligible).toBe(false);
  for (const where of ["inGrave", "inReserve"] as const) expect(turnAccess(away(third, where), viewer, others)?.eligible).toBe(true);
  expect(turnAccess(away(third, "hidden"), viewer, others)?.eligible).toBe(false);
  expect(turnAccess(away(third, "hidden"), viewer, mine)?.eligible).toBe(false);
  for (const where of ["inGrave", "inReserve"] as const) {
    const nobody = { ...grouped, entityStates: grouped.entityStates.map(row => ({ ...row, [where]: true })) };
    expect(turnAccess(nobody, viewer, mine)?.eligible ?? false).toBe(false);
  }
});

test("A player sees only the ability of a preset whose source creature's name is not theirs to know; the GM and other names are unchanged.", () => {
  const roster = new Map([
    [1, { hidden: false, name: "Carrion Crawler" }],
    [2, { hidden: true, name: "Carrion Crawler" }],
    [3, { hidden: false, inReserve: true, name: "Carrion Crawler" }],
    [4, { hidden: false, name: "Constrictor Snake", displayName: "Coiling Thing" }],
    [5, { hidden: false, name: "Goblin", displayName: "Goblin" }],
  ]);
  const of = (id: number) => roster.get(id);
  const app = (source: number | string, name = "Carrion Crawler \u2014 Paralyzing Tentacles") => ({ source, snapshot: { name } });
  const player = { userId: 2, isGm: false };
  const gm = { userId: 1, isGm: true };
  for (const source of [1, 2, 3, 4, 9, "manual", "environment"]) expect(effectNameFor(gm, app(source), of)).toBe("Carrion Crawler \u2014 Paralyzing Tentacles");
  expect(effectNameFor(player, app(1), of)).toBe("Carrion Crawler \u2014 Paralyzing Tentacles");
  expect(effectNameFor(player, app(5), of)).toBe("Carrion Crawler \u2014 Paralyzing Tentacles");
  for (const source of [2, 3, 4, 9]) expect(effectNameFor(player, app(source), of)).toBe("Paralyzing Tentacles");
  expect(effectNameFor(player, app("manual"), of)).toBe("Carrion Crawler \u2014 Paralyzing Tentacles");
  expect(effectNameFor(player, app("environment"), of)).toBe("Carrion Crawler \u2014 Paralyzing Tentacles");
  expect(effectNameFor(player, app(2, "Bless"), of)).toBe("Bless");
  expect(effectNameFor(player, app(2, "Beholder \u2014 Eye Rays \u2014 8: Petrification Ray"), of)).toBe("Eye Rays \u2014 8: Petrification Ray");
});

test("A disguise hides a preset's creature even when the public name repeats it, and only a reveal or the automatic name shows it", () => {
  const app = { source: 1, snapshot: { name: "Mimic \u2014 Adhesive" } };
  const shown = (source: Partial<NamedCombatant>) =>
    effectNameFor({ userId: 2, isGm: false }, app, () => ({ hidden: false, name: "Mimic", ...source }));
  expect(shown({ displayName: "Mimic", displayNameSource: "explicit" })).toBe("Adhesive");
  expect(shown({ displayName: "Mimic", identity: { disguised: true } })).toBe("Adhesive");
  expect(shown({ displayName: "Mimic 2", displayNameSource: "automatic", identity: { disguised: false } })).toBe("Mimic \u2014 Adhesive");
  expect(shown({ displayName: "Chest", displayNameSource: "explicit", identity: { disguised: false } })).toBe("Mimic \u2014 Adhesive");
  expect(shown({ hidden: true, displayName: "Chest", identity: { disguised: false } })).toBe("Adhesive");
});

test("A creature's full name, its parts and plurals become neutral while damage types and other rules stay", () => {
  const text = "Purple Worm grips. 17 acid at each worm turn start. On a Purple Worm's death, other worms flee.";
  expect(withoutCreature(text, ["Purple Worm"])).toBe("Creature grips. 17 acid at each creature turn start. On a creature's death, other creatures flee.");
  expect(withoutCreature("An Erinyes dies. An erinyes too.", ["Erinyes"])).toBe("A creature dies. A creature too.");
  expect(withoutCreature("Resistance to acid. Swallowed (whole).", ["Draconic Spirit (Acid)", "What?"])).toBe("Resistance to acid. Swallowed (whole).");
  expect(withoutCreature("Wormwood", ["Worm"])).toBe("Wormwood");
});

test("Reminders, reference and variant of an effect name its creature only while players know the source", () => {
  const snapshot = normalizeDnD5eEncounterState(state(2));
  const effects = changeEffects(snapshot.effects!, snapshot, { type: "apply", source: 1, targets: [{ instanceId: 0 }], preset: {
    name: "Kraken \u2014 Swallow", reference: "Kraken \u2014 Swallow",
    reminders: [{ context: "active", text: "At turn end the Kraken rolls CON DC 25. The leviathan sinks." }],
  } })!;
  const read = (source: Partial<NamedCombatant> | undefined) => effectsForPlayer(effects,
    () => source && { hidden: false, name: "Chest", ...source }, () => "Leviathan").applications[0].snapshot;
  const neutral = { name: "Kraken \u2014 Swallow", reference: "Swallow",
    reminders: [{ context: "active", text: "At turn end the creature rolls CON DC 25. The creature sinks." }] };
  for (const source of [{ identity: { disguised: true } }, { hidden: true, identity: { disguised: false } }, undefined]) {
    expect(read(source)).toMatchObject(neutral);
  }
  expect(read({ identity: { disguised: false } })).toEqual(effects.applications[0].snapshot);
});

test("The condition and the prompt of a change name an unknown source neither on the effect nor in the use that left it", () => {
  const board = normalizeDnD5eEncounterState(state(2));
  const changes = [{ kind: "add" as const, to: "ac" as const, amount: { ask: "the Skulk's die" }, when: "against the Skulk" }];
  const active = { owner: { kind: "feature", id: 1, revision: 1, key: "gloom", name: "Gloom" }, rules: { steps: [], effect: { duration: { kind: "manual" }, changes, variants: [{ key: "deep", name: "Deep", rules: { changes } }] } } } as unknown as ActiveUse;
  const effects = changeEffects(board.effects!, board, { type: "apply", source: 1, targets: [{ instanceId: 0 }], preset: { name: "Gloom", changes }, active })!;
  effects.applications[0].recipients[0].overrides = { changes };
  const read = (source: Partial<NamedCombatant>) => {
    const { applications: [{ snapshot, recipients, active: use }] } = effectsForPlayer(effects, () => ({ hidden: false, name: "Skulk", ...source }), () => "Skulk");
    const { effect } = use!.rules;
    return [snapshot.changes, recipients[0].overrides.changes, effect!.changes, effect!.variants![0].rules.changes];
  };
  const neutral = [{ kind: "add", to: "ac", amount: { ask: "the creature's die" }, when: "against the creature" }];
  for (const source of [{ hidden: true }, { identity: { disguised: true } }]) expect(read(source)).toEqual([neutral, neutral, neutral, neutral]);
  expect(read({ identity: { disguised: false } })).toEqual([changes, changes, changes, changes]);
});

test("What a spell says of its end is cleaned of an unknown caster while it lasts and in the notice that it ended", () => {
  const board = normalizeDnD5eEncounterState(state(2));
  const active = { owner: { kind: "spell", id: 1, name: "Fly" }, rules: { steps: [], effect: { afterwards: "Veshra returns to her tower." } }, level: 3, castLevel: 3, characterLevel: 5, modifier: 3 } as unknown as ActiveUse;
  const before = changeEffects(board.effects!, board, { type: "apply", source: 1, targets: [{ instanceId: 0 }], preset: { name: "Fly" }, active })!;
  const [{ id: applicationId, revision }] = before.applications;
  const ended = withFollowUps(before, changeEffects(before, board, { type: "remove", applicationId, revision })!, board.entityStates);
  const read = (effects: EffectsState, hidden: boolean) => {
    const { applications, followUps = [] } = effectsForPlayer(effects, () => ({ hidden, name: "Veshra", identity: { disguised: false } }), () => "Veshra");
    return [...applications, ...followUps].map(row => row.active!.rules.effect!.afterwards);
  };
  for (const effects of [before, ended]) {
    expect(read(effects, true)).toEqual(["Creature returns to her tower."]);
    expect(read(effects, false)).toEqual(["Veshra returns to her tower."]);
  }
  // A source from before a correction is as unknown as the present one.
  const former = { ...ended, followUps: ended.followUps!.map(row => ({ ...row, source: 0, formerSources: [1] })) };
  const { followUps } = effectsForPlayer(former, id => ({ hidden: id === 1, name: "Someone", identity: { disguised: false } }), id => id === 1 ? "Veshra" : "Neris");
  expect(followUps![0].active.rules.effect!.afterwards).toBe("Creature returns to her tower.");
});

test("The name of what a use left is cleaned of an unknown source in its parts, on the effect and in the notice of its end", () => {
  const board = normalizeDnD5eEncounterState(state(2));
  const left = (kind: "spell" | "feature", name: string, variant?: string) => {
    const active = { owner: { kind, id: 1, revision: 1, key: "veil", name }, rules: { steps: [] } } as unknown as ActiveUse;
    const origin = kind === "spell" ? { kind, id: 1, revision: 1 } : { kind, id: 1, revision: 1, key: "veil" };
    const { applications, ...rest } = changeEffects(board.effects!, board, { type: "apply", source: 1, targets: [{ instanceId: 0 }], active, origin,
      preset: { name: variant ? `${name}: ${variant}` : name }, ...(variant && { part: { key: "gift", name: variant } }) })!;
    return { ...rest, applications, followUps: [{ id: 9, source: 1, active, instanceIds: [0] }] };
  };
  const read = (effects: EffectsState, hidden: boolean) => {
    const combatantOf = () => ({ hidden, name: "Veshra", identity: { disguised: false } }), viewer = { userId: 2, isGm: false };
    const { applications: [app], followUps } = effectsForPlayer(effects, combatantOf, () => "Veshra");
    // A board that was not made for the player gives the same name.
    expect(effectNameFor(viewer, effects.applications[0], combatantOf, () => "Veshra")).toBe(app.snapshot.name);
    return [effectNameFor(viewer, app, combatantOf), app.active!.owner.name, followUps![0].active.owner.name];
  };
  expect(read(left("spell", "Veil", "Veshra’s Gift"), true)).toEqual(["Veil: Creature’s Gift", "Veil", "Veil"]);
  expect(read(left("feature", "Veshra’s Veil", "Veshra’s Gift"), true)).toEqual(["Creature’s Veil: Creature’s Gift", "Creature’s Veil", "Creature’s Veil"]);
  expect(read(left("feature", "Veshra’s Veil", "Veshra’s Gift"), false)).toEqual(["Veshra’s Veil: Veshra’s Gift", "Veshra’s Veil", "Veshra’s Veil"]);
  expect(effectNameFor({ userId: 1, isGm: true }, left("feature", "Veshra’s Veil").applications[0], () => undefined, () => "Veshra")).toBe("Veshra’s Veil");
});

test("Every source an effect ever had protects its text, whatever tracks it now, until each of them is known", () => {
  const board = normalizeDnD5eEncounterState(state(3));
  let effects = changeEffects(board.effects!, board, { type: "apply", source: 0, targets: [{ instanceId: 2 }], preset: { name: "Kraken \u2014 Swallow" } })!;
  const shown = (...disguised: number[]) => effectNameFor({ userId: 2, isGm: false }, effects.applications[0],
    id => ({ hidden: false, name: "Someone", identity: { disguised: disguised.includes(id) } }));
  for (const source of [1, "manual", 0, "environment"] as const) {
    const [{ id: applicationId, revision }] = effects.applications;
    effects = changeEffects(effects, board, { type: "edit", applicationId, revision, source })!;
    expect([shown(), shown(0), shown(1)]).toEqual(["Kraken \u2014 Swallow", "Swallow", "Swallow"]);
  }
  expect(effectNameFor({ userId: 1, isGm: true }, effects.applications[0], () => undefined)).toBe("Kraken \u2014 Swallow");
});

test("A player sees what a creature's action left on somebody, and not what it does later", () => {
  const board = normalizeDnD5eEncounterState(state(2));
  const active = { byCreature: true, owner: { kind: "creature", id: 7, key: "action/Swallow", name: "Swallow" }, rules: { steps: [{ when: ["ends"], targets: { who: "affected" }, test: null, results: [{ on: "always", kind: "effect" }] }] } } as unknown as ActiveUse;
  const effects = changeEffects(board.effects!, board, { type: "apply", source: 1, targets: [{ instanceId: 0 }], active, origin: { kind: "creature", id: 7, key: "action/Swallow" },
    preset: { name: "Swallow", conditions: [{ name: "restrained" }] } })!;
  const { applications: [app], followUps } = effectsForPlayer({ ...effects, followUps: [{ id: 9, source: 1, active, instanceIds: [0] }] }, () => ({ hidden: false, name: "Kraken", identity: { disguised: false } }), () => "Kraken");
  expect(app.snapshot).toMatchObject({ name: "Swallow", conditions: [{ name: "restrained" }] });
  expect([app.active, followUps]).toEqual([undefined, []]);
});

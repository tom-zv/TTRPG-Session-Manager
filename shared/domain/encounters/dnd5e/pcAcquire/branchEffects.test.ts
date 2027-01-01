import { describe, expect, test } from "vitest";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcAcquireEntity, PcBuild, PcFeatureChoice } from "shared/DTO/pcSheets/types.js";
import { calculatePcSheet, initialPcPlayState, pcGrantedEffects } from "../pcSheet.js";
import { refreshPcOrigin } from "./refresh.js";
import { resolveAcquirePlan } from "./plan.js";
import { pcReconcileTraits } from "./traits.js";
import { acquire, entity, option, withClass } from "./fixtures.testSupport.js";

// One option with every effect an alternative can give, and one alternative that gives nothing the sheet calculates.
describe("effects that only one alternative of a group gives", () => {
  const of = (alternativeId: string) => ({ groupId: "form", alternativeId });
  const metadata: PcCatalogOptionDetail["metadata"] = {
    groups: [{ id: "form", label: "Choose a form", alternatives: [
      { id: "owl", label: "Owl" }, { id: "panther", label: "Panther" }, { id: "eagle", label: "Eagle" }, { id: "shell", label: "Shell" },
      { id: "claw", label: "Claw" }, { id: "wits", label: "Wits", textOnly: true },
    ] }],
    senseEffects: [{ sense: "darkvision", mode: "add", distance: 60, branch: of("owl") }],
    walkingSpeeds: [{ mode: "climb", branch: of("panther") }],
    speeds: { fly: 40 }, speedBranches: { fly: of("eagle") },
    changes: [{ row: { kind: "add", to: "ac", amount: 1 }, branch: of("shell") }],
    unarmedRules: ["bite6"], unarmedBranches: { bite6: of("claw") },
  };
  const form = option(2100, "feat", "Forms", { metadata });
  const answer = (id: string): PcFeatureChoice[] => [{ key: "branch.form", selections: [{ key: id, label: id }] }];
  type State = { build: PcBuild; entity: PcAcquireEntity };
  const start: State = { build: withClass(), entity };
  const take = (id: string | undefined, from = start) =>
    acquire(form, from.build, { entity: { ...entity, ...from.entity }, ...(id ? { selections: answer(id) } : {}) });
  /** What a save of the feature with another answer does: the stored answer changes, then its request is applied. */
  const change = (from: State, id: string): State => {
    const [feature] = from.build.features;
    const build = { ...from.build, features: [{ ...feature, choices: answer(id) }] };
    const settled = pcReconcileTraits(from.build, { build, entity: from.entity });
    return acquire(form, settled.build, { entity: { ...entity, ...settled.entity }, featureId: feature.id, selections: answer(id) });
  };
  const shown = ({ build, entity: changed }: State) => {
    const { speeds } = calculatePcSheet({ ...entity, ...changed }, build, initialPcPlayState());
    const effects = pcGrantedEffects(build);
    return { speeds, armor: effects.changes?.flatMap(({ rows }) => rows) ?? [], senses: changed.senses ?? [], unarmed: [...effects.unarmedRules?.keys() ?? []] };
  };
  const none = shown(start);
  const given: Record<string, object> = {
    owl: { ...none, senses: ["darkvision 60 ft."] },
    panther: { ...none, speeds: { walk: 30, climb: 30 } },
    eagle: { ...none, speeds: { walk: 30, fly: 40 } },
    shell: { ...none, armor: [{ kind: "add", to: "ac", amount: 1 }] },
    claw: { ...none, unarmed: ["bite6"] },
    wits: none,
  };
  const ids = Object.keys(given);

  test.each(ids)("%s gives its own effect alone, and is saved", id => {
    const taken = take(id);
    expect(shown(taken)).toEqual(given[id]);
    expect(taken.build.features[0].choices).toEqual(answer(id));
  });

  test("without an answer nothing is given, and the question stays open", () => {
    const taken = take(undefined);
    expect(shown(taken)).toEqual(none);
    const { lines } = resolveAcquirePlan(form, { ...taken, characterLevel: 3, featureId: taken.build.features[0].id });
    expect(lines).toContainEqual(expect.objectContaining({ key: "2100:feature:choice.branch.form", unticked: "choice" }));
    expect(shown(change(taken, "panther"))).toEqual(given.panther);
  });

  test.each(ids.flatMap(from => ids.filter(to => to !== from).map(to => [from, to])))("%s changed to %s releases the first and gives the second", (from, to) => {
    expect(shown(change(take(from), to))).toEqual(given[to]);
  });

  test("a range or speed held before comes back, and one typed since is left alone", () => {
    const held: State = { build: withClass(), entity: { ...entity, senses: ["darkvision 60 ft."], speeds: { walk: 30, fly: 20 } } };
    const owl = take("owl", held);
    expect(owl.entity.senses).toEqual(["darkvision 120 ft."]);
    const eagle = change(owl, "eagle");
    expect(eagle.entity).toMatchObject({ senses: ["darkvision 60 ft."], speeds: { walk: 30, fly: 40 } });
    expect(change(eagle, "wits").entity.speeds).toEqual({ walk: 30, fly: 20 });
    const typed = { ...eagle, entity: { ...eagle.entity, speeds: { walk: 30, fly: 55 } } };
    expect(change(typed, "wits").entity.speeds).toEqual({ walk: 30, fly: 55 });
  });

  test("a refresh keeps the selected effect, and drops it once the option no longer gives it", () => {
    for (const id of ids) {
      const taken = take(id);
      const ref = `feature:${taken.build.features[0].id}` as const;
      expect(shown({ ...taken, build: refreshPcOrigin(taken.build, ref, form)! })).toEqual(given[id]);
    }
    const plain = { ...form, metadata: { groups: metadata.groups } };
    for (const id of ["shell", "claw"]) {
      const taken = take(id);
      expect(shown({ ...taken, build: refreshPcOrigin(taken.build, `feature:${taken.build.features[0].id}`, plain)! })).toEqual(none);
    }
  });

  test("a refresh gives what the option newly gives the held answer, and what moved to another answer leaves", () => {
    const refresh = (id: string, before: PcCatalogOptionDetail["metadata"]) => {
      const taken = acquire({ ...form, metadata: before }, start.build, { entity, selections: answer(id) });
      const ref = `feature:${taken.build.features[0].id}` as const;
      const build = refreshPcOrigin(taken.build, ref, form)!;
      const { lines } = resolveAcquirePlan(form, { build, characterLevel: 3, featureId: taken.build.features[0].id, answered: true });
      return shown(pcReconcileTraits(taken.build, { build, entity: taken.entity }, { ref, lines }));
    };
    for (const id of ["shell", "claw"]) expect(refresh(id, { groups: metadata.groups })).toEqual(given[id]);
    expect(refresh("wits", { ...metadata, senseEffects: [{ ...metadata.senseEffects![0], branch: of("wits") }] })).toEqual(none);
    expect(refresh("wits", { ...metadata, speedBranches: { fly: of("wits") } })).toEqual(none);
  });

  test("removing the feature takes its effect", () => {
    for (const id of ids) {
      const taken = take(id);
      const { build, entity: left } = pcReconcileTraits(taken.build, { build: { ...taken.build, features: [] }, entity: taken.entity });
      expect(shown({ build, entity: left })).toEqual(none);
    }
  });
});

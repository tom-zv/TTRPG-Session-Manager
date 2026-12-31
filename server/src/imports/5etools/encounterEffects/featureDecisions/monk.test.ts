import { expect, test } from "vitest";
import { apply, pack } from "../../../../../tests/fixtures/featurePresets.js";

test("Stunning Strike success replaces stun with the slower target and one advantaged attack", () => {
  expect(apply("Stunning Strike").conditions).toEqual([{ name: "stunned" }]);
  expect(apply("Stunning Strike", "successful-save")).toMatchObject({
    duration: { kind: "nextTurn", anchor: "source", boundary: "start" },
    conditions: [], implications: [], reminders: [{ text: expect.stringMatching(/speed.*next attack/i) }],
  });
});

test("only spending Focus doubles jumps, with optional carry at heightened Focus", () => {
  const step = apply("Step of the Wind");
  expect(step.duration.kind).toBe("manual");
  expect(step.reminders?.[0].text).toMatch(/1 Focus Point.*double.*jump.*end of your turn/i);
  expect(step.reminders?.[0].text).not.toMatch(/carry/i);
  expect(pack.reviews.find(row => row.candidateId.endsWith("|2|step%20of%20the%20wind"))?.outcomes)
    .toContainEqual(expect.objectContaining({ excluded: expect.stringMatching(/Dash without Focus/i) }));
  const heightened = apply("Heightened Step of the Wind");
  expect(heightened.duration.kind).toBe("manual");
  expect(heightened.reminders?.[0].text).toMatch(/Focus.*double.*jump.*may carry.*end of your turn/i);
});

test("Elemental Epitome ends when the Monk is incapacitated", () => {
  expect(apply("Elemental Attunement", "elemental-epitome").endsWhen).toEqual(["sourceIncapacitated"]);
});

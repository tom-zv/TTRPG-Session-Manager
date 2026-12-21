import { expect, test } from "vitest";
import { applyDamage } from "./entity.js";

test("temporary HP absorbs first: 4 temporary HP takes 4 of a 6 hit and 2 reaches current HP", () => {
  expect(applyDamage({ currentHp: 33, tempHp: 4 }, 6)).toEqual({ currentHp: 31, tempHp: 0 });
  expect(applyDamage({ currentHp: 33, tempHp: 8 }, 6)).toEqual({ currentHp: 33, tempHp: 2 });
});

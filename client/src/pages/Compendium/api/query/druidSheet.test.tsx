import { act, waitFor } from "@testing-library/react";
import { http } from "msw";
import { expect, test } from "vitest";
import { druidFixture, use } from "shared/domain/encounters/dnd5e/pcDruid/fixture.testSupport.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderHookWithProviders } from "src/test/render.js";
import { usePcSheet } from "./usePcSheet.js";

test("a command response and a subsequent known-form change keep Wild Shape on Play until Revert", async () => {
  const viewer = { userId: 2, isGm: false, campaignId: 1 };
  const human = druidFixture(3);
  const action = { kind: "shape", form: 0 } as const;
  const wolf = use(human, action);
  const another = use(wolf, { kind: "learn", beastId: 4 });
  const path = "/api/dnd5e/entities/:id/pc-sheet";
  let current = human;
  server.use(
    http.get(path, () => json(current)),
    http.post(`${path}/commands`, () => {
      current = current === human ? wolf : current === wolf ? another : use(another, { kind: "leave" });
      return json(current);
    }),
  );
  const { result } = renderHookWithProviders(() => usePcSheet(viewer, human.entity.templateId));
  await waitFor(() => expect(result.current.data?.entity.name).toBe("Rowan"));
  for (const command of [action, { kind: "learn", beastId: 4 }, { kind: "leave" }] as const) {
    await act(async () => {
      const response = await result.current.run({ kind: "druid", action: command, expected: current.revisions });
      expect(response.kind).toBe("ok");
    });
    await waitFor(() => expect(result.current.data!.revisions.play).toBe(current.revisions.play));
    const sheet = result.current.data!;
    expect(sheet.vitals.tempHp).toBe(9);
    expect(sheet.calculated.druidForm?.name).toBe(command.kind === "leave" ? undefined : "Wolf");
    expect(sheet.calculated.speeds.walk).toBe(command.kind === "leave" ? 25 : 40);
  }
});

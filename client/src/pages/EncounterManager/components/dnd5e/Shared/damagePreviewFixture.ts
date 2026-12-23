import { http } from "msw";
import { json } from "src/test/msw/handlers.js";
import type { RecipientDefenses } from "shared/domain/encounters/dnd5e/combat/damageDefenses.js";

export const fightId = "00000000-0000-4000-8000-000000000001";

export function previewHandler(version: () => number, defenses: (id: number) => RecipientDefenses =
  targetId => ({ targetId, status: "known", defenses: [] }), held: () => Promise<void> | undefined = () => undefined) {
  return http.get("/api/dnd5e/encounters/7/damage-preview", async ({ request }) => {
    await held();
    const params = new URL(request.url).searchParams;
    const actor = params.get("sourceId");
    const member = (instanceId: number) => ({ instanceId, templateId: instanceId ? 100 : 101 });
    return json({
      encounterId: 7, version: version(), runId: fightId, source: actor === "none" ? null : member(Number(actor)),
      recipients: params.get("targetIds")!.split(",").map(Number).map(id => ({ recipient: member(id), facts: defenses(id) })),
    });
  });
}

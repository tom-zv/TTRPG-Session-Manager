import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { overlappingWrites } from "src/api/query/overlappingWrites.js";
import { galleryApi, refresh } from "../api/gallery.js";
import type { GalleryScope } from "../query/keys.js";

const beginEdit = overlappingWrites();
export function useCuration(scope: GalleryScope) {
  const client = useQueryClient();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function save(operation: () => Promise<unknown>, done?: () => void) {
    const edit = beginEdit(client, scope.campaignId);
    setBusy(true);
    setError("");
    try {
      await operation();
      if (scope.active) done?.();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save changes");
    } finally {
      edit.finish();
      await refresh(client, scope);
      setBusy(false);
    }
  }
  return { api: galleryApi(scope), save, error, busy };
}

import { createContext, useLayoutEffect, useRef, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import type { UsePick } from "src/pages/EncounterManager/components/dnd5e/Shared/UseAction/useDraft.js";
import { encounterPaths } from "../campaignSelection.js";

/** Only the choice travels. The receiving board reads its own targets, actor and current sheet. */
export type SheetAction = {
  instanceId: number;
  templateId: number;
  pick?: UsePick;
};

type Destination = SheetAction & { campaignId: number; encounterId: number };
type Transfer = {
  open: (action: Destination) => void;
  take: () => Destination | undefined;
};

export const SheetActionContext = createContext<Transfer | null>(null);

/** Account scoped. Back, Forward and reload carry no action, even if the board never finished joining. */
export function SheetActionProvider({ isGm, children }: { isGm: boolean; children: ReactNode }) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const waiting = useRef<{ path: string; action: Destination } | undefined>(undefined);
  useLayoutEffect(() => {
    if (waiting.current?.path !== pathname) waiting.current = undefined;
  }, [pathname]);
  const open = (action: Destination) => {
    const path = isGm ? encounterPaths.encounter(action.campaignId, action.encounterId) : encounterPaths.campaign(action.campaignId);
    waiting.current = { path, action };
    navigate(path);
  };
  const take = () => {
    if (waiting.current?.path !== pathname) return;
    const { action } = waiting.current;
    waiting.current = undefined;
    return action;
  };
  return <SheetActionContext.Provider value={{ open, take }}>{children}</SheetActionContext.Provider>;
}

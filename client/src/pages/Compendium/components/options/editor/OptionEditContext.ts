import { createContext, useContext } from "react";
import type { PcCatalogChoiceInput, PcCatalogKind, PcCatalogOptionSummary } from "shared/DTO/pcCatalog/types.js";
import { useActiveSheetEdit, type SheetEditApi } from "../../sheetEditor/SheetEditContext.js";
import type { OptionDraft, OptionModes } from "./model/optionDraft.js";

/** The option editor's state: the kit's controls and the draft. `OptionEditor` provides it. */
export type OptionEditApi = SheetEditApi<OptionDraft, OptionModes>;

export const useOptionEdit = (): OptionEditApi => useActiveSheetEdit<OptionDraft, OptionModes>();

/** What the editor knows about an option this one links to. The draft itself stores only ids. */
export type LinkedOption = { name: string; kind: PcCatalogKind; /** Picked here and not in every campaign. */ campaignOnly: boolean };

export type OptionLinks = {
  links: Readonly<Record<number, LinkedOption>>;
  /** Keeps a picked option's name and scope for display and the save check. */
  remember: (option: PcCatalogOptionSummary) => void;
  /** The edited option is in every campaign, so it can link only to options that are too. */
  globalOnly: boolean;
  /** The choices as stored, before this draft: only their offered options have links made for a choice. */
  storedChoices: readonly PcCatalogChoiceInput[];
};

export const OptionLinksContext = createContext<OptionLinks>({ links: {}, remember: () => {}, globalOnly: false, storedChoices: [] });
export const useOptionLinks = (): OptionLinks => useContext(OptionLinksContext);
export const linkName = (links: OptionLinks["links"], id: number): string => links[id]?.name ?? `Option ${id}`;

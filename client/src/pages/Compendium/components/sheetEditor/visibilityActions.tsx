import { MdGroups, MdPublic, MdRestore, MdVisibility, MdVisibilityOff } from "react-icons/md";
import type { CompendiumVisibilityInput } from "shared/domain/compendiumScope.js";
import type { ActionMenuItem } from "../ActionMenu/ActionMenu.js";

/** The GM state the visibility actions read (see shared/domain/compendiumScope.ts). */
type ScopedGmState = {
  hidden: boolean;
  campaignIds?: number[];
  libraryHidden?: boolean;
  overridden?: true;
};

/**
 * A Compendium record's visibility actions in the campaign read, shared by every record type so
 * their labels agree: the library default in the library view; in a campaign, the toggle there,
 * "Available in…" when the record can be listed, and for an every-campaign record the override and
 * library-default actions.
 */
export function campaignVisibilityActions(options: {
  gm: ScopedGmState;
  /** The campaign read in; null is the GM's library view. */
  campaignId: number | null;
  change: (next: CompendiumVisibilityInput) => void;
  /** Opens "Available in…"; absent when the record cannot be listed. */
  onCampaigns?: () => void;
}): ActionMenuItem[] {
  const { gm, campaignId, change, onCampaigns } = options;
  const act = (next: CompendiumVisibilityInput) => () => change(next);
  if (campaignId === null) {
    return [gm.hidden
      ? { label: "Show to players", icon: <MdVisibility />, onSelect: act({ scope: "library", hidden: false }) }
      : { label: "Hide from players", icon: <MdVisibilityOff />, onSelect: act({ scope: "library", hidden: true }) }];
  }
  const here = gm.hidden
    ? { label: "Show to players in this campaign", icon: <MdVisibility />, onSelect: act({ scope: "campaign", hidden: false }) }
    : { label: "Hide from players in this campaign", icon: <MdVisibilityOff />, onSelect: act({ scope: "campaign", hidden: true }) };
  const campaignsAction: ActionMenuItem[] = onCampaigns ? [{ label: "Available in…", icon: <MdGroups />, onSelect: onCampaigns }] : [];
  // A listed record has only its flag in each of its campaigns.
  if (gm.campaignIds !== undefined) return [here, ...campaignsAction];
  return [
    here,
    ...campaignsAction,
    ...(gm.overridden
      ? [{ label: `Use the library default (${gm.libraryHidden ? "hidden" : "shown"})`, icon: <MdRestore />, onSelect: act({ scope: "campaign", hidden: null }) }]
      : []),
    gm.libraryHidden
      ? { label: "Show by default in every campaign", icon: <MdPublic />, onSelect: act({ scope: "library", hidden: false }) }
      : { label: "Hide by default in every campaign", icon: <MdPublic />, onSelect: act({ scope: "library", hidden: true }) },
  ];
}

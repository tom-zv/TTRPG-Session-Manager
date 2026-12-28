import type { ComponentProps } from "react";
import { Builder } from "../Shared/Prep/Builder.js";
import { SetupLibrary } from "../Shared/Prep/CompositionLibrary.js";
import { PrepRename } from "../Shared/Prep/PrepRename.js";
import { PrepWorkspace } from "../Shared/Prep/PrepWorkspace.js";
import { LiveEncounter } from "./LiveEncounterView.js";

const prepTools = { Workspace: PrepWorkspace, Rename: PrepRename, Library: SetupLibrary, Picker: Builder };
export type PrepTools = typeof prepTools;

/**
 * The board with a GM's preparation. Only the GM's Encounter section imports it, so the tools arrive with that
 * section and are there before its board joins. A player's board renders `LiveEncounter` and downloads none of them.
 */
export const GmLiveEncounter = (props: Omit<ComponentProps<typeof LiveEncounter>, "prepTools">) =>
  <LiveEncounter {...props} prepTools={prepTools} />;

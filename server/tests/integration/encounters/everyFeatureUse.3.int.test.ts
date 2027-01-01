import { vi } from "vitest";
import { featureUseTests } from "../../support/everyFeatureUse.js";

vi.mock("../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/ChoiceChooser.js", () => ({ ChoiceChooser: () => null }));
vi.mock("../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/OptionChooser.js", () => ({ PendingOptionTag: () => null }));

// Reads the pinned records. Without CATALOG_CACHE these cases are skipped.
featureUseTests(import.meta.url);

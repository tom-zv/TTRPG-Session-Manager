// AppRoutes mounts all GM sections together. Cold imports in a hidden section can
// still compete with the first prep render and its redirect. Load their modules
// during collection, leaving the real lazy routes, reads and navigation in place.
// Both prep suites already stub the Sound Manager UI.
import "src/pages/Home/components/Home.js";
import "src/pages/Campaigns/components/Campaigns.js";
import "src/pages/EncounterManager/components/EncounterManager.js";
import "src/pages/Notes/components/Notes.js";
import "src/pages/SoundManager/services/AudioService/session.js";

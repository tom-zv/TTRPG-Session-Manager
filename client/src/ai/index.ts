// The only way into src/ai for the rest of the app (.oxlintrc.json refuses the others). This file is
// in the bundle everyone gets, so what it exports loads its real contents on demand.
export { AiFeature } from "./AiFeature.js";
export { AiDialog } from "./LazyAiDialog.js";
export { AiChatDock } from "./LazyAiChatDock.js";
export type { AiChatArea } from "./chat/area.js";
// Small and without the chat: the pins are renamed also when no chat was opened.
export { renameAiPins } from "./chat/draftStore.js";

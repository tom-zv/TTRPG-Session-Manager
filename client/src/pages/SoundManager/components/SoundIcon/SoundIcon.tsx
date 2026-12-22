import React, { Suspense, lazy } from "react";
import { GameGlyph } from "src/pages/Compendium/components/entities/art/GameGlyph.js";

/** The app's own drawings come with the Compendium's, so they load only when one is used. */
const Glyph = lazy(async () => ({
  default: (await import("src/pages/Compendium/components/entities/art/Glyph.js")).Glyph,
}));

/** A sound's icon by catalog key; nothing shows until it loads. Decorative: the name is beside it. */
export const SoundIcon: React.FC<{ id: string }> = ({ id }) =>
  id.startsWith("Gi") ? (
    <GameGlyph key={id} id={id} placeholder={null} />
  ) : (
    <Suspense fallback={null}><Glyph iconKey={id} /></Suspense>
  );

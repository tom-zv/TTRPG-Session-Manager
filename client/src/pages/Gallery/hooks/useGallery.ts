import { createContext, useContext } from "react";
import type { GalleryImage } from "shared/DTO/gallery/types.js";
import type { GalleryScope } from "../query/keys.js";

export type Artwork = { image: GalleryImage } | { local: string };
interface GalleryControls {
  scope: GalleryScope | null;
  preview: (art: Artwork) => void;
  openPanel: () => void;
}
export const GalleryContext = createContext<GalleryControls>({ scope: null, preview: () => {}, openPanel: () => {} });
export const useGallery = () => useContext(GalleryContext);

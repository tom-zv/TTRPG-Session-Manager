export interface GalleryChange {
  campaignId: number;
  players: readonly number[] | "all";
  liveShareId?: number;
  playersOnly?: boolean;
}

let publish: ((change: GalleryChange) => void) | undefined;
export function onGalleryChange(listener: (change: GalleryChange) => void) {
  publish = listener;
}

export function galleryChanged(change: GalleryChange) {
  try {
    publish?.(change);
  } catch (error) {
    console.error("Could not signal committed gallery change", error);
  }
}

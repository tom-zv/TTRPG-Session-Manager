export interface GalleryScope {
  userId: number;
  campaignId: number;
  gm: boolean;
  name: string;
  active: boolean;
}
export const galleryKeys = {
  all: (s: GalleryScope) => ["gallery", s.userId, s.gm, s.campaignId] as const,
  index: (s: GalleryScope) => [...galleryKeys.all(s), "index"] as const,
  summary: (s: GalleryScope) => [...galleryKeys.all(s), "summary"] as const,
  image: (s: GalleryScope, id: number) => [...galleryKeys.all(s), "image", id] as const,
};

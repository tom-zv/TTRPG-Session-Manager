export interface RevisionResult { revision: number }
export type DeliveryMode = "notify" | "open" | "quiet";
export type Audience =
  | { audience: "party"; mode: DeliveryMode }
  | { audience: "private"; mode: Exclude<DeliveryMode, "quiet">; userIds: number[] };

export interface Revision { expectedRevision: number }
export interface CopyImage extends Revision { requestId: string }
export type ShareImage = CopyImage & Audience & { imageId: number };
export interface ImageReceipt { imageId: number; revision: number; reused: boolean }
export interface ShareReceipt {
  imageId: number;
  shareId: number;
  revision: number;
  sharedAt: number;
  replayed: boolean;
}
export interface ReadImage { imageId: number; throughShareId: number }
export interface GallerySummary { unread: number; latestShareId: number }
export interface AlbumFields { name: string; parentId: number | null }
export interface GalleryAlbum extends AlbumFields { id: number; revision?: number }
export interface GallerySession { id: number; name: string; revision?: number }
export interface Assignment { shareId: number; expectedSessionId: number | null }
export type SessionGroup = { assignments: Assignment[] } & ({ name: string } | { sessionId: number | null });
export interface Occurrence {
  id: number;
  sharedAt: number;
  day: string;
  sessionId: number | null;
}
export type GmOccurrence = Occurrence & Audience & { current: boolean };
export interface ImageFields { title: string | null; albumId: number | null; tags: string[] }
export type EditImage = Partial<ImageFields> & Revision;
export interface GalleryImage extends ImageFields {
  id: number;
  width: number;
  height: number;
  latestShareId: number;
  unread: boolean;
  history: Occurrence[];
}
export interface GmImage extends GalleryImage {
  revision: number;
  history: GmOccurrence[];
}
export interface GalleryIndex {
  albums: GalleryAlbum[];
  images: (GmImage | GalleryImage)[];
  sessions: GallerySession[];
}
export interface LiveImage { image: GalleryImage; shareId: number; mode: DeliveryMode }

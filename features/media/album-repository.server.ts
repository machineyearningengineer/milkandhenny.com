import {
  deleteObject,
  downloadBuffer,
  headObject,
  isConfigured,
  listObjects,
  uploadBuffer,
} from "@/lib/platform/object-storage-provider-context.server";
import { PRIVATE_MEDIA_CACHE_CONTROL } from "@/lib/shared/media-cache";
import { privatePhotoKeys, publicPhotoKeys } from "./album-object-keys";
import {
  isSafeAlbumPhotoId,
  isValidAlbumDate,
  type Album,
  type AlbumSummary,
  type Photo,
} from "./albums";
import { isValidFocalPreset } from "./focal";
import {
  deletePostgresAlbum,
  listPostgresAlbumSummaries,
  listPostgresAlbums,
  readPostgresAlbum,
  writePostgresAlbum,
} from "./album-postgres.server";

const ALBUM_MANIFEST_PREFIX = "albums/_manifests/";
const SAFE_ALBUM_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function isSafeAlbumSlug(slug: string): boolean {
  return SAFE_ALBUM_SLUG.test(slug);
}

function albumManifestKey(slug: string): string {
  if (!isSafeAlbumSlug(slug)) throw new Error("Invalid album slug");
  return `${ALBUM_MANIFEST_PREFIX}${slug}.json`;
}

function isOptionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === "string";
}

function isPhotoManifest(value: unknown): value is Photo {
  if (!value || typeof value !== "object") return false;
  const photo = value as Partial<Photo>;
  return (
    typeof photo.id === "string" &&
    isSafeAlbumPhotoId(photo.id) &&
    typeof photo.width === "number" &&
    Number.isFinite(photo.width) &&
    photo.width > 0 &&
    typeof photo.height === "number" &&
    Number.isFinite(photo.height) &&
    photo.height > 0 &&
    typeof photo.version === "string" &&
    photo.version.length > 0 &&
    Array.isArray(photo.widths) &&
    photo.widths.length > 0 &&
    photo.widths.every(
      (width) => typeof width === "number" && Number.isFinite(width) && width > 0,
    ) &&
    !!photo.placeholder &&
    typeof photo.placeholder.color === "string" &&
    isOptionalString(photo.placeholder.blurDataUrl) &&
    isOptionalString(photo.title) &&
    isOptionalString(photo.alt) &&
    isOptionalString(photo.caption) &&
    (photo.size === undefined ||
      (typeof photo.size === "number" && Number.isFinite(photo.size) && photo.size >= 0)) &&
    isOptionalString(photo.takenAt) &&
    (photo.focalPoint === undefined || isValidFocalPreset(photo.focalPoint)) &&
    (photo.autoFocal === undefined ||
      (typeof photo.autoFocal.x === "number" &&
        photo.autoFocal.x >= 0 &&
        photo.autoFocal.x <= 100 &&
        typeof photo.autoFocal.y === "number" &&
        photo.autoFocal.y >= 0 &&
        photo.autoFocal.y <= 100))
  );
}

function parseAlbumManifest(raw: string, expectedSlug?: string): Album | null {
  try {
    const value = JSON.parse(raw) as Partial<Album>;
    const slug = expectedSlug ?? value.slug;
    if (
      !slug ||
      !isSafeAlbumSlug(slug) ||
      (expectedSlug !== undefined && value.slug !== expectedSlug) ||
      typeof value.title !== "string" ||
      typeof value.date !== "string" ||
      !isValidAlbumDate(value.date) ||
      !isOptionalString(value.description) ||
      typeof value.cover !== "string" ||
      !Array.isArray(value.photos) ||
      !value.photos.every(isPhotoManifest) ||
      new Set(value.photos.map((photo) => photo.id)).size !== value.photos.length ||
      (value.cover !== "" && !value.photos.some((photo) => photo.id === value.cover)) ||
      (value.status !== undefined &&
        value.status !== "draft" &&
        value.status !== "publishing" &&
        value.status !== "published") ||
      (value.status !== "draft" && (!value.cover || value.photos.length === 0)) ||
      !isOptionalString(value.updatedAt) ||
      (value.revision !== undefined && (!Number.isInteger(value.revision) || value.revision < 1))
    ) {
      return null;
    }
    return {
      ...value,
      slug,
      title: value.title,
      date: value.date,
      cover: value.cover,
      photos: value.photos,
      status: value.status ?? "published",
    };
  } catch {
    return null;
  }
}

async function readAlbumManifest(slug: string): Promise<Album | null> {
  if (!isSafeAlbumSlug(slug)) return null;
  if (process.env.ALBUM_STORE === "postgres") return readPostgresAlbum(slug);
  if (!isConfigured()) return null;
  const key = albumManifestKey(slug);
  if (!(await headObject(key, { scope: "private" })).exists) return null;
  const raw = await downloadBuffer(key, { scope: "private" });
  return parseAlbumManifest(raw.toString("utf-8"), slug);
}

async function listAlbumManifests(): Promise<Album[]> {
  if (process.env.ALBUM_STORE === "postgres") return listPostgresAlbums();
  if (!isConfigured()) return [];

  const objects = await listObjects(ALBUM_MANIFEST_PREFIX, { scope: "private" });
  const albums = await Promise.all(
    objects
      .filter((object) => object.key.endsWith(".json"))
      .map(async (object) => {
        const slug = object.key.slice(ALBUM_MANIFEST_PREFIX.length, -5);
        const raw = await downloadBuffer(object.key, { scope: "private" });
        return parseAlbumManifest(raw.toString("utf-8"), slug);
      }),
  );
  return albums.filter((album): album is Album => album !== null);
}

/** Published, non-empty albums without their photo lists. */
async function listAlbumSummaries(): Promise<AlbumSummary[]> {
  if (process.env.ALBUM_STORE === "postgres") return listPostgresAlbumSummaries();
  return (await listAlbumManifests())
    .filter((album) => album.status === "published" && album.photos.length > 0)
    .map((album) => ({
      slug: album.slug,
      title: album.title,
      date: album.date,
      photoCount: album.photos.length,
      cover: album.photos.find((photo) => photo.id === album.cover),
    }));
}

async function writeAlbumManifest(
  album: Album,
  options: {
    publicDeleteKeys?: readonly string[];
    privateDeleteKeys?: readonly string[];
    publicCopyKeys?: readonly string[];
    storeObjects?: () => Promise<void>;
  } = {},
): Promise<Album> {
  if (process.env.ALBUM_STORE === "postgres") {
    if (!parseAlbumManifest(JSON.stringify(album), album.slug)) throw new Error("Invalid album");
    return writePostgresAlbum(album, options);
  }
  if (
    options.publicDeleteKeys?.length ||
    options.privateDeleteKeys?.length ||
    options.publicCopyKeys?.length
  )
    throw new Error("Album object intents require Postgres");
  if (!isConfigured()) {
    throw new Error("Object storage is not configured");
  }
  await options.storeObjects?.();
  const updated: Album = { ...album, updatedAt: new Date().toISOString() };
  await uploadBuffer(
    albumManifestKey(album.slug),
    Buffer.from(`${JSON.stringify(updated, null, 2)}\n`, "utf-8"),
    "application/json; charset=utf-8",
    { cacheControl: PRIVATE_MEDIA_CACHE_CONTROL, scope: "private" },
  );
  return updated;
}

async function deleteAlbumManifest(
  slug: string,
  options?: {
    expectedRevision: number;
    publicDeleteKeys: readonly string[];
    privateDeleteKeys: readonly string[];
  },
): Promise<void> {
  if (process.env.ALBUM_STORE === "postgres") {
    if (options) return deletePostgresAlbum(slug, options);
    const album = await readPostgresAlbum(slug);
    if (!album || album.revision === undefined) return;
    return deletePostgresAlbum(slug, {
      expectedRevision: album.revision,
      publicDeleteKeys: album.photos.flatMap((photo) => publicPhotoKeys(slug, photo)),
      privateDeleteKeys: [
        albumManifestKey(slug),
        ...album.photos.flatMap((photo) => privatePhotoKeys(slug, photo)),
      ],
    });
  }
  if (options) throw new Error("Album object intents require Postgres");
  await deleteObject(albumManifestKey(slug), { scope: "private" });
}

export {
  ALBUM_MANIFEST_PREFIX,
  albumManifestKey,
  deleteAlbumManifest,
  isSafeAlbumSlug,
  listAlbumManifests,
  listAlbumSummaries,
  parseAlbumManifest,
  readAlbumManifest,
  writeAlbumManifest,
};

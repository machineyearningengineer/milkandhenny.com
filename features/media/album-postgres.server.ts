import type { PoolClient } from "pg";

import {
  currentOperationSignal,
  withOperationSignal,
} from "@/lib/platform/operation-context.server";
import { query, transaction } from "@/lib/platform/postgres.server";
import { privatePhotoKeys, publicObjectMetadata, publicPhotoKeys } from "./album-object-keys";
import { enqueueMediaObjectOperation } from "./object-operations.server";
import type { Album, AlbumSummary, Photo } from "./albums";

type AlbumRow = {
  slug: string;
  title: string;
  album_date: string;
  description: string | null;
  cover_photo_id: string | null;
  status: "draft" | "publishing" | "published";
  updated_at: Date;
  revision: number;
  photo_id: string | null;
  position: number | null;
  width: number | null;
  height: number | null;
  version: string | null;
  widths: number[] | null;
  placeholder: Photo["placeholder"] | null;
  photo_title: string | null;
  alt: string | null;
  caption: string | null;
  size_bytes: string | null;
  taken_at: string | null;
  focal_point: Photo["focalPoint"] | null;
  auto_focal: Photo["autoFocal"] | null;
};

/** Long enough for a slow but healthy group; other edits to the album wait until it ends. */
const ALBUM_STORE_TIMEOUT_MS = 60_000;

const ALBUM_COLUMNS = `
         a.slug, a.title, a.album_date::text, a.description, a.cover_photo_id,
         a.status, a.updated_at, a.revision,
         p.photo_id, p.position, p.width, p.height, p.version, p.widths,
         p.placeholder, p.title as photo_title, p.alt, p.caption, p.size_bytes,
         p.taken_at, p.focal_point, p.auto_focal`;

const SELECT_ALBUMS = `
  select ${ALBUM_COLUMNS}
    from gallery_albums a
    left join gallery_album_photos p on p.album_slug = a.slug
`;

function albumsFromRows(rows: AlbumRow[]): Album[] {
  const albums = new Map<string, Album>();
  for (const row of rows) {
    let album = albums.get(row.slug);
    if (!album) {
      album = {
        slug: row.slug,
        title: row.title,
        date: row.album_date,
        ...(row.description !== null ? { description: row.description } : {}),
        cover: row.cover_photo_id ?? "",
        status: row.status,
        updatedAt: row.updated_at.toISOString(),
        revision: row.revision,
        photos: [],
      };
      albums.set(row.slug, album);
    }
    if (row.photo_id !== null) {
      if (
        row.width === null ||
        row.height === null ||
        row.version === null ||
        row.widths === null ||
        row.placeholder === null
      )
        throw new Error("Incomplete stored album photo");
      album.photos.push({
        id: row.photo_id,
        width: row.width,
        height: row.height,
        version: row.version,
        widths: row.widths,
        placeholder: row.placeholder,
        ...(row.photo_title !== null ? { title: row.photo_title } : {}),
        ...(row.alt !== null ? { alt: row.alt } : {}),
        ...(row.caption !== null ? { caption: row.caption } : {}),
        ...(row.size_bytes !== null ? { size: Number(row.size_bytes) } : {}),
        ...(row.taken_at !== null ? { takenAt: row.taken_at } : {}),
        ...(row.focal_point ? { focalPoint: row.focal_point } : {}),
        ...(row.auto_focal ? { autoFocal: row.auto_focal } : {}),
      });
    }
  }
  return [...albums.values()];
}

export class AlbumWriteConflictError extends Error {
  constructor() {
    super("This album changed while you were editing it. Reload and try again.");
    this.name = "AlbumWriteConflictError";
  }
}

export async function hasPendingPostgresAlbumPublicDeletes(slug: string): Promise<boolean> {
  const rows = await query(
    `select 1 from media_object_operations
      where owner_kind='album' and owner_id=$1 and operation='delete'
        and status <> 'completed' limit 1`,
    [slug],
  );
  return rows.length > 0;
}

/** IDs of photos deleted from this album. Reusing one can race the queued object deletes. */
export async function listPostgresAlbumDeletedPhotoIds(slug: string): Promise<string[]> {
  const prefix = `albums/${slug}/original/`;
  const rows = await query<{ target_key: string }>(
    `select distinct target_key from media_object_operations
      where owner_kind='album' and owner_id=$1 and operation='delete'
        and target_scope='private' and starts_with(target_key, $2)`,
    [slug, prefix],
  );
  return rows.map((row) => row.target_key.slice(prefix.length).replace(/\.jpg$/, ""));
}

export async function readPostgresAlbum(slug: string): Promise<Album | null> {
  const rows = await query<AlbumRow>(`${SELECT_ALBUMS} where a.slug = $1 order by p.position`, [
    slug,
  ]);
  return albumsFromRows(rows)[0] ?? null;
}

export async function listPostgresAlbums(): Promise<Album[]> {
  const rows = await query<AlbumRow>(`${SELECT_ALBUMS} order by a.slug, p.position`);
  return albumsFromRows(rows);
}

/**
 * Runs the object writes with a signal that aborts at the deadline, when the operation is
 * cancelled, or when the connection drops and Postgres frees the album lock it was holding.
 */
async function storeUnderAlbumLock(
  client: PoolClient,
  storeObjects: () => Promise<void>,
): Promise<void> {
  const connection = new AbortController();
  const onError = (error: Error) => connection.abort(error);
  client.on("error", onError);
  const operation = currentOperationSignal();
  const signal = AbortSignal.any([
    ...(operation ? [operation] : []),
    connection.signal,
    AbortSignal.timeout(ALBUM_STORE_TIMEOUT_MS),
  ]);
  try {
    await withOperationSignal(signal, storeObjects);
  } finally {
    // A dropped connection can report more than one error, so a dead client keeps its listener.
    if (!connection.signal.aborted) client.off("error", onError);
  }
}

/** Published, non-empty albums with only their cover photo loaded. */
export async function listPostgresAlbumSummaries(): Promise<AlbumSummary[]> {
  const rows = await query<AlbumRow & { photo_count: number }>(
    `select ${ALBUM_COLUMNS}, counts.photo_count
       from gallery_albums a
       join (select album_slug, count(*)::integer as photo_count
               from gallery_album_photos group by album_slug) counts on counts.album_slug = a.slug
       left join gallery_album_photos p
         on p.album_slug = a.slug and p.photo_id = a.cover_photo_id
      where a.status = 'published'
      order by a.slug`,
  );
  return rows.map((row) => ({
    slug: row.slug,
    title: row.title,
    date: row.album_date,
    photoCount: row.photo_count,
    cover: albumsFromRows([row])[0]?.photos[0],
  }));
}

export async function writePostgresAlbum(
  album: Album,
  options: {
    publicDeleteKeys?: readonly string[];
    privateDeleteKeys?: readonly string[];
    publicCopyKeys?: readonly string[];
    /** Writes this revision's new objects. Runs under the album lock, after the conflict checks. */
    storeObjects?: () => Promise<void>;
  } = {},
): Promise<Album> {
  const publicDeleteKeys = options.publicDeleteKeys ?? [];
  const privateDeleteKeys = options.privateDeleteKeys ?? [];
  const publicCopyKeys = options.publicCopyKeys ?? [];
  const referencedPublicKeys = new Set(
    album.photos.flatMap((photo) => publicPhotoKeys(album.slug, photo)),
  );
  const referencedPrivateKeys = new Set(
    album.photos.flatMap((photo) => privatePhotoKeys(album.slug, photo)),
  );
  if (
    publicDeleteKeys.some(
      (key) =>
        !key.startsWith(`albums/${album.slug}/`) ||
        (album.status === "published" && referencedPublicKeys.has(key)),
    ) ||
    privateDeleteKeys.some(
      (key) => !key.startsWith(`albums/${album.slug}/`) || referencedPrivateKeys.has(key),
    ) ||
    (album.status === "publishing"
      ? new Set(publicCopyKeys).size !== referencedPublicKeys.size ||
        publicCopyKeys.some((key) => !referencedPublicKeys.has(key)) ||
        publicDeleteKeys.length > 0
      : publicCopyKeys.length > 0)
  )
    throw new Error("Invalid album deletion intent");
  const updatedAt = new Date().toISOString();
  const nextRevision = await transaction(async (client) => {
    // An object deletion holds this lock through its R2 call, so a delayed worker cannot
    // delete a newly republished public key after this revision commits.
    await client.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [
      `album:${album.slug}`,
    ]);
    const current = await client.query<{ revision: number; status: Album["status"] }>(
      "select revision,status from gallery_albums where slug = $1 for update",
      [album.slug],
    );
    const existing = current.rows[0];
    if (existing && album.revision !== existing.revision) throw new AlbumWriteConflictError();
    if (!existing && album.revision !== undefined) throw new AlbumWriteConflictError();
    if (existing?.status === "publishing" && album.status === "publishing")
      throw new AlbumWriteConflictError();
    if (referencedPrivateKeys.size > 0) {
      const pendingPrivate = await client.query(
        `select 1 from media_object_operations
          where owner_kind='album' and owner_id=$1 and operation='delete'
            and target_scope='private' and status <> 'completed'
            and target_key = any($2::text[]) limit 1`,
        [album.slug, [...referencedPrivateKeys]],
      );
      if (pendingPrivate.rows[0]) throw new AlbumWriteConflictError();
    }
    if (album.status === "published" || album.status === "publishing" || !existing) {
      const pending = await client.query(
        `select 1 from media_object_operations
          where owner_kind='album' and owner_id=$1 and operation='delete'
            and status <> 'completed' limit 1`,
        [album.slug],
      );
      if (pending.rows[0]) throw new AlbumWriteConflictError();
    }
    // A stale revision has already been refused, so this cannot overwrite another upload's photo.
    if (options.storeObjects) await storeUnderAlbumLock(client, options.storeObjects);
    let previousOperationRevision = 0;
    if (!existing) {
      const previous = await client.query<{ revision: number }>(
        `select coalesce(max(owner_revision), 0)::integer as revision
           from media_object_operations where owner_kind='album' and owner_id=$1`,
        [album.slug],
      );
      previousOperationRevision = previous.rows[0]?.revision ?? 0;
    }
    const revision = existing ? existing.revision + 1 : previousOperationRevision + 1;
    const values = [
      album.slug,
      album.title,
      album.date,
      album.description ?? null,
      album.cover || null,
      album.status ?? "published",
      updatedAt,
    ];
    const written = existing
      ? await client.query(
          `update gallery_albums
             set title = $2, album_date = $3, description = $4,
                 cover_photo_id = $5, status = $6, updated_at = $7,
                 revision = revision + 1,
                 source_manifest_key = null, source_manifest_sha256 = null
           where slug = $1 and revision = $8`,
          [...values, existing.revision],
        )
      : await client.query(
          `insert into gallery_albums
             (slug, title, album_date, description, cover_photo_id, status, updated_at, revision)
           values ($1,$2,$3,$4,$5,$6,$7,$8)
           on conflict (slug) do nothing`,
          [...values, revision],
        );
    if (written.rowCount !== 1) throw new AlbumWriteConflictError();
    await client.query("delete from gallery_album_photos where album_slug = $1", [album.slug]);
    await client.query(
      `insert into gallery_album_photos
         (album_slug, photo_id, position, width, height, version, widths,
          placeholder, title, alt, caption, size_bytes, taken_at, focal_point, auto_focal)
       select $1, photo_id, position, width, height, version, widths,
              placeholder, title, alt, caption, size_bytes, taken_at, focal_point, auto_focal
         from jsonb_to_recordset($2::jsonb) as p(
           photo_id text, position integer, width integer, height integer, version text,
           widths integer[], placeholder jsonb, title text, alt text, caption text,
           size_bytes bigint, taken_at text, focal_point text, auto_focal jsonb
         )`,
      [
        album.slug,
        JSON.stringify(
          album.photos.map((photo, position) => ({
            photo_id: photo.id,
            position,
            width: photo.width,
            height: photo.height,
            version: photo.version,
            widths: photo.widths,
            placeholder: photo.placeholder,
            title: photo.title,
            alt: photo.alt,
            caption: photo.caption,
            size_bytes: photo.size,
            taken_at: photo.takenAt,
            focal_point: photo.focalPoint,
            auto_focal: photo.autoFocal,
          })),
        ),
      ],
    );
    for (const key of new Set(publicDeleteKeys))
      await enqueueMediaObjectOperation(client, {
        ownerKind: "album",
        ownerId: album.slug,
        ownerRevision: revision,
        operation: "delete",
        targetScope: "public",
        targetKey: key,
      });
    for (const key of new Set(privateDeleteKeys))
      await enqueueMediaObjectOperation(client, {
        ownerKind: "album",
        ownerId: album.slug,
        ownerRevision: revision,
        operation: "delete",
        targetScope: "private",
        targetKey: key,
      });
    for (const key of new Set(publicCopyKeys)) {
      const metadata = publicObjectMetadata(key);
      await enqueueMediaObjectOperation(client, {
        ownerKind: "album",
        ownerId: album.slug,
        ownerRevision: revision,
        operation: "copy",
        sourceScope: "private",
        sourceKey: key,
        targetScope: "public",
        targetKey: key,
        contentType: metadata.contentType,
        cacheControl: metadata.cacheControl,
      });
    }
    return revision;
  });
  return { ...album, updatedAt, revision: nextRevision };
}

export async function deletePostgresAlbum(
  slug: string,
  options: {
    expectedRevision: number;
    publicDeleteKeys: readonly string[];
    privateDeleteKeys: readonly string[];
  },
): Promise<void> {
  if (
    !Number.isInteger(options.expectedRevision) ||
    options.expectedRevision < 1 ||
    options.publicDeleteKeys.some((key) => !key.startsWith(`albums/${slug}/`)) ||
    options.privateDeleteKeys.some(
      (key) => !key.startsWith(`albums/${slug}/`) && key !== `albums/_manifests/${slug}.json`,
    )
  )
    throw new Error("Invalid album deletion intent");
  await transaction(async (client) => {
    await client.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`album:${slug}`]);
    const current = await client.query<{ revision: number }>(
      "select revision from gallery_albums where slug=$1 for update",
      [slug],
    );
    if (current.rows[0]?.revision !== options.expectedRevision) throw new AlbumWriteConflictError();
    await client.query("delete from gallery_albums where slug = $1", [slug]);
    const ownerRevision = options.expectedRevision + 1;
    for (const key of new Set(options.publicDeleteKeys))
      await enqueueMediaObjectOperation(client, {
        ownerKind: "album",
        ownerId: slug,
        ownerRevision,
        operation: "delete",
        targetScope: "public",
        targetKey: key,
      });
    for (const key of new Set(options.privateDeleteKeys))
      await enqueueMediaObjectOperation(client, {
        ownerKind: "album",
        ownerId: slug,
        ownerRevision,
        operation: "delete",
        targetScope: "private",
        targetKey: key,
      });
  });
}

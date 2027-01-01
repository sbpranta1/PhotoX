import { sql } from 'drizzle-orm'
import {
  bigint, bigserial, boolean, date, doublePrecision, index, integer, jsonb, pgTable, primaryKey,
  real, text, timestamp, uniqueIndex, uuid, type AnyPgColumn,
} from 'drizzle-orm/pg-core'

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
const updatedAt = () => timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull(), // always stored lower-case
  name: text('name').notNull(),
  passwordHash: text('password_hash'),
  role: text('role', { enum: ['admin', 'user'] }).notNull().default('user'),
  isOwner: boolean('is_owner').notNull().default(false),
  status: text('status', { enum: ['active', 'disabled'] }).notNull().default('active'),
  quotaBytes: bigint('quota_bytes', { mode: 'number' }),
  mfaEnabled: boolean('mfa_enabled').notNull().default(false),
  mfaSecret: text('mfa_secret'), // encrypted with the vault secrets key
  googleSub: text('google_sub'),
  mustChangePassword: boolean('must_change_password').notNull().default(false),
  /** PIN for the Locked folder (argon2 hash). */
  lockedPinHash: text('locked_pin_hash'),
  lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
  /** Tamper seal over the sign-in columns (lib/integrity.ts). */
  integrity: text('integrity'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  uniqueIndex('users_email_uq').on(t.email),
  uniqueIndex('users_google_sub_uq').on(t.googleSub),
])

export const sessions = pgTable('sessions', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull(),
  deviceName: text('device_name'),
  userAgent: text('user_agent'),
  ip: text('ip'),
  createdAt: createdAt(),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  /** The Locked folder is open on this device until this time. */
  lockedUntil: timestamp('locked_until', { withTimezone: true }),
  seal: text('seal'),
}, (t) => [uniqueIndex('sessions_token_uq').on(t.tokenHash), index('sessions_user_idx').on(t.userId)])

export const recoveryCodes = pgTable('recovery_codes', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  codeHash: text('code_hash').notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
}, (t) => [index('recovery_codes_user_idx').on(t.userId)])

export const apiKeys = pgTable('api_keys', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  prefix: text('prefix').notNull(),
  keyHash: text('key_hash').notNull(),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  seal: text('seal'),
  createdAt: createdAt(),
}, (t) => [uniqueIndex('api_keys_hash_uq').on(t.keyHash)])

/**
 * Passkeys (WebAuthn credentials). The public key is not a secret, so it is stored as it comes
 * from the authenticator; `counter` is the authenticator's signature counter and only ever grows.
 */
export const passkeys = pgTable('passkeys', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  /** Base64URL credential ID as the browser reports it. */
  credentialId: text('credential_id').notNull(),
  /** Base64URL COSE public key. */
  publicKey: text('public_key').notNull(),
  counter: bigint('counter', { mode: 'number' }).notNull().default(0),
  /** How the authenticator can be reached, e.g. internal, hybrid, usb (comma separated). */
  transports: text('transports'),
  deviceName: text('device_name').notNull(),
  /** Multi-device credential that the provider syncs (iCloud Keychain, Google Password Manager). */
  backedUp: boolean('backed_up').notNull().default(false),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  seal: text('seal'),
  createdAt: createdAt(),
}, (t) => [uniqueIndex('passkeys_credential_uq').on(t.credentialId), index('passkeys_user_idx').on(t.userId)])
export type Passkey = typeof passkeys.$inferSelect

export const invites = pgTable('invites', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email'),
  role: text('role', { enum: ['admin', 'user'] }).notNull().default('user'),
  tokenHash: text('token_hash').notNull(),
  createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
  usedById: uuid('used_by_id').references(() => users.id, { onDelete: 'set null' }),
  usedAt: timestamp('used_at', { withTimezone: true }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  seal: text('seal'),
  createdAt: createdAt(),
}, (t) => [uniqueIndex('invites_token_uq').on(t.tokenHash)])

export const settings = pgTable('settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedAt: updatedAt(),
})

export const storageLocations = pgTable('storage_locations', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  path: text('path').notNull(),
  isDefault: boolean('is_default').notNull().default(false),
  createdAt: createdAt(),
}, (t) => [uniqueIndex('storage_locations_path_uq').on(t.path)])

export const assets = pgTable('assets', {
  id: uuid('id').primaryKey().defaultRandom(),
  ownerId: uuid('owner_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  type: text('type', { enum: ['image', 'video'] }).notNull(),
  status: text('status', { enum: ['processing', 'ready', 'failed'] }).notNull().default('processing'),
  originalFilename: text('original_filename').notNull(),
  mimeType: text('mime_type').notNull(),
  sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
  checksum: text('checksum').notNull(), // sha1 hex of original bytes
  storageLocationId: uuid('storage_location_id').notNull().references(() => storageLocations.id),
  originalPath: text('original_path').notNull(), // relative to storage location
  thumbPath: text('thumb_path'),
  previewPath: text('preview_path'),
  width: integer('width'),
  height: integer('height'),
  durationMs: integer('duration_ms'),
  /** Local wall-clock time the photo was taken (no time zone), used for grouping and display. */
  takenAt: timestamp('taken_at', { mode: 'string' }).notNull(),
  tzOffsetMin: integer('tz_offset_min'),
  latitude: doublePrecision('latitude'),
  longitude: doublePrecision('longitude'),
  cameraMake: text('camera_make'),
  cameraModel: text('camera_model'),
  lensModel: text('lens_model'),
  fNumber: real('f_number'),
  exposureTime: text('exposure_time'),
  iso: integer('iso'),
  focalLength: real('focal_length'),
  thumbhash: text('thumbhash'),
  /** 64-bit difference hash (16 hex chars) for near-duplicate detection. */
  phash: text('phash'),
  /** Browser-friendly MP4 rendition of a video (relative to storage location). */
  encodedVideoPath: text('encoded_video_path'),
  /** Short silent low-res MP4 that autoplays in the grid (media/clip.ts). '' = could not be made. */
  clipPath: text('clip_path'),
  city: text('city'),
  state: text('state'),
  country: text('country'),
  exif: jsonb('exif'),
  description: text('description'),
  isFavorite: boolean('is_favorite').notNull().default(false),
  isArchived: boolean('is_archived').notNull().default(false),
  /** In the Locked folder: hidden everywhere else and only shown after the PIN is entered. */
  isLocked: boolean('is_locked').notNull().default(false),
  /** Live Photo: on the still, the id of its motion half (the short video that plays on press and hold). */
  livePhotoVideoId: uuid('live_photo_video_id').references((): AnyPgColumn => assets.id, { onDelete: 'set null' }),
  /** Live Photo: this row is the motion half of a still, so it is never listed as an item of its own. */
  isLiveMotion: boolean('is_live_motion').notNull().default(false),
  /** Apple ContentIdentifier shared by the two halves of a Live Photo. */
  livePhotoCid: text('live_photo_cid'),
  /** Non-destructive edits (see media/edits.ts). The original file is never changed. */
  edits: jsonb('edits'),
  editedAt: timestamp('edited_at', { withTimezone: true }),
  /** Rendered edited thumbnail/preview (own files, never shared between rows). */
  editedThumbPath: text('edited_thumb_path'),
  editedPreviewPath: text('edited_preview_path'),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  uniqueIndex('assets_owner_checksum_uq').on(t.ownerId, t.checksum),
  // Identical files are stored once; several rows may point at the same original.
  index('assets_checksum_idx').on(t.checksum),
  index('assets_original_path_idx').on(t.storageLocationId, t.originalPath),
  index('assets_thumb_path_idx').on(t.thumbPath),
  index('assets_preview_path_idx').on(t.previewPath),
  index('assets_encoded_path_idx').on(t.encodedVideoPath),
  index('assets_clip_path_idx').on(t.clipPath),
  index('assets_owner_taken_idx').on(t.ownerId, t.takenAt),
  index('assets_location_idx').on(t.storageLocationId),
  index('assets_deleted_idx').on(t.deletedAt).where(sql`deleted_at is not null`),
  index('assets_owner_place_idx').on(t.ownerId, t.country, t.city),
  index('assets_owner_cid_idx').on(t.ownerId, t.livePhotoCid),
  index('assets_live_video_idx').on(t.livePhotoVideoId),
])

export const albums = pgTable('albums', {
  id: uuid('id').primaryKey().defaultRandom(),
  ownerId: uuid('owner_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  description: text('description'),
  coverAssetId: uuid('cover_asset_id').references(() => assets.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index('albums_owner_idx').on(t.ownerId)])

export const albumAssets = pgTable('album_assets', {
  albumId: uuid('album_id').notNull().references(() => albums.id, { onDelete: 'cascade' }),
  assetId: uuid('asset_id').notNull().references(() => assets.id, { onDelete: 'cascade' }),
  addedAt: timestamp('added_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.albumId, t.assetId] }), index('album_assets_asset_idx').on(t.assetId)])

export const albumMembers = pgTable('album_members', {
  albumId: uuid('album_id').notNull().references(() => albums.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  role: text('role', { enum: ['viewer', 'contributor'] }).notNull().default('viewer'),
  addedAt: timestamp('added_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.albumId, t.userId] }), index('album_members_user_idx').on(t.userId)])

export const sharedLinks = pgTable('shared_links', {
  id: uuid('id').primaryKey().defaultRandom(),
  ownerId: uuid('owner_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull(),
  /** Token encrypted with the vault secrets key so the owner can copy the link again later. */
  tokenEnc: text('token_enc').notNull(),
  type: text('type', { enum: ['album', 'assets'] }).notNull(),
  albumId: uuid('album_id').references(() => albums.id, { onDelete: 'cascade' }),
  title: text('title'),
  description: text('description'),
  passwordHash: text('password_hash'),
  allowDownload: boolean('allow_download').notNull().default(true),
  showMetadata: boolean('show_metadata').notNull().default(false),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  viewCount: integer('view_count').notNull().default(0),
  lastViewedAt: timestamp('last_viewed_at', { withTimezone: true }),
  seal: text('seal'),
  createdAt: createdAt(),
}, (t) => [uniqueIndex('shared_links_token_uq').on(t.tokenHash), index('shared_links_owner_idx').on(t.ownerId)])

export const sharedLinkAssets = pgTable('shared_link_assets', {
  linkId: uuid('link_id').notNull().references(() => sharedLinks.id, { onDelete: 'cascade' }),
  assetId: uuid('asset_id').notNull().references(() => assets.id, { onDelete: 'cascade' }),
}, (t) => [primaryKey({ columns: [t.linkId, t.assetId] }), index('shared_link_assets_asset_idx').on(t.assetId)])

/** Comments and hearts in an album, optionally about one photo in it. */
export const albumActivity = pgTable('album_activity', {
  id: uuid('id').primaryKey().defaultRandom(),
  albumId: uuid('album_id').notNull().references(() => albums.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  assetId: uuid('asset_id').references(() => assets.id, { onDelete: 'cascade' }),
  kind: text('kind', { enum: ['comment', 'like'] }).notNull(),
  body: text('body'),
  createdAt: createdAt(),
}, (t) => [
  index('album_activity_album_idx').on(t.albumId, t.createdAt),
  // One heart per person per album (asset_id null) or per photo.
  uniqueIndex('album_activity_like_uq').on(t.albumId, t.userId, sql`coalesce(${t.assetId}, '00000000-0000-0000-0000-000000000000'::uuid)`).where(sql`kind = 'like'`),
])

/** Duo: two people who see each other's photos. Pending until the invited person accepts. */
export const duos = pgTable('duos', {
  id: uuid('id').primaryKey().defaultRandom(),
  status: text('status', { enum: ['pending', 'active'] }).notNull().default('pending'),
  invitedById: uuid('invited_by_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  createdAt: createdAt(),
  acceptedAt: timestamp('accepted_at', { withTimezone: true }),
})

/** One row per person in a Duo. The unique user_id means one Duo (or invite) per person. */
export const duoMembers = pgTable('duo_members', {
  duoId: uuid('duo_id').notNull().references(() => duos.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  /** What this person shares: photos taken on or after this day (null = everything). */
  shareSince: date('share_since', { mode: 'string' }),
  /** Keep a copy of everything the partner shares in this person's own library (no extra disk space). */
  autoSave: boolean('auto_save').notNull().default(false),
}, (t) => [primaryKey({ columns: [t.duoId, t.userId] }), uniqueIndex('duo_members_user_uq').on(t.userId)])

/** Groups of look-alike photos the user marked as "not duplicates". */
export const duplicateDismissals = pgTable('duplicate_dismissals', {
  ownerId: uuid('owner_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  groupKey: text('group_key').notNull(),
  createdAt: createdAt(),
}, (t) => [primaryKey({ columns: [t.ownerId, t.groupKey] })])

/**
 * People found by face grouping (opt-in, see media/faces). One row per person per owner: the feature
 * never mixes two libraries, so a face of yours can only ever join a person of yours.
 */
export const people = pgTable('people', {
  id: uuid('id').primaryKey().defaultRandom(),
  ownerId: uuid('owner_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  /** Null until someone types one ("Add a name"). */
  name: text('name'),
  /** Hidden people keep their faces but are left out of the People row and grid. */
  isHidden: boolean('is_hidden').notNull().default(false),
  /** The face shown as the round cover thumbnail (defaults to the best-scoring one). */
  coverFaceId: uuid('cover_face_id'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  index('people_owner_idx').on(t.ownerId),
  index('people_owner_name_idx').on(t.ownerId, t.name),
])
export type Person = typeof people.$inferSelect

/**
 * One detected face. `embedding` is the 128-number SFace descriptor, encrypted at rest with the vault
 * "faces" key (biometric data never sits in the database in the clear); the box is stored normalised
 * 0..1 so it survives re-processing at another size.
 */
export const faces = pgTable('faces', {
  id: uuid('id').primaryKey().defaultRandom(),
  assetId: uuid('asset_id').notNull().references(() => assets.id, { onDelete: 'cascade' }),
  /** Denormalised from the asset so people queries stay owner-scoped without a join. */
  ownerId: uuid('owner_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  personId: uuid('person_id').references(() => people.id, { onDelete: 'set null' }),
  /** True when a human put this face where it is: clustering must never move it again. */
  isConfirmed: boolean('is_confirmed').notNull().default(false),
  x: real('x').notNull(), y: real('y').notNull(), w: real('w').notNull(), h: real('h').notNull(),
  score: real('score').notNull(),
  /** The five landmarks (right eye, left eye, nose, right mouth, left mouth) normalised 0..1. */
  landmarks: jsonb('landmarks').notNull(),
  embedding: text('embedding').notNull(),
  /** Square aligned crop (relative to the asset's storage location), encrypted like every other derivative. */
  thumbPath: text('thumb_path'),
  createdAt: createdAt(),
}, (t) => [
  index('faces_asset_idx').on(t.assetId),
  index('faces_person_idx').on(t.personId),
  index('faces_owner_idx').on(t.ownerId),
  index('faces_thumb_path_idx').on(t.thumbPath),
])
export type Face = typeof faces.$inferSelect

/**
 * "This is not them": a face the user took out of a person. Remembered so neither auto-assign nor a
 * later re-clustering run can put it back, while the face stays free to join somebody else.
 */
export const faceRejections = pgTable('face_rejections', {
  faceId: uuid('face_id').notNull().references(() => faces.id, { onDelete: 'cascade' }),
  personId: uuid('person_id').notNull().references(() => people.id, { onDelete: 'cascade' }),
  createdAt: createdAt(),
}, (t) => [primaryKey({ columns: [t.faceId, t.personId] }), index('face_rejections_person_idx').on(t.personId)])

export const jobs = pgTable('jobs', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  type: text('type').notNull(),
  payload: jsonb('payload').notNull().default({}),
  status: text('status', { enum: ['queued', 'running', 'done', 'failed'] }).notNull().default('queued'),
  priority: integer('priority').notNull().default(0),
  attempts: integer('attempts').notNull().default(0),
  maxAttempts: integer('max_attempts').notNull().default(3),
  progress: jsonb('progress'),
  error: text('error'),
  runAt: timestamp('run_at', { withTimezone: true }).notNull().defaultNow(),
  startedAt: timestamp('started_at', { withTimezone: true }),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [index('jobs_pick_idx').on(t.status, t.priority, t.runAt), index('jobs_type_idx').on(t.type, t.status)])

export const auditLog = pgTable('audit_log', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
  action: text('action').notNull(),
  targetType: text('target_type'),
  targetId: text('target_id'),
  details: jsonb('details'),
  ip: text('ip'),
  createdAt: createdAt(),
}, (t) => [index('audit_created_idx').on(t.createdAt)])

export const backupRuns = pgTable('backup_runs', {
  id: uuid('id').primaryKey().defaultRandom(),
  trigger: text('trigger', { enum: ['manual', 'schedule'] }).notNull(),
  status: text('status', { enum: ['running', 'success', 'failed'] }).notNull().default('running'),
  summary: jsonb('summary'),
  log: text('log'),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
})

export type User = typeof users.$inferSelect
export type Asset = typeof assets.$inferSelect
export type StorageLocation = typeof storageLocations.$inferSelect
export type SharedLink = typeof sharedLinks.$inferSelect

/** Resumable uploads in progress (big videos over a flaky connection). The staging file is already encrypted. */
export const uploadSessions = pgTable('upload_sessions', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  filename: text('filename').notNull(),
  sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
  modifiedMs: bigint('modified_ms', { mode: 'number' }),
  tzOffsetMin: integer('tz_offset_min'),
  storageLocationId: uuid('storage_location_id').notNull().references(() => storageLocations.id),
  stagingPath: text('staging_path').notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index('upload_sessions_user_idx').on(t.userId)])
export type UploadSession = typeof uploadSessions.$inferSelect

/**
 * One run of "import my old library" (Google Takeout, an Apple data copy, or any folder/zip of media).
 * Counters and `phase` are written as the runner goes so the progress bar can follow it live; `archives`
 * and `cursor` are the checkpoint that lets a restarted server pick the run up where it stopped.
 * Not sealed: nothing here decides who may sign in or what they may see (as with upload_sessions).
 */
export const importSessions = pgTable('import_sessions', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  source: text('source', { enum: ['google', 'apple', 'generic'] }).notNull(),
  status: text('status', { enum: ['uploading', 'ready', 'indexing', 'importing', 'done', 'failed', 'cancelled'] }).notNull().default('uploading'),
  /** The uploaded parts (or server-folder files): { name, size, path, done }. */
  archives: jsonb('archives').notNull().default([]),
  /** Where the runner is now, so progress reads like a sentence: "Importing IMG_0042.HEIC". */
  phase: text('phase'),
  currentFile: text('current_file'),
  total: integer('total').notNull().default(0),
  imported: integer('imported').notNull().default(0),
  duplicates: integer('duplicates').notNull().default(0),
  skipped: integer('skipped').notNull().default(0),
  failed: integer('failed').notNull().default(0),
  bytesDone: bigint('bytes_done', { mode: 'number' }).notNull().default(0),
  bytesTotal: bigint('bytes_total', { mode: 'number' }).notNull().default(0),
  /** First few hundred problems: { file, reason }. Capped so one broken archive can't fill the database. */
  issues: jsonb('issues').notNull().default([]),
  issuesTruncated: integer('issues_truncated').notNull().default(0),
  /** Resume point inside the current archive (index in archives, entry name last finished). */
  cursor: jsonb('cursor'),
  /** Index built in the indexing phase: sidecars and album membership, keyed by media file name. */
  index: jsonb('index'),
  error: text('error'),
  startedAt: timestamp('started_at', { withTimezone: true }),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index('import_sessions_user_idx').on(t.userId, t.createdAt)])
export type ImportSession = typeof importSessions.$inferSelect

/**
 * Smart search: one CLIP vector per photo or video (from its preview), so a search for "beach" or
 * "screenshot" can find pictures by what is in them, and look-alike photos can be grouped. The vector
 * (512 numbers quantised to bytes) is encrypted at rest with the vault "smart" key, like face descriptors.
 * Rows go with their asset; anything moved to the Locked folder has its row removed.
 */
export const assetEmbeddings = pgTable('asset_embeddings', {
  assetId: uuid('asset_id').primaryKey().references(() => assets.id, { onDelete: 'cascade' }),
  /** Denormalised from the asset, so a search scores only the libraries the person can see. */
  ownerId: uuid('owner_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  /** Which model made it (media/smart/models.ts MODEL_ID): a model change re-indexes instead of mixing spaces. */
  model: text('model').notNull(),
  vector: text('vector').notNull(),
  createdAt: createdAt(),
}, (t) => [index('asset_embeddings_owner_idx').on(t.ownerId)])
export type AssetEmbedding = typeof assetEmbeddings.$inferSelect

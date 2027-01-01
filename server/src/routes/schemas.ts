import { z } from '@hono/zod-openapi'
import type { Asset } from '../db/schema'
import { editedSize, EditsSchema, type Edits } from '../media/edits'

export const ErrorSchema = z.object({
  error: z.object({ code: z.string(), message: z.string(), details: z.any().optional() }),
}).openapi('Error')

export const OkSchema = z.object({ ok: z.boolean() }).openapi('Ok')

export const json = <T extends z.ZodType>(schema: T, description = 'OK') => ({ description, content: { 'application/json': { schema } } })
export const body = <T extends z.ZodType>(schema: T) => ({ required: true, content: { 'application/json': { schema } } })
export const errors = {
  400: json(ErrorSchema, 'Bad request'),
  401: json(ErrorSchema, 'Not signed in'),
  403: json(ErrorSchema, 'Forbidden'),
  404: json(ErrorSchema, 'Not found'),
} as const
export const secured: Record<string, string[]>[] = [{ bearer: [] }, { cookie: [] }, { apiKey: [] }]

export const IdParam = z.object({ id: z.string().uuid().openapi({ param: { name: 'id', in: 'path' } }) })

export const UserSchema = z.object({
  id: z.string().uuid(),
  email: z.string(),
  name: z.string(),
  role: z.enum(['admin', 'user']),
  isOwner: z.boolean(),
  status: z.enum(['active', 'disabled']),
  quotaBytes: z.number().nullable(),
  mfaEnabled: z.boolean(),
  hasPassword: z.boolean(),
  googleLinked: z.boolean(),
  mustChangePassword: z.boolean(),
  createdAt: z.string(),
  lastLoginAt: z.string().nullable(),
}).openapi('User')

export const SessionResponse = z.object({ token: z.string(), user: UserSchema }).openapi('SessionResponse')

export const AssetSchema = z.object({
  id: z.string().uuid(),
  ownerId: z.string().uuid(),
  type: z.enum(['image', 'video']),
  status: z.enum(['processing', 'ready', 'failed']),
  originalFilename: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number(),
  width: z.number().nullable(),
  height: z.number().nullable(),
  durationMs: z.number().nullable(),
  takenAt: z.string().openapi({ description: 'Local wall-clock time, ISO 8601 without zone', example: '2024-07-14T18:22:05' }),
  tzOffsetMin: z.number().nullable(),
  latitude: z.number().nullable(),
  longitude: z.number().nullable(),
  city: z.string().nullable(),
  state: z.string().nullable(),
  country: z.string().nullable(),
  cameraMake: z.string().nullable(),
  cameraModel: z.string().nullable(),
  lensModel: z.string().nullable(),
  fNumber: z.number().nullable(),
  exposureTime: z.string().nullable(),
  iso: z.number().nullable(),
  focalLength: z.number().nullable(),
  description: z.string().nullable(),
  thumbhash: z.string().nullable(),
  isFavorite: z.boolean(),
  isArchived: z.boolean(),
  deletedAt: z.string().nullable(),
  createdAt: z.string(),
  hasEncodedVideo: z.boolean().openapi({ description: 'A browser-friendly MP4 rendition exists (served by /assets/{id}/video)' }),
  isLocked: z.boolean().openapi({ description: 'In the Locked folder' }),
  edits: EditsSchema.nullable().openapi({ description: 'Non-destructive edits; width/height already reflect rotate and crop' }),
  editedAt: z.string().nullable().openapi({ description: 'Changes when the edited render changes (use it to refresh cached thumbnails)' }),
  originalWidth: z.number().nullable(),
  originalHeight: z.number().nullable(),
  livePhotoVideoId: z.string().uuid().nullable().openapi({ description: 'Live Photo: the id of the motion half; play it with /assets/{livePhotoVideoId}/video' }),
  hasClip: z.boolean().optional().openapi({ description: 'A preview clip for autoplay exists (/assets/{id}/clip). Missing from servers before v0.9.' }),
}).openapi('Asset')

export const isoLocal = (s: string) => s.replace(' ', 'T').slice(0, 19)

/** Frame rate from ffprobe's avg_frame_rate ("120/1", "30000/1001") or a plain number; null when unknown. */
export function parseFps(v: unknown): number | null {
  const m = typeof v === 'number' ? [String(v), String(v), '1'] : typeof v === 'string' ? /^(\d+(?:\.\d+)?)(?:\/(\d+))?$/.exec(v.trim()) : null
  if (!m) return null
  const f = Number(m[1]) / Number(m[2] ?? 1)
  return Number.isFinite(f) && f > 0 && f <= 1000 ? Math.round(f * 100) / 100 : null
}

export function assetDto(a: Asset): z.infer<typeof AssetSchema> {
  const size = editedSize(a.width, a.height, a.edits)
  return {
    id: a.id, ownerId: a.ownerId, type: a.type, status: a.status, originalFilename: a.originalFilename, mimeType: a.mimeType,
    sizeBytes: Number(a.sizeBytes), width: size.width, height: size.height, originalWidth: a.width, originalHeight: a.height,
    isLocked: a.isLocked, edits: (a.edits as Edits | null) ?? null, editedAt: a.editedAt?.toISOString() ?? null, durationMs: a.durationMs, takenAt: isoLocal(a.takenAt),
    tzOffsetMin: a.tzOffsetMin, latitude: a.latitude, longitude: a.longitude,
    city: a.city, state: a.state, country: a.country, cameraMake: a.cameraMake, cameraModel: a.cameraModel,
    lensModel: a.lensModel, fNumber: a.fNumber, exposureTime: a.exposureTime, iso: a.iso, focalLength: a.focalLength,
    description: a.description, thumbhash: a.thumbhash, isFavorite: a.isFavorite, isArchived: a.isArchived,
    deletedAt: a.deletedAt?.toISOString() ?? null, createdAt: a.createdAt.toISOString(),
    hasEncodedVideo: !!a.encodedVideoPath, livePhotoVideoId: a.livePhotoVideoId, hasClip: !!a.clipPath,
  }
}

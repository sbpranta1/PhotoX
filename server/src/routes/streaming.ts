/**
 * Route helpers for watching videos, shared by the signed-in (/assets/{id}/...) and public-link
 * (/shared/{token}/assets/{id}/...) endpoints. See media/stream.ts for how conversion works.
 */
import { randomBytes } from 'node:crypto'
import { z } from '@hono/zod-openapi'
import type { Asset } from '../db/schema'
import type { Ctx } from '../lib/context'
import { fail } from '../lib/errors'
import { storedExists } from '../lib/stored'
import { absPath, getLocation } from '../lib/storage'
import { masterPlaylist, playbackInfo, segment, StreamError, variantPlaylist } from '../media/stream'

const Quality = z.object({
  id: z.string().openapi({ description: 'Quality id used in stream URLs, the height of the shorter side ("720")' }),
  width: z.number(), height: z.number(), bitrate: z.number().openapi({ description: 'Video bits per second' }),
})

export const PlaybackSchema = z.object({
  policy: z.enum(['disabled', 'required', 'optimal', 'all']).openapi({ description: 'Admin setting for when to convert' }),
  preferStream: z.boolean().openapi({ description: 'Play the converted stream even if the original would play (admin chose "every video", or "too large" and it is)' }),
  original: z.object({
    mime: z.string().openapi({ description: 'Container type to test with canPlayType / MediaSource' }),
    codecs: z.string().nullable().openapi({ description: 'RFC 6381 codecs ("avc1.640028,mp4a.40.2"), null if unknown' }),
    width: z.number(), height: z.number(), durationSec: z.number(), bitrate: z.number().openapi({ description: 'Bits per second of the whole file' }),
    hdr: z.boolean(),
    compatible: z.boolean().openapi({ description: 'Every browser and phone can play the original as it is. When false, still ask the device: many play HEVC or 10-bit video.' }),
    reason: z.string().nullable().openapi({ description: 'Why it may not play everywhere' }),
  }),
  stream: z.object({
    available: z.boolean().openapi({ description: 'The server can convert this video while it plays' }),
    qualities: z.array(Quality),
  }),
  urls: z.object({
    original: z.string().openapi({ description: 'Plays the file as stored (supports Range)' }),
    hls: z.string().nullable().openapi({ description: 'HLS master playlist, converted on the fly' }),
  }),
}).openapi('Playback')

export const playlistResponse = { 200: { description: 'HLS playlist', content: { 'application/vnd.apple.mpegurl': { schema: z.string() } } } }
export const segmentResponse = { 200: { description: 'MPEG-TS segment', content: { 'video/mp2t': { schema: z.string().openapi({ format: 'binary' }) } } } }

export const StreamParams = z.object({
  q: z.string().regex(/^\d{3,4}$/).openapi({ description: 'Quality id from /playback' }),
  file: z.string().regex(/^(index\.m3u8|\d{1,6}\.ts)$/).openapi({ description: '"index.m3u8" for the playlist, "{n}.ts" for segment n' }),
})

export const StreamQuery = z.object({
  v: z.string().regex(/^[0-9a-f]{16}$/).optional().openapi({ description: 'Player id the master playlist puts in its links; keeps each viewer\'s conversion separate' }),
})
/** Links from an older playlist have no id: they share one session, as before. */
const viewerOf = (v: string | undefined) => v ?? '0000000000000000'

const notVideo = (a: Asset) => { if (a.type !== 'video') fail(400, 'NOT_A_VIDEO', 'This item is a photo') }

function streamFail(e: unknown): never {
  if (e instanceof StreamError) fail(e.status, e.status === 503 ? 'STREAM_BUSY' : e.status === 404 ? 'STREAM_NOT_FOUND' : 'STREAM_FAILED', e.message)
  throw e
}

/** `base` is the URL of the asset without a trailing slash, like "/api/assets/{id}". */
export async function playbackJson(c: Ctx, a: Asset, base: string) {
  notVideo(a)
  const info = await playbackInfo(a)
  // A copy made by an older version still plays everywhere, so the original URL (which serves it) is fine.
  if (a.encodedVideoPath && (await storedExists(absPath(await getLocation(a.storageLocationId), a.encodedVideoPath)))) {
    info.original = { ...info.original, mime: 'video/mp4', codecs: null, hdr: false, compatible: true, reason: null }
  }
  return c.json({ ...info, urls: { original: `${base}/video`, hls: info.stream.available ? `${base}/stream/master.m3u8` : null } }, 200)
}

const m3u8 = (text: string) => new Response(text, { headers: { 'content-type': 'application/vnd.apple.mpegurl', 'cache-control': 'no-store' } })

export async function masterResponse(a: Asset) {
  notVideo(a)
  try { return m3u8(await masterPlaylist(a, randomBytes(8).toString('hex'))) } catch (e) { streamFail(e) }
}

export async function streamFileResponse(a: Asset, q: string, file: string, v?: string) {
  notVideo(a)
  const viewer = viewerOf(v)
  try {
    if (file === 'index.m3u8') return m3u8(await variantPlaylist(a, q, viewer))
    const path = await segment(a, q, Number(file.slice(0, -3)), viewer)
    // Read it now: an old segment may be cleaned up while a slow client is still downloading.
    // If it went in between (a seek far away, or the admin changed settings), the player simply asks again.
    const buf = await Bun.file(path).arrayBuffer().catch(() => { throw new StreamError(503, 'The video is still being converted. Try again in a moment.') })
    return new Response(buf, { headers: { 'content-type': 'video/mp2t', 'content-length': String(buf.byteLength), 'cache-control': 'private, max-age=600' } })
  } catch (e) { streamFail(e) }
}

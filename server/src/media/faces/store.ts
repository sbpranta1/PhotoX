/**
 * Where a face lives on disk and in the database.
 *
 * A descriptor identifies a person the way a fingerprint does, so it is treated like one: encrypted at
 * rest with its own vault subkey ("faces"), decrypted into memory only while matching, and gone for good
 * when the vault is sealed or an admin deletes the face data. The aligned crop shown as a cover
 * thumbnail is a derivative of the photo, so it is written through the same encrypted-file layer as
 * every other thumbnail.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import sharp from 'sharp'
import { subkey } from '../../lib/vault'
import { absPath, getLocation } from '../../lib/storage'
import { readStored, storedExists, writeStored } from '../../lib/stored'
import { ALIGNED_SIZE } from './align'

const PREFIX = 'fe:v1:'

/** 128 float32s -> `fe:v1:<iv>.<tag>.<ciphertext>` (base64url), AES-256-GCM under the vault faces key. */
export function sealEmbedding(v: Float32Array): string {
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', subkey('faces'), iv)
  const ct = Buffer.concat([c.update(Buffer.from(v.buffer, v.byteOffset, v.byteLength)), c.final()])
  return `${PREFIX}${iv.toString('base64url')}.${c.getAuthTag().toString('base64url')}.${ct.toString('base64url')}`
}

export function openEmbedding(value: string): Float32Array {
  if (!value.startsWith(PREFIX)) throw new Error('Not a sealed face descriptor')
  const [iv, tag, ct] = value.slice(PREFIX.length).split('.').map((p) => Buffer.from(p, 'base64url'))
  const d = createDecipheriv('aes-256-gcm', subkey('faces'), iv!)
  d.setAuthTag(tag!)
  const plain = Buffer.concat([d.update(ct!), d.final()])
  return new Float32Array(plain.buffer, plain.byteOffset, plain.byteLength / 4)
}

/** Face crops live beside the other derivatives, in their own folder so they are easy to wipe. */
export const faceThumbPath = (ownerId: string, faceId: string) => `thumbs/${ownerId}/faces/${faceId.slice(0, 2)}/${faceId}.webp`

/** Write the aligned 112x112 crop as an encrypted WebP. */
export async function writeFaceThumb(locationId: string, rel: string, aligned: Uint8Array) {
  const webp = await sharp(Buffer.from(aligned), { raw: { width: ALIGNED_SIZE, height: ALIGNED_SIZE, channels: 3 } })
    .webp({ quality: 82 }).toBuffer()
  const loc = await getLocation(locationId)
  await writeStored(absPath(loc, rel), webp)
}

export async function readFaceThumb(locationId: string, rel: string): Promise<Buffer | null> {
  const loc = await getLocation(locationId)
  const abs = absPath(loc, rel)
  if (!(await storedExists(abs))) return null
  return readStored(abs, 4 * 1024 * 1024)
}

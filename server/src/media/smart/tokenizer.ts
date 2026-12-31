/**
 * The CLIP text tokenizer (byte-level BPE), so a search like "dog on the beach" becomes the 77 token ids
 * the text model was trained on. A straight port of OpenAI's simple_tokenizer.py, which is also what the
 * Hugging Face CLIPTokenizer does: lower-case, collapse whitespace, split with CLIP's pattern, map every
 * byte to a printable character, then merge pairs in the order merges.txt lists them.
 *
 * vocab.json and merges.txt ship with the model (media/smart/models.ts) and are checked against their
 * SHA-256 like the ONNX files.
 */

export const CONTEXT = 77
export const SOT = 49406
export const EOT = 49407

/** GPT-2's byte -> printable character table (so BPE never sees a space or a control byte). */
function bytesToUnicode(): string[] {
  const bs: number[] = []
  for (let i = 33; i <= 126; i++) bs.push(i)
  for (let i = 161; i <= 172; i++) bs.push(i)
  for (let i = 174; i <= 255; i++) bs.push(i)
  const cs = [...bs]
  let n = 0
  for (let b = 0; b < 256; b++) {
    if (!bs.includes(b)) { bs.push(b); cs.push(256 + n); n++ }
  }
  const out = new Array<string>(256)
  bs.forEach((b, i) => { out[b] = String.fromCodePoint(cs[i]!) })
  return out
}

const PATTERN = /<\|startoftext\|>|<\|endoftext\|>|'s|'t|'re|'ve|'m|'ll|'d|\p{L}+|\p{N}|[^\s\p{L}\p{N}]+/giu

/** CLIP's basic_clean + whitespace_clean, without ftfy (search boxes do not produce mojibake). */
export function cleanText(text: string): string {
  return text
    .replace(/&(amp|lt|gt|quot|#39);/g, (_m, e: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" } as Record<string, string>)[e]!)
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

export class ClipTokenizer {
  private readonly ranks = new Map<string, number>()
  private readonly cache = new Map<string, string[]>()
  private readonly byteChar = bytesToUnicode()
  private readonly encoder = new TextEncoder()

  constructor(private readonly vocab: Record<string, number>, merges: string) {
    const lines = merges.split('\n')
    let rank = 0
    for (const line of lines) {
      if (!line || line.startsWith('#version')) continue
      const parts = line.split(' ')
      if (parts.length !== 2) continue
      this.ranks.set(line, rank++)
    }
  }

  /** Byte-pair merge one pre-split word; the last symbol carries the end-of-word marker. */
  private bpe(token: string): string[] {
    const hit = this.cache.get(token)
    if (hit) return hit
    const chars = [...token]
    let word = [...chars.slice(0, -1), chars[chars.length - 1]! + '</w>']
    while (word.length > 1) {
      let best = -1, bestRank = Infinity
      for (let i = 0; i < word.length - 1; i++) {
        const r = this.ranks.get(`${word[i]} ${word[i + 1]}`)
        if (r !== undefined && r < bestRank) { bestRank = r; best = i }
      }
      if (best < 0) break
      const a = word[best]!, b = word[best + 1]!
      // Merge every occurrence of this pair, left to right, as the reference implementation does.
      const next: string[] = []
      for (let i = 0; i < word.length;) {
        if (i < word.length - 1 && word[i] === a && word[i + 1] === b) { next.push(a + b); i += 2 }
        else { next.push(word[i]!); i++ }
      }
      word = next
    }
    if (this.cache.size < 10_000) this.cache.set(token, word)
    return word
  }

  /** Token ids of the text without start/end markers. */
  encode(text: string): number[] {
    const ids: number[] = []
    for (const m of cleanText(text).matchAll(PATTERN)) {
      const mapped = [...this.encoder.encode(m[0])].map((b) => this.byteChar[b]!).join('')
      for (const piece of this.bpe(mapped)) {
        const id = this.vocab[piece]
        if (id !== undefined) ids.push(id)
      }
    }
    return ids
  }

  /** The model input: start marker, up to 75 tokens, end marker, padded with the end marker to 77. */
  tokenize(text: string): { ids: number[]; length: number } {
    const body = this.encode(text).slice(0, CONTEXT - 2)
    const ids = [SOT, ...body, EOT]
    const length = ids.length
    while (ids.length < CONTEXT) ids.push(EOT)
    return { ids, length }
  }
}

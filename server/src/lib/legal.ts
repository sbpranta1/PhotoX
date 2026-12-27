/**
 * Privacy Policy and Terms of Service. The text lives in shared/legal.json (one source for the server pages,
 * the web app's links and the copy bundled in the mobile app, which must work before it knows a server).
 * Pages are plain server-rendered HTML with no script, so app-store reviewers and crawlers can read them
 * without signing in or running JavaScript.
 */
import { join } from 'node:path'
import { getSettings } from './settings'
import { isUnlocked } from './vault'

export type Block = { p: string } | { ul: string[] }
export type LegalDoc = { title: string; summary: string[]; sections: { id: string; heading: string; blocks: Block[] }[] }
export type LegalFile = {
  version: number
  effective: string
  publisher: { name: string; contact: string }
  docs: { privacy: LegalDoc; terms: LegalDoc }
}
export type LegalKind = keyof LegalFile['docs']

const FILE = join(import.meta.dir, '..', '..', '..', 'shared', 'legal.json')
let cached: LegalFile | null = null
export async function legalFile(): Promise<LegalFile> {
  return (cached ??= (await Bun.file(FILE).json()) as LegalFile)
}

export const GENERIC_OPERATOR = 'the owner of this server'
export const GENERIC_CONTACT = 'ask the owner of this server directly'
export const GENERIC_PUBLISHER_CONTACT = 'the contact listed on the app store page'

export type LegalValues = { operator: string; contact: string; publisher: string; publisherContact: string }

/** The operator's name and contact as the admin set them (null when unset or while the server is locked). */
export async function operatorInfo(): Promise<{ operator: string | null; contact: string | null }> {
  if (!isUnlocked()) return { operator: null, contact: null }
  try {
    const { legal } = await getSettings()
    return { operator: legal.operatorName.trim() || null, contact: legal.contactEmail.trim() || null }
  } catch {
    return { operator: null, contact: null }
  }
}

export function legalValues(file: LegalFile, info: { operator: string | null; contact: string | null }): LegalValues {
  return {
    operator: info.operator ?? GENERIC_OPERATOR,
    contact: info.contact ?? GENERIC_CONTACT,
    publisher: file.publisher.name.trim() || 'the PhotoX developer',
    publisherContact: file.publisher.contact.trim() || GENERIC_PUBLISHER_CONTACT,
  }
}

/** Replace {{operator}} {{contact}} {{publisher}} {{publisherContact}}; unknown placeholders are left visible on purpose. */
export function fill(text: string, v: LegalValues): string {
  return text.replace(/\{\{(operator|contact|publisher|publisherContact)\}\}/g, (_, k: keyof LegalValues) => v[k])
}

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!)

/** Email addresses become mailto links; everything else is escaped text. */
function inline(text: string, v: LegalValues): string {
  return esc(fill(text, v)).replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, (m) => `<a href="mailto:${m}">${m}</a>`)
}

export function renderLegalPage(file: LegalFile, kind: LegalKind, v: LegalValues): string {
  const doc = file.docs[kind]
  const other: LegalKind = kind === 'privacy' ? 'terms' : 'privacy'
  const date = new Date(file.effective + 'T00:00:00Z').toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' })
  const blocks = (b: Block) => ('p' in b ? `<p>${inline(b.p, v)}</p>` : `<ul>${b.ul.map((li) => `<li>${inline(li, v)}</li>`).join('')}</ul>`)
  const toc = doc.sections.map((s, i) => `<li><a href="#${esc(s.id)}">${i + 1}. ${esc(s.heading)}</a></li>`).join('')
  const body = doc.sections.map((s, i) => `<section id="${esc(s.id)}"><h2>${i + 1}. ${esc(s.heading)}</h2>${s.blocks.map(blocks).join('')}</section>`).join('')
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark"><title>${esc(doc.title)} - PhotoX</title>
<style>
:root{--fg:#1f2328;--muted:#59636e;--bg:#fff;--card:#f6f8fa;--line:#d1d9e0;--link:#0b57d0}
@media (prefers-color-scheme:dark){:root{--fg:#e6e8eb;--muted:#9aa4ae;--bg:#0f1115;--card:#171a20;--line:#2a2f37;--link:#8ab4f8}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.65 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:46rem;margin:0 auto;padding:2.5rem 1.25rem 4rem}
header a.brand{color:var(--fg);text-decoration:none;font-weight:600;font-size:1.05rem}
h1{font-size:2rem;line-height:1.2;margin:1.5rem 0 .25rem}.meta{color:var(--muted);margin:0 0 1.5rem}
.summary{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:1rem 1.25rem;margin:0 0 1.75rem}
.summary strong{display:block;margin-bottom:.25rem}.summary ul{margin:.25rem 0 0;padding-left:1.2rem}
nav.toc{margin:0 0 2rem}nav.toc ol{list-style:none;padding:0;margin:0;columns:2;column-gap:2rem}nav.toc li{break-inside:avoid;margin:.15rem 0}
@media (max-width:560px){nav.toc ol{columns:1}h1{font-size:1.6rem}}
h2{font-size:1.2rem;margin:2.25rem 0 .5rem;scroll-margin-top:1rem}a{color:var(--link)}li{margin:.35rem 0}
footer{margin-top:3rem;padding-top:1.25rem;border-top:1px solid var(--line);color:var(--muted);font-size:.9rem}
</style></head>
<body><main>
<header><a class="brand" href="/">PhotoX</a></header>
<h1>${esc(doc.title)}</h1>
<p class="meta">Effective ${esc(date)}</p>
<div class="summary"><strong>In short</strong><ul>${doc.summary.map((s) => `<li>${inline(s, v)}</li>`).join('')}</ul></div>
<nav class="toc" aria-label="Contents"><ol>${toc}</ol></nav>
${body}
<footer><a href="/${other}">${esc(file.docs[other].title)}</a> &middot; <a href="/">Back to PhotoX</a></footer>
</main></body></html>
`
}

/** The page sets its own policy: no script at all, only inline styles. */
export const LEGAL_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

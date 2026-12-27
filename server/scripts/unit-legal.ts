// Unit tests for the Privacy Policy / Terms text and pages. Run: bun scripts/unit-legal.ts
import { fill, GENERIC_CONTACT, GENERIC_OPERATOR, legalFile, legalValues, renderLegalPage, type LegalDoc } from '../src/lib/legal'

let pass = 0, failN = 0
const t = (name: string, ok: boolean, info?: unknown) => {
  if (ok) pass++; else failN++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && info !== undefined ? `  -> ${typeof info === 'string' ? info : JSON.stringify(info)}` : ''}`)
}

const file = await legalFile()
const texts = (d: LegalDoc) => [d.title, ...d.summary, ...d.sections.flatMap((s) => [s.heading, ...s.blocks.flatMap((b) => ('p' in b ? [b.p] : b.ul))])]
const all = (d: LegalDoc) => texts(d).join('\n').toLowerCase()

// --- Shape of shared/legal.json
t('effective date is YYYY-MM-DD', /^\d{4}-\d{2}-\d{2}$/.test(file.effective), file.effective)
t('version is a positive integer', Number.isInteger(file.version) && file.version > 0)
for (const kind of ['privacy', 'terms'] as const) {
  const d = file.docs[kind]
  const ids = d.sections.map((s) => s.id)
  t(`${kind}: section ids are unique`, new Set(ids).size === ids.length, ids)
  t(`${kind}: every section has text`, d.sections.every((s) => s.heading && s.blocks.length && s.blocks.every((b) => ('p' in b ? b.p.trim() : b.ul.length && b.ul.every((x) => x.trim())))))
  const unknown = texts(d).join(' ').match(/\{\{(?!operator\}\}|contact\}\}|publisher\}\}|publisherContact\}\})[^}]*\}\}/g)
  t(`${kind}: only known placeholders`, !unknown, unknown)
  t(`${kind}: no line breaks inside a paragraph`, texts(d).every((x) => !x.includes('\n')))
}

// --- What Google Play and the App Store look for in a privacy policy
const p = all(file.docs.privacy)
for (const [topic, re] of [
  ['who is responsible / contact', /contact/], ['what data is collected', /what is stored/], ['how it is used', /how the data is used/],
  ['who it is shared with', /when data leaves the server/], ['security practices', /encrypt/], ['retention', /how long data is kept/],
  ['account deletion in the app', /delete account/], ['children', /children under 13/], ['biometric data stays on the device', /biometric data never leaves the phone/],
  ['face data disclosure', /face data/], ['no sale / no ads', /no ads/], ['no tracking across apps', /does not track you across other apps/],
] as const) t(`privacy covers: ${topic}`, re.test(p))
const tm = all(file.docs.terms)
for (const [topic, re] of [
  ['acceptable use', /acceptable use/], ['csam is banned and reported', /child sexual abuse material/], ['reporting abuse', /to report content/],
  ['user keeps ownership', /keep all ownership/], ['apple minimum eula terms', /third-party beneficiaries/], ['apple no support obligation', /no obligation to provide\s+maintenance or support/],
  ['ending your account', /delete your account/],
] as const) t(`terms covers: ${topic}`, re.test(tm))

// --- Filling in who runs the server
const generic = legalValues(file, { operator: null, contact: null })
t('no operator set -> generic wording', generic.operator === GENERIC_OPERATOR && generic.contact === GENERIC_CONTACT)
const set = legalValues(file, { operator: 'The Smith family', contact: 'privacy@smith.example' })
t('fill replaces every placeholder', fill('{{operator}} / {{contact}} / {{publisher}} / {{publisherContact}}', set) === `The Smith family / privacy@smith.example / ${set.publisher} / ${set.publisherContact}`)
t('fill leaves unknown placeholders visible', fill('{{nope}}', set) === '{{nope}}')
for (const kind of ['privacy', 'terms'] as const) {
  const html = renderLegalPage(file, kind, set)
  t(`${kind}: page has no {{ left`, !html.includes('{{'))
  t(`${kind}: page has no script`, !/<script/i.test(html))
  t(`${kind}: operator name shown`, html.includes('The Smith family'))
  t(`${kind}: contact becomes a mailto link`, html.includes('<a href="mailto:privacy@smith.example">privacy@smith.example</a>'))
  t(`${kind}: links to the other document`, html.includes(kind === 'privacy' ? 'href="/terms"' : 'href="/privacy"'))
}
const evil = renderLegalPage(file, 'privacy', legalValues(file, { operator: '<script>alert(1)</script><img src=x onerror=1>', contact: '"><b>x</b>' }))
t('operator name is escaped', !evil.includes('<script>alert') && !evil.includes('<img src=x') && evil.includes('&lt;script&gt;'))
t('contact is escaped', !evil.includes('<b>x</b>'))
const gen = renderLegalPage(file, 'privacy', generic)
t('generic page reads naturally', gen.includes('for this server, that is the owner of this server') && !gen.includes('null'))

console.log(`\n${pass} passed, ${failN} failed`)
if (failN) process.exit(1)

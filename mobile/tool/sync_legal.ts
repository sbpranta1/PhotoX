// Copies shared/legal.json into the app bundle, so the Privacy Policy and Terms read the same in the
// app as on the server even with no network.
//   bun mobile/tool/sync_legal.ts            writes mobile/assets/legal.json
//   bun mobile/tool/sync_legal.ts --check    fails when the copy is out of date (for CI)
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'

const root = join(import.meta.dir, '..', '..')
const src = join(root, 'shared', 'legal.json')
const dest = join(root, 'mobile', 'assets', 'legal.json')
const check = process.argv.includes('--check')

// Re-serialised rather than copied byte for byte, so a formatting change on either side is not a diff.
const text = `${JSON.stringify(JSON.parse(readFileSync(src, 'utf8')), null, 2)}\n`

if (check) {
  const current = existsSync(dest) ? readFileSync(dest, 'utf8') : ''
  if (current !== text) {
    console.error('mobile/assets/legal.json is out of date. Run: bun mobile/tool/sync_legal.ts')
    process.exit(1)
  }
  console.log('legal.json is up to date')
} else {
  mkdirSync(dirname(dest), { recursive: true })
  writeFileSync(dest, text)
  console.log(`Wrote ${dest}`)
}

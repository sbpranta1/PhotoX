// Writes the OpenAPI spec without starting the server. The web and Flutter clients are generated from this file.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createApp, openApiInfo } from '../src/app'

// Read straight off the app: /api/openapi.json itself is for signed-in admins only.
const spec = createApp().getOpenAPI31Document(openApiInfo) as any
const out = join(import.meta.dir, '../../openapi')
mkdirSync(out, { recursive: true })
writeFileSync(join(out, 'openapi.json'), JSON.stringify(spec, null, 2))
console.log(`Wrote ${Object.keys(spec.paths).length} paths to openapi/openapi.json`)

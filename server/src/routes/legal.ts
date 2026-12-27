import { createRoute, z } from '@hono/zod-openapi'
import { router } from '../lib/router'
import { legalFile, legalValues, LEGAL_CSP, operatorInfo, renderLegalPage, type LegalKind } from '../lib/legal'
import { json } from './schemas'

export const legalRoutes = router()

const LegalInfo = z.object({
  version: z.number().int(),
  effective: z.string().openapi({ description: 'Effective date of the current Privacy Policy and Terms (YYYY-MM-DD)' }),
  operator: z.string().nullable().openapi({ description: 'Who runs this server, as the admin entered it; null = use generic wording' }),
  contact: z.string().nullable().openapi({ description: 'The operator contact email for privacy requests; null when not set' }),
  publisher: z.string(),
  publisherContact: z.string().nullable(),
  privacyUrl: z.string(),
  termsUrl: z.string(),
}).openapi('LegalInfo')

legalRoutes.openapi(createRoute({
  method: 'get', path: '/legal', tags: ['Server'], summary: 'Who runs this server, for the Privacy Policy and Terms (public)',
  responses: { 200: json(LegalInfo) },
}), async (c) => {
  const file = await legalFile()
  const info = await operatorInfo()
  return c.json({
    version: file.version, effective: file.effective, ...info,
    publisher: file.publisher.name.trim() || 'the PhotoX developer', publisherContact: file.publisher.contact.trim() || null,
    privacyUrl: '/privacy', termsUrl: '/terms',
  }, 200)
})

/** GET /privacy and GET /terms: public, script-free pages (mounted outside /api in app.ts). */
export async function legalPage(kind: LegalKind): Promise<Response> {
  const file = await legalFile()
  const html = renderLegalPage(file, kind, legalValues(file, await operatorInfo()))
  return new Response(html, {
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', 'content-security-policy': LEGAL_CSP },
  })
}

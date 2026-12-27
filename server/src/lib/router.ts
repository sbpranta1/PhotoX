import { OpenAPIHono } from '@hono/zod-openapi'
import type { AppEnv } from './context'

/** All routers share one validation-error format: { error: { code: 'VALIDATION', message, details } }. */
export const router = () => new OpenAPIHono<AppEnv>({
  defaultHook: (result, c) => {
    if (!result.success) {
      const issues = result.error.issues
      const first = issues[0]
      const message = first ? `${first.path.join('.') || 'request'}: ${first.message}` : 'Invalid request'
      return c.json({ error: { code: 'VALIDATION', message, details: issues } }, 400)
    }
  },
})

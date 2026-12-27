import { db, schema } from '../db'
import { clientIp, type Ctx } from './context'

export async function audit(
  c: Ctx | null,
  action: string,
  opts: { userId?: string | null; targetType?: string; targetId?: string; details?: Record<string, unknown> } = {},
) {
  try {
    await db.insert(schema.auditLog).values({
      userId: opts.userId !== undefined ? opts.userId : (c?.get('user')?.id ?? null),
      action,
      targetType: opts.targetType,
      targetId: opts.targetId,
      details: opts.details,
      ip: c ? clientIp(c) : null,
    })
  } catch (e) {
    console.error('audit log write failed', e)
  }
}

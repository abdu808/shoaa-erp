import { orgsRepo } from '../repos/organizations.js'
import { requireAuth, requireSuperAdmin } from '../auth.js'

export default async function orgsRoutes(app) {
  // Any signed-in user can read organizations (matches old Firestore rules)
  app.get('/', { preHandler: requireAuth }, async () => orgsRepo.list())

  app.get('/:id', { preHandler: requireAuth }, async (req, reply) => {
    const org = await orgsRepo.findById(req.params.id)
    if (!org) return reply.code(404).send({ error: 'غير موجود' })
    const invoiceStartLocked = (await orgsRepo.issuedTaxCount(org.id)) > 0
    return { ...org, invoiceStartLocked }
  })

  // Only superadmin can write
  app.post('/', { preHandler: requireSuperAdmin }, async (req) =>
    orgsRepo.create(sanitize(req.body)))

  app.put('/:id', { preHandler: requireSuperAdmin }, async (req, reply) => {
    const org = await orgsRepo.findById(req.params.id)
    if (!org) return reply.code(404).send({ error: 'غير موجود' })
    const data = sanitize(req.body)
    // The numbering sequence only reads invoiceStart for the very first tax
    // invoice. Accepting a later change would save a number that is never
    // used, so refuse it out loud instead of silently ignoring it.
    if (data.invoiceStart !== undefined && data.invoiceStart !== org.invoiceStart) {
      if ((await orgsRepo.issuedTaxCount(org.id)) > 0) {
        return reply.code(400).send({
          error: 'لا يمكن تغيير رقم بداية الفواتير بعد إصدار أول فاتورة لهذه المؤسسة',
        })
      }
    }
    return orgsRepo.update(org.id, data)
  })

  app.delete('/:id', { preHandler: requireSuperAdmin }, async (req, reply) => {
    const org = await orgsRepo.findById(req.params.id)
    if (!org) return reply.code(404).send({ error: 'غير موجود' })
    const invoices = await orgsRepo.invoiceCount(org.id)
    if (invoices > 0) {
      return reply.code(409).send({
        error: `لا يمكن حذف مؤسسة لها مستندات (${invoices}). الفواتير الصادرة سجل نظامي يجب أن يبقى.`,
      })
    }
    await orgsRepo.removeWithDependents(org.id)
    return { ok: true }
  })
}

function sanitize(b = {}) {
  const allowed = [
    'name', 'nameEn', 'taxNumber', 'commercialReg', 'licenseNumber', 'address',
    'phone', 'email', 'iban', 'invoicePrefix', 'invoiceStart', 'oosStart', 'logo', 'active',
  ]
  const out = {}
  for (const k of allowed) if (b[k] !== undefined) out[k] = b[k]
  if (out.invoiceStart !== undefined) out.invoiceStart = Math.max(1, parseInt(out.invoiceStart, 10) || 1)
  if (out.oosStart !== undefined) out.oosStart = Math.min(99999, Math.max(1, parseInt(out.oosStart, 10) || 1))
  return out
}

import { invoicesRepo } from '../repos/invoices.js'
import { orgsRepo } from '../repos/organizations.js'
import { requireAuth, scopeOrgId, assertOwns, isSuper } from '../auth.js'
import { computeTotals } from '../totals.js'

const DOC_TYPES = new Set(['tax', 'internal', 'credit', 'debit', 'oos'])
const DEFAULT_OOS_REASON = 'معاملة بين الجهة ومنشأة تابعة لها تحت رقم ضريبي واحد، وهي خارج نطاق ضريبة القيمة المضافة'
const oosReason = (docType, text) =>
  docType === 'oos' ? (String(text || '').trim().slice(0, 300) || DEFAULT_OOS_REASON) : null
const cleanDocType = (t) => (DOC_TYPES.has(t) ? t : 'tax')
const cleanDate = (d) => (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null)

const PAY_METHODS = new Set(['نقدًا', 'تحويل بنكي', 'شبكة', 'شيك'])

// Optional payment day (YYYY-MM-DD). Empty => now. Never in the future.
function paymentDate(input) {
  if (input === undefined || input === null || input === '') return { at: null }
  const day = cleanDate(input)
  if (!day) return { error: 'تاريخ غير صالح' }
  const today = riyadhDay(new Date())
  if (day > today) return { error: 'تاريخ الدفعة لا يمكن أن يكون في المستقبل' }
  if (day === today) return { at: null }
  return { at: new Date(`${day}T12:00:00+03:00`).toISOString() }
}

// Calendar day in Riyadh (UTC+3, no DST) for a Date
const riyadhDay = (d) => new Date(d.getTime() + 3 * 3600 * 1000).toISOString().slice(0, 10)

// A system admin may issue a document with an earlier issue date, e.g. to
// enter invoices from a previous system. Returns { at } (a Date, or null to
// use "now") or { error }. Rules: never in the future, and never earlier than
// the newest live document of the same type, so dates follow the numbering.
async function resolveIssueDate(req, { orgId, docType, exceptId }) {
  const day = cleanDate(req.body?.issueDate)
  const today = riyadhDay(new Date())
  if (!day || day === today) return { at: null }
  if (!isSuper(req)) return { error: 'تحديد تاريخ الإصدار متاح لمدير النظام فقط' }
  if (day > today) return { error: 'تاريخ الإصدار لا يمكن أن يكون في المستقبل' }
  const latest = await invoicesRepo.latestIssuedAt(orgId, docType, exceptId)
  if (latest && day < riyadhDay(latest)) {
    return { error: `تاريخ الإصدار يسبق آخر مستند صادر من النوع نفسه (${riyadhDay(latest)})` }
  }
  return { at: new Date(`${day}T12:00:00+03:00`), day }
}

export default async function invoicesRoutes(app) {
  app.addHook('preHandler', requireAuth)

  app.get('/', async (req) => {
    const limit = Math.min(parseInt(req.query.limit, 10) || 200, 1000)
    return invoicesRepo.list({ orgId: scopeOrgId(req), limit })
  })

  app.get('/:id', async (req, reply) => {
    const inv = await invoicesRepo.findById(req.params.id)
    if (!inv) return reply.code(404).send({ error: 'غير موجود' })
    if (!assertOwns(req, reply, inv.orgId)) return
    return inv
  })

  // Create with atomic, gap-free numbering (transaction in the repo)
  app.post('/', async (req, reply) => {
    const p = req.body || {}
    const orgId = isSuper(req) ? p.orgId : req.user.orgId
    if (!orgId) return reply.code(400).send({ error: 'المؤسسة مطلوبة' })
    const org = await orgsRepo.findById(orgId)
    if (!org) return reply.code(400).send({ error: 'مؤسسة غير صالحة' })

    const actor = { uid: req.user.id, name: req.user.name, email: req.user.email }
    const now = new Date().toISOString()
    const docType = cleanDocType(p.docType)
    // Money is recomputed here; the figures sent by the browser are ignored.
    const money = computeTotals({ ...p, docType })
    const wantsPaid = p.status === 'paid' && docType !== 'internal'
    const status = p.status === 'draft' ? 'draft' : wantsPaid ? 'paid' : 'issued'
    let issue = { at: null }
    if (status !== 'draft') {
      issue = await resolveIssueDate(req, { orgId, docType })
      if (issue.error) return reply.code(400).send({ error: issue.error })
    }
    // The audit trail keeps the real time of entry next to the chosen date.
    const audit = [{
      action: 'created', by: actor.email, at: now,
      ...(issue.at ? { issueDate: issue.day } : {}),
    }]
    // "Paid on issue" must leave a payment behind, or the balance and the
    // status would disagree.
    const payments = wantsPaid && money.total > 0
      ? [{ amount: money.total, method: 'نقدًا', note: 'مدفوعة عند الإصدار', date: now, by: actor.email }]
      : []
    if (payments.length) audit.push({ action: 'payment', by: actor.email, at: now })
    const payload = {
      orgId,
      orgName: p.orgName ?? org.name,
      docType,
      refInvoice: p.refInvoice ?? null,
      invoiceType: p.invoiceType ?? null,
      orgData: p.orgData ?? {},
      clientId: p.clientId ?? null,
      clientName: p.clientName ?? null,
      clientData: p.clientData ?? {},
      ...money,
      notes: p.notes ?? null,
      supplyDate: cleanDate(p.supplyDate),
      oosReason: oosReason(docType, p.oosReason),
      status,
      payments,
      createdBy: actor,
      audit,
      ...(issue.at ? { createdAt: issue.at } : {}),
    }
    return invoicesRepo.createWithNumber({ org, payload })
  })

  // Edit draft only
  app.put('/:id/draft', async (req, reply) => {
    const inv = await invoicesRepo.findById(req.params.id)
    if (!inv) return reply.code(404).send({ error: 'غير موجود' })
    if (!assertOwns(req, reply, inv.orgId)) return
    if (inv.status !== 'draft')
      return reply.code(400).send({ error: 'لا يمكن تعديل مستند صادر' })
    const p = req.body || {}
    const docType = cleanDocType(p.docType ?? inv.docType)
    const money = computeTotals({ ...p, docType })
    const issuing = p.status && p.status !== 'draft'
    const now = new Date().toISOString()
    const audit = [...(inv.audit || []), {
      action: issuing ? 'issued' : 'edited', by: req.user.email, at: now,
    }]
    const data = {
      docType,
      refInvoice: p.refInvoice ?? null,
      invoiceType: p.invoiceType ?? null,
      clientId: p.clientId ?? null,
      clientName: p.clientName ?? null,
      clientData: p.clientData ?? {},
      ...money,
      notes: p.notes ?? null,
      supplyDate: cleanDate(p.supplyDate),
      oosReason: oosReason(docType, p.oosReason),
      status: 'draft',
      audit,
    }
    if (!issuing) return invoicesRepo.update(inv.id, data)

    const org = await orgsRepo.findById(inv.orgId)
    if (!org) return reply.code(400).send({ error: 'مؤسسة غير صالحة' })
    const issue = await resolveIssueDate(req, { orgId: inv.orgId, docType, exceptId: inv.id })
    if (issue.error) return reply.code(400).send({ error: issue.error })
    if (issue.at) {
      data.createdAt = issue.at
      audit[audit.length - 1].issueDate = issue.day
    }
    const wantsPaid = p.status === 'paid' && docType !== 'internal'
    data.status = wantsPaid ? 'paid' : 'issued'
    if (wantsPaid && money.total > 0) {
      data.payments = [{
        amount: money.total, method: 'نقدًا', note: 'مدفوعة عند الإصدار',
        date: now, by: req.user.email,
      }]
      data.audit = [...audit, { action: 'payment', by: req.user.email, at: now }]
    }
    // Refresh the seller snapshot: the org may have changed since the draft.
    if (p.orgData) data.orgData = p.orgData
    return invoicesRepo.issueDraft({ org, id: inv.id, data })
  })

  // Cancel keeps the record and its number (an issued tax document is never
  // deleted). Drafts are not documents yet: delete them instead.
  app.post('/:id/cancel', async (req, reply) => {
    const inv = await invoicesRepo.findById(req.params.id)
    if (!inv) return reply.code(404).send({ error: 'غير موجود' })
    if (!assertOwns(req, reply, inv.orgId)) return
    if (inv.status === 'draft')
      return reply.code(400).send({ error: 'المسودة تُحذف ولا تُلغى' })
    if (inv.status === 'cancelled') return inv
    const audit = [...(inv.audit || []), {
      action: 'cancelled', by: req.user.email, at: new Date().toISOString(),
    }]
    return invoicesRepo.update(inv.id, { status: 'cancelled', audit })
  })

  // Record a (partial) payment. Body: { amount, method?, note? }.
  // Omitting amount => pay the full remaining balance.
  app.post('/:id/payments', async (req, reply) => {
    const inv = await invoicesRepo.findById(req.params.id)
    if (!inv) return reply.code(404).send({ error: 'غير موجود' })
    if (!assertOwns(req, reply, inv.orgId)) return
    if (inv.status === 'cancelled' || inv.status === 'draft')
      return reply.code(400).send({ error: 'لا يمكن تسجيل دفعة على مستند مسودة/ملغى' })
    const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100
    const paidSoFar = round2((inv.payments || []).reduce((s, p) => s + (+p.amount || 0), 0))
    const balance = round2(inv.total - paidSoFar)
    let amount = req.body?.amount != null ? round2(req.body.amount) : balance
    if (!(amount > 0)) return reply.code(400).send({ error: 'مبلغ غير صالح' })
    if (amount > balance) return reply.code(400).send({ error: `المبلغ يتجاوز الرصيد المتبقي (${balance})` })
    const when = paymentDate(req.body?.date)
    if (when.error) return reply.code(400).send({ error: when.error })
    const now = new Date().toISOString()
    const payment = {
      amount,
      method: PAY_METHODS.has(req.body?.method) ? req.body.method : 'نقدًا',
      note: String(req.body?.note || '').slice(0, 200),
      date: when.at || now,       // the day the money moved
      recordedAt: now,            // when it was entered here
      by: req.user.email,
    }
    return invoicesRepo.recordPayment(inv.id, payment, req.user.email)
  })

  // Correct a payment's date, method or note (system admin only). The amount
  // is never editable; the change is written to the audit trail.
  app.put('/:id/payments/:index', async (req, reply) => {
    if (!isSuper(req)) return reply.code(403).send({ error: 'تصحيح الدفعات متاح لمدير النظام فقط' })
    const inv = await invoicesRepo.findById(req.params.id)
    if (!inv) return reply.code(404).send({ error: 'غير موجود' })
    const index = Number(req.params.index)
    if (!Number.isInteger(index) || !(inv.payments || [])[index])
      return reply.code(404).send({ error: 'الدفعة غير موجودة' })
    const changes = {}
    if (req.body?.date !== undefined) {
      const when = paymentDate(req.body.date)
      if (when.error) return reply.code(400).send({ error: when.error })
      if (!when.at) return reply.code(400).send({ error: 'تاريخ غير صالح' })
      changes.date = when.at
    }
    if (req.body?.method !== undefined) {
      if (!PAY_METHODS.has(req.body.method)) return reply.code(400).send({ error: 'طريقة دفع غير معروفة' })
      changes.method = req.body.method
    }
    if (req.body?.note !== undefined) changes.note = String(req.body.note || '').slice(0, 200)
    if (!Object.keys(changes).length) return inv
    return invoicesRepo.amendPayment(inv.id, index, changes, req.user.email)
  })

  // Backward-compatible "mark fully paid" shortcut
  app.post('/:id/pay', async (req, reply) => {
    const inv = await invoicesRepo.findById(req.params.id)
    if (!inv) return reply.code(404).send({ error: 'غير موجود' })
    if (!assertOwns(req, reply, inv.orgId)) return
    if (inv.status === 'cancelled' || inv.status === 'draft')
      return reply.code(400).send({ error: 'حالة غير صالحة' })
    const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100
    const paid = round2((inv.payments || []).reduce((s, p) => s + (+p.amount || 0), 0))
    const balance = round2(inv.total - paid)
    if (balance <= 0) return invoicesRepo.update(inv.id, { status: 'paid' })
    return invoicesRepo.recordPayment(inv.id, {
      amount: balance, method: 'نقدًا', note: 'سداد كامل',
      date: new Date().toISOString(), by: req.user.email,
    }, req.user.email)
  })

  app.delete('/:id', async (req, reply) => {
    const inv = await invoicesRepo.findById(req.params.id)
    if (!inv) return reply.code(404).send({ error: 'غير موجود' })
    if (!assertOwns(req, reply, inv.orgId)) return
    // Only drafts can be deleted. An issued document holds a number in the
    // sequence; removing it would leave a gap, so it can only be cancelled.
    if (inv.status !== 'draft')
      return reply.code(400).send({ error: 'لا يمكن حذف مستند صادر — يمكن إلغاؤه فقط' })
    await invoicesRepo.remove(req.params.id)
    return { ok: true }
  })
}

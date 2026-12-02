import { prisma } from '../db.js'

const COUNTER_MAP = {
  tax: { field: 'invoiceCount', suffix: '' },
  internal: { field: 'internalCount', suffix: '-D' },
  credit: { field: 'creditCount', suffix: '-CN' },
  debit: { field: 'debitCount', suffix: '-DN' },
  // Invoice that carries no VAT: its own sequence, so the tax-invoice
  // sequence holds tax invoices only.
  oos: { field: 'oosCount', suffix: '-NV' },
}

// In-process serialization for the numbering transaction. One Node process
// (one container) => this guarantees gap-free, dupe-free numbering with zero
// "database locked" failures under concurrency. DB-agnostic (also correct on
// PostgreSQL; the @@unique constraint remains the hard safety net).
let writeChain = Promise.resolve()
function serialize(fn) {
  const run = writeChain.then(fn, fn)
  writeChain = run.then(() => {}, () => {})
  return run
}


export const isDraftRef = (n) => typeof n === 'string' && n.startsWith('DRAFT-')
const draftRef = () =>
  `DRAFT-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`.toUpperCase()

// Next number in the org's sequence for this document type. Must run inside
// the serialized transaction.
async function nextNumber(tx, org, docType) {
  const { field, suffix } = COUNTER_MAP[docType] || COUNTER_MAP.tax
  let counter = await tx.counter.findUnique({ where: { orgId: org.id } })
  if (!counter) counter = await tx.counter.create({ data: { orgId: org.id } })
  const startNum = (docType || 'tax') === 'tax'
    ? Math.max(1, parseInt(org.invoiceStart, 10) || 1)
    : 1
  const prev = counter[field] || 0
  // The no-VAT sequence is not a tax sequence, so its floor may be raised at
  // any time: the next number is never below org.oosStart and never reuses
  // or goes back over a number already issued.
  const count = docType === 'oos'
    ? Math.max(prev + 1, parseInt(org.oosStart, 10) || 1)
    : (prev > 0 ? prev + 1 : startNum)
  const prefix = org.invoicePrefix || 'INV'
  await tx.counter.update({ where: { orgId: org.id }, data: { [field]: count } })
  return `${prefix}${suffix}-${String(count).padStart(5, '0')}`
}

export const invoicesRepo = {
  list: ({ orgId, limit = 200 } = {}) =>
    prisma.invoice.findMany({
      where: orgId ? { orgId } : undefined,
      orderBy: { createdAt: 'desc' },
      take: limit,
    }),

  findById: (id) => prisma.invoice.findUnique({ where: { id } }),

  // Issue date of the newest live document of this type (drafts and cancelled
  // ones excluded). Used to keep a chosen issue date in step with numbering.
  latestIssuedAt: async (orgId, docType, exceptId) => {
    const rows = await prisma.invoice.findMany({
      where: { orgId, docType, status: { notIn: ['draft', 'cancelled'] } },
      orderBy: { createdAt: 'desc' },
      take: 2,
    })
    const row = rows.find((r) => r.id !== exceptId)
    return row ? new Date(row.createdAt) : null
  },

  // Atomic, gap-free numbering + insert in ONE transaction.
  // DB-agnostic: uses Prisma interactive transaction (no raw SQLite).
  // UNIQUE(orgId, invoiceNumber) is the hard safety net against dupes.
  //
  // A draft does NOT take a number from the sequence: it gets a throwaway
  // DRAFT-… reference and is numbered only when it is issued (issueDraft).
  // Otherwise deleting a draft would leave a hole in the tax sequence.
  createWithNumber: async ({ org, payload }) => {
    if (payload.status === 'draft') {
      return prisma.invoice.create({
        data: { ...payload, invoiceNumber: draftRef() },
      })
    }
    return serialize(() => prisma.$transaction(async (tx) => {
      const invoiceNumber = await nextNumber(tx, org, payload.docType)
      return tx.invoice.create({ data: { ...payload, invoiceNumber } })
    }))
  },

  // Turn a draft into an issued document: assign its real number now and
  // stamp the issue time (the date printed on the invoice and in the QR).
  issueDraft: async ({ org, id, data }) =>
    serialize(() => prisma.$transaction(async (tx) => {
      const inv = await tx.invoice.findUnique({ where: { id } })
      if (!inv) throw new Error('غير موجود')
      if (inv.status !== 'draft') throw new Error('المستند ليس مسودة')
      // Drafts created before this change already hold a real number: keep it.
      const invoiceNumber = isDraftRef(inv.invoiceNumber)
        ? await nextNumber(tx, org, data.docType ?? inv.docType)
        : inv.invoiceNumber
      return tx.invoice.update({
        where: { id },
        data: { ...data, invoiceNumber, createdAt: data.createdAt || new Date() },
      })
    })),

  update: (id, data) => prisma.invoice.update({ where: { id }, data }),
  remove: (id) => prisma.invoice.delete({ where: { id } }),

  // Record a (partial) payment; recompute status atomically.
  recordPayment: (id, payment, actorEmail) =>
    serialize(() => prisma.$transaction(async (tx) => {
      const inv = await tx.invoice.findUnique({ where: { id } })
      if (!inv) throw new Error('غير موجود')
      const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100
      const payments = [...(inv.payments || []), payment]
      const paid = round2(payments.reduce((s, p) => s + (Number(p.amount) || 0), 0))
      let status = inv.status
      if (inv.status !== 'cancelled' && inv.status !== 'draft') {
        status = paid >= round2(inv.total) ? 'paid' : paid > 0 ? 'partial' : 'issued'
      }
      const audit = [...(inv.audit || []), {
        action: 'payment', by: actorEmail, at: new Date().toISOString(),
      }]
      return tx.invoice.update({
        where: { id }, data: { payments, status, audit },
      })
    })),

  // Correct the descriptive fields of a recorded payment (never its amount).
  // The previous values are kept in the audit trail.
  amendPayment: (id, index, changes, actorEmail) =>
    serialize(() => prisma.$transaction(async (tx) => {
      const inv = await tx.invoice.findUnique({ where: { id } })
      if (!inv) throw new Error('غير موجود')
      const payments = [...(inv.payments || [])]
      const before = payments[index]
      if (!before) throw new Error('الدفعة غير موجودة')
      payments[index] = { ...before, ...changes }
      const audit = [...(inv.audit || []), {
        action: 'payment_amended', by: actorEmail, at: new Date().toISOString(),
        before: { date: before.date, method: before.method, note: before.note },
        after: { date: payments[index].date, method: payments[index].method, note: payments[index].note },
      }]
      return tx.invoice.update({ where: { id }, data: { payments, audit } })
    })),
}

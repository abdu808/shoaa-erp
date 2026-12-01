import { prisma } from '../db.js'

export const orgsRepo = {
  list: () => prisma.organization.findMany({ orderBy: { createdAt: 'desc' } }),
  findById: (id) => prisma.organization.findUnique({ where: { id } }),
  create: (data) => prisma.organization.create({ data }),
  update: (id, data) => prisma.organization.update({ where: { id }, data }),

  // How many tax invoices have taken a number from this org's sequence.
  // Once > 0 the start number is locked (changing it would be ignored anyway).
  issuedTaxCount: async (id) => {
    const c = await prisma.counter.findUnique({ where: { orgId: id } })
    return c?.invoiceCount || 0
  },

  invoiceCount: (id) => prisma.invoice.count({ where: { orgId: id } }),

  // Remove an org together with what hangs off it, so nothing is orphaned.
  // Callers must first make sure the org has no invoices.
  removeWithDependents: (id) => prisma.$transaction([
    prisma.client.deleteMany({ where: { orgId: id } }),
    prisma.counter.deleteMany({ where: { orgId: id } }),
    prisma.organization.delete({ where: { id } }),
  ]),
}

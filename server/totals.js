// Server-side recomputation of invoice money fields.
// The browser sends its own figures, but a financial record must never trust
// them: every amount stored is derived here from quantity x unit price.
// Mirrors the formulas in src/pages/invoices/InvoiceForm.jsx.

const VAT_RATE = 0.15
const TAX_CATS = new Set(['standard', 'zero', 'exempt', 'oos'])
// Document types that never carry VAT
const NO_VAT_DOCS = new Set(['internal', 'oos'])

export const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100

export function computeTotals({ items = [], discount = 0, discountType = 'value', docType = 'tax' }) {
  const cleanItems = (Array.isArray(items) ? items : []).map((it) => {
    const quantity = Number(it?.quantity) || 0
    const unitPrice = round2(Number(it?.unitPrice) || 0)
    // Every line of an out-of-scope invoice is out of scope; the category is
    // not available on other documents.
    const picked = TAX_CATS.has(it?.taxCat) && it.taxCat !== 'oos' ? it.taxCat : 'standard'
    const taxCat = docType === 'oos' ? 'oos' : picked
    return {
      description: String(it?.description ?? ''),
      quantity,
      unitPrice,
      taxCat,
      total: round2(quantity * unitPrice),
    }
  })

  const subtotal = round2(cleanItems.reduce((s, it) => s + it.total, 0))
  const rawDiscount = discountType === 'percent'
    ? subtotal * ((Number(discount) || 0) / 100)
    : Number(discount) || 0
  const discountVal = round2(Math.min(Math.max(rawDiscount, 0), Math.max(subtotal, 0)))
  const standardBase = round2(cleanItems
    .filter((it) => it.taxCat === 'standard')
    .reduce((s, it) => s + it.total, 0))
  const ratio = subtotal > 0 ? discountVal / subtotal : 0
  const taxableStandard = round2(standardBase * (1 - ratio))
  const taxableBase = round2(subtotal - discountVal)
  const vat = NO_VAT_DOCS.has(docType) ? 0 : round2(taxableStandard * VAT_RATE)
  const total = round2(taxableBase + vat)

  return {
    items: cleanItems,
    subtotal,
    discount: discountVal,
    discountType: discountType === 'percent' ? 'percent' : 'value',
    taxableBase,
    vat,
    total,
  }
}

import { useAuth } from '../../contexts/AuthContext'
import { useEffect, useState, useRef } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import { api } from '../../api'
import Layout from '../../components/layout/Layout'
import { Printer, ArrowRight, CheckCircle } from 'lucide-react'
import { formatCurrency, formatNumber, formatGregorian, formatHijri, displayNumber, generateZatcaQR, amountToArabicWords } from '../../utils/zatca'
import QRCode from 'qrcode'

const statusLabels = { draft: 'مسودة', issued: 'صادرة', partial: 'مدفوعة جزئيًا', paid: 'مدفوعة', cancelled: 'ملغاة' }

export default function InvoiceDetail() {
  const { id } = useParams()
  const navigate = useNavigate()
  const [invoice, setInvoice] = useState(null)
  const [orgLogo, setOrgLogo] = useState('')
  const [orgLicense, setOrgLicense] = useState('')
  const [orgCR, setOrgCR] = useState('')
  const [qrDataUrl, setQrDataUrl] = useState('')
  const printRef = useRef()

  useEffect(() => {
    api.getInvoice(id).then(data => {
      if (data) {
        setInvoice(data)
        if (data.orgId) {
          api.getOrg(data.orgId)
            .then(o => { if (o) { setOrgLogo(o.logo || ''); setOrgLicense(o.licenseNumber || ''); setOrgCR(o.commercialReg || '') } })
            .catch(() => {})
        }
        if (data.docType !== 'internal' && data.docType !== 'oos') {
          const issuedAt = data.createdAt?.toDate
            ? data.createdAt.toDate()
            : (data.createdAt ? new Date(data.createdAt) : new Date())
          const qrValue = generateZatcaQR({
            sellerName: data.orgData?.name || '',
            taxNumber: data.orgData?.taxNumber || '',
            invoiceDate: issuedAt.toISOString(),
            totalWithVat: data.total || 0,
            vatAmount: data.vat || 0,
          })
          QRCode.toDataURL(qrValue, { width: 120 }).then(setQrDataUrl)
        }
      }
    }).catch(() => {})
  }, [id])

  const [payAmount, setPayAmount] = useState('')
  const [payMethod, setPayMethod] = useState('نقدًا')
  const [payNote, setPayNote] = useState('')
  const todayStr = () => new Date().toLocaleDateString('en-CA')
  const [payDate, setPayDate] = useState(todayStr())
  const [editPay, setEditPay] = useState(null) // { index, date, method, note }
  const { userData } = useAuth()
  const isSuper = userData?.role === 'superadmin'
  const [payBusy, setPayBusy] = useState(false)

  const refresh = async () => {
    const d = await api.getInvoice(id)
    if (d) setInvoice(d)
  }

  const markAsPaid = async () => {
    await api.markPaid(id)
    await refresh()
  }

  const submitPayment = async (e) => {
    e.preventDefault()
    setPayBusy(true)
    try {
      await api.recordPayment(id, {
        amount: Number(payAmount),
        method: payMethod,
        note: payNote,
        date: payDate,
      })
      setPayAmount(''); setPayNote(''); setPayDate(todayStr())
      await refresh()
    } catch (err) {
      alert(err.message || 'تعذّر تسجيل الدفعة')
    } finally {
      setPayBusy(false)
    }
  }

  const saveEditPay = async () => {
    setPayBusy(true)
    try {
      await api.amendPayment(id, editPay.index, {
        date: editPay.date, method: editPay.method, note: editPay.note,
      })
      setEditPay(null)
      await refresh()
    } catch (err) {
      alert(err.message || 'تعذّر تصحيح الدفعة')
    } finally {
      setPayBusy(false)
    }
  }

  const handlePrint = () => {
    const prevTitle = document.title
    const docKind = invoice?.docType === 'internal' ? 'مستند داخلي'
      : invoice?.docType === 'credit' ? 'إشعار دائن'
      : invoice?.docType === 'debit' ? 'إشعار مدين'
      : 'فاتورة'
    document.title = `${docKind} ${invoice?.invoiceNumber || ''}`.trim()
    const restore = () => {
      document.title = prevTitle
      window.removeEventListener('afterprint', restore)
    }
    window.addEventListener('afterprint', restore)
    window.print()
    setTimeout(restore, 1000)
  }

  if (!invoice) return <Layout><div className="text-center py-20 text-slate-400">جاري التحميل...</div></Layout>

  const org = invoice.orgData || {}
  const client = invoice.clientData || {}
  const isInternal = invoice.docType === 'internal'
  const isNote = invoice.docType === 'credit' || invoice.docType === 'debit'
  const isOos = invoice.docType === 'oos'
  const noVat = isInternal || isOos
  const docTitle =
    invoice.docType === 'internal' ? 'مستند داخلي'
    : invoice.docType === 'oos' ? 'فاتورة'
    : invoice.docType === 'credit' ? 'إشعار دائن ضريبي'
    : invoice.docType === 'debit' ? 'إشعار مدين ضريبي'
    : (invoice.invoiceType === 'standard' ? 'فاتورة ضريبية' : 'فاتورة ضريبية مبسطة')
  const headerColor =
    invoice.docType === 'internal' ? 'bg-amber-600'
    : invoice.docType === 'oos' ? 'bg-teal-700'
    : invoice.docType === 'credit' ? 'bg-rose-600'
    : invoice.docType === 'debit' ? 'bg-violet-600'
    : 'bg-blue-600'
  const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100
  const payments = invoice.payments || []
  const paidTotal = round2(payments.reduce((s, p) => s + (Number(p.amount) || 0), 0))
  const balance = round2((invoice.total || 0) - paidTotal)
  const canPay = !isInternal && invoice.status !== 'cancelled'
    && invoice.status !== 'draft' && balance > 0

  return (
    <Layout>
      <div className="no-print flex items-center justify-between mb-6">
        <button onClick={() => navigate('/invoices')}
          className="flex items-center gap-2 text-slate-500 hover:text-slate-700 text-sm">
          <ArrowRight size={16} /> العودة للفواتير
        </button>
        <div className="flex gap-3">
          {canPay && (
            <button onClick={markAsPaid}
              className="flex items-center gap-2 bg-green-600 hover:bg-green-700 text-white px-4 py-2 rounded-xl text-sm font-medium transition-all">
              <CheckCircle size={16} /> سداد كامل
            </button>
          )}
          <button onClick={handlePrint}
            className="flex items-center gap-2 bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-xl text-sm font-medium transition-all">
            <Printer size={16} /> طباعة
          </button>
        </div>
      </div>

      {/* Invoice Print Area */}
      <div ref={printRef} className="bg-white rounded-2xl shadow-sm border border-slate-100 p-10 max-w-3xl mx-auto print:shadow-none print:rounded-none print:border-none" id="invoice-print">
        {/* Header */}
        <div className="flex justify-between items-start gap-6 mb-8 pb-6 border-b-2 border-slate-100 print:mb-4 print:pb-3">
          <div className="flex items-start gap-4 min-w-0">
            {orgLogo && (
              <img src={orgLogo} alt="شعار" className="h-28 w-28 shrink-0 object-contain" />
            )}
            <div className="min-w-0">
              <h1 className="text-2xl font-bold text-slate-800 leading-snug print:text-xl">{org.name}</h1>
              {org.nameEn && <p className="text-slate-500 text-sm">{org.nameEn}</p>}
              <div className="mt-2 space-y-0.5 text-sm text-slate-500 print:text-xs">
                {org.taxNumber && <p>الرقم الضريبي: <span className="font-mono">{org.taxNumber}</span></p>}
                {(org.commercialReg || orgCR) && <p>السجل التجاري: <span className="font-mono">{org.commercialReg || orgCR}</span></p>}
                {(org.licenseNumber || orgLicense) && <p>رقم الترخيص: <span className="font-mono">{org.licenseNumber || orgLicense}</span></p>}
                {org.address && <p>{org.address}</p>}
                {org.phone && <p>هاتف: {org.phone}</p>}
              </div>
            </div>
          </div>
          <div className="shrink-0 w-56">
            <div className={`${headerColor} text-white px-6 py-3 rounded-xl text-center mb-3`}>
              <p className="text-xs opacity-80">{docTitle}</p>
              <p className="font-mono font-bold text-lg">{displayNumber(invoice)}</p>
              {isNote && invoice.refInvoice && (
                <p className="text-[10px] opacity-80 mt-1">مرجع: {invoice.refInvoice}</p>
              )}
            </div>
            <div className="text-sm text-slate-500 space-y-1 print:text-xs">
              <p className="flex justify-between gap-3">
                <span>تاريخ الإصدار</span>
                <span className="font-mono">{formatGregorian(invoice.createdAt)}</span>
              </p>
              <p className="flex justify-between gap-3">
                <span>الموافق</span>
                <span className="whitespace-nowrap">{formatHijri(invoice.createdAt)}</span>
              </p>
              {!isInternal && invoice.supplyDate && (
                <p className="flex justify-between gap-3">
                  <span>تاريخ التوريد</span>
                  <span className="font-mono">{formatGregorian(invoice.supplyDate)}</span>
                </p>
              )}
              {invoice.status === 'paid' && payments.length > 0 && (
                <p className="flex justify-between gap-3">
                  <span>تاريخ السداد</span>
                  <span className="font-mono">{formatGregorian(payments[payments.length - 1].date)}</span>
                </p>
              )}
              <p className="text-center pt-1">
                <span className={`inline-block px-3 py-1 rounded-full text-xs font-medium ${
                  invoice.status === 'paid' ? 'bg-green-100 text-green-700' :
                  invoice.status === 'partial' ? 'bg-amber-100 text-amber-700' :
                  invoice.status === 'issued' ? 'bg-blue-100 text-blue-700' :
                  invoice.status === 'cancelled' ? 'bg-red-100 text-red-700' :
                  'bg-slate-100 text-slate-600'
                }`}>
                  {statusLabels[invoice.status]}
                </span>
              </p>
            </div>
          </div>
        </div>

        {/* Client Info */}
        <div className="bg-slate-50 rounded-xl p-5 mb-8 print:px-4 print:py-3 print:mb-4">
          <p className="text-xs font-medium text-slate-400 mb-2">{isInternal ? 'إلى الفرع / الجهة' : 'فاتورة إلى'}</p>
          <p className="font-bold text-slate-800 text-lg">{client.name}</p>
          <div className="mt-1 space-y-0.5 text-sm text-slate-500">
            {client.vatNumber && <p>الرقم الضريبي: {client.vatNumber}</p>}
            {client.address && <p>{client.address}</p>}
            {client.phone && <p>هاتف: {client.phone}</p>}
          </div>
        </div>

        {/* Items Table */}
        <table className="w-full text-sm mb-8 print:mb-5">
          {/* Money columns are kept as narrow as their figures so the
              description gets the spare width; the currency is named once in
              the headers instead of on every cell. */}
          <thead>
            <tr className="text-white leading-tight [&>th]:bg-slate-800 [&>th]:shadow-[0_0_0_0.5px_rgb(30_41_59)]">
              <th className="px-3 py-3 text-right rounded-r-lg">#</th>
              <th className="px-3 py-3 text-right w-full">الوصف</th>
              <th className="px-2 py-3 text-center">الكمية</th>
              <th className="px-2 py-3 text-center">سعر الوحدة<br /><span className="text-[10px] font-normal opacity-80">ر.س</span></th>
              {!isInternal && <th className="px-2 py-3 text-center">نسبة<br />الضريبة</th>}
              <th className="px-3 py-3 text-left rounded-l-lg">{noVat ? 'المبلغ' : <>المبلغ قبل<br />الضريبة</>}<br /><span className="text-[10px] font-normal opacity-80">ر.س</span></th>
            </tr>
          </thead>
          <tbody>
            {invoice.items?.map((item, i) => {
              const catLabels = { standard: '15%', zero: 'صفري', exempt: 'معفى', oos: 'خارج النطاق' }
              return (
              <tr key={i} className={i % 2 === 0 ? 'bg-white' : 'bg-slate-50'}>
                <td className="px-3 py-3 text-slate-500 align-top">{i + 1}</td>
                <td className="px-3 py-3 text-slate-700 leading-relaxed align-top">{item.description}</td>
                <td className="px-2 py-3 text-center text-slate-600 align-top">{item.quantity}</td>
                <td className="px-2 py-3 text-center text-slate-600 whitespace-nowrap align-top">{formatNumber(item.unitPrice)}</td>
                {!isInternal && <td className="px-2 py-3 text-center text-slate-600 whitespace-nowrap align-top">{isOos ? catLabels.oos : catLabels[item.taxCat || 'standard']}</td>}
                <td className="px-3 py-3 text-left font-medium text-slate-800 whitespace-nowrap align-top">{formatNumber(item.total)}</td>
              </tr>
            )})}
          </tbody>
        </table>

        {/* Totals + QR */}
        <div className={`keep-together flex items-end ${qrDataUrl ? 'justify-between' : 'justify-end'}`}>
          {qrDataUrl && (
            <div className="text-center">
              <img src={qrDataUrl} alt="QR Code" className="w-28 h-28" />
              <p className="text-xs text-slate-400 mt-1">رمز الاستجابة السريعة</p>
            </div>
          )}
          <div className="space-y-2 min-w-80">
            <div className="flex justify-between text-sm text-slate-600 pb-2">
              <span>{noVat ? 'المجموع' : 'المجموع قبل الضريبة'}</span>
              <span>{formatCurrency(invoice.subtotal)}</span>
            </div>
            {invoice.discount > 0 && (
              <>
                <div className="flex justify-between text-sm text-rose-600 pb-2">
                  <span>الخصم</span>
                  <span>− {formatCurrency(invoice.discount)}</span>
                </div>
                <div className="flex justify-between text-sm text-slate-600 pb-2">
                  <span>الصافي الخاضع</span>
                  <span>{formatCurrency(invoice.taxableBase ?? (invoice.subtotal - invoice.discount))}</span>
                </div>
              </>
            )}
            {!noVat && (
              <div className="flex justify-between text-sm text-slate-600 pb-2">
                <span>ضريبة القيمة المضافة (15%)</span>
                <span>{formatCurrency(invoice.vat)}</span>
              </div>
            )}
            {isOos && (
              <div className="flex justify-between text-sm text-slate-600 pb-2">
                <span>ضريبة القيمة المضافة</span>
                <span>خارج النطاق</span>
              </div>
            )}
            <div className="flex justify-between gap-6 font-bold text-lg text-slate-800 border-t-2 border-slate-200 pt-2 whitespace-nowrap">
              <span>{noVat ? 'الإجمالي' : 'الإجمالي شامل الضريبة'}</span>
              <span>{formatCurrency(invoice.total)}</span>
            </div>
            <div className="bg-slate-50 rounded-lg p-2 mt-1 text-xs text-slate-600 text-center">
              {amountToArabicWords(invoice.total)}
            </div>
            {org.iban && (
              <div className="bg-blue-50 rounded-lg p-3 mt-2">
                <p className="text-xs text-slate-500">رقم الآيبان للتحويل</p>
                <p className="font-mono text-sm font-medium text-slate-700">{org.iban}</p>
              </div>
            )}
          </div>
        </div>

        {isOos && (
          <div className="keep-together border-t border-slate-100 mt-6 pt-4">
            <p className="text-xs text-slate-400 mb-1">سبب عدم الخضوع للضريبة</p>
            <p className="text-sm text-slate-600">{invoice.oosReason}</p>
          </div>
        )}

        {invoice.notes && (
          <div className="border-t border-slate-100 mt-6 pt-4">
            <p className="text-xs text-slate-400 mb-1">ملاحظات</p>
            <p className="text-sm text-slate-600">{invoice.notes}</p>
          </div>
        )}

        <div className="border-t border-slate-100 mt-6 pt-4 text-center text-xs text-slate-400 space-y-1 print:mt-3 print:pt-2">
          {isInternal ? (
            <p>مستند داخلي بين فروع نفس المنشأة (نفس الرقم الضريبي) — غير خاضع لضريبة القيمة المضافة ولا يُرفع لهيئة الزكاة</p>
          ) : isOos ? (
            <p>فاتورة غير خاضعة لضريبة القيمة المضافة — خارج نطاق الضريبة</p>
          ) : isNote ? (
            <p>{docTitle} مرتبط بالفاتورة رقم ({invoice.refInvoice})</p>
          ) : (
            <p>فاتورة ضريبية صادرة إلكترونيًا</p>
          )}
        </div>
      </div>

      {!isInternal && invoice.status !== 'draft' && (
        <div className="no-print max-w-3xl mx-auto mt-6 bg-white rounded-2xl shadow-sm border border-slate-100 p-6">
          <h3 className="font-semibold text-slate-700 mb-4">الدفعات والسداد</h3>
          <div className="grid grid-cols-3 gap-3 mb-5 text-center">
            <div className="bg-slate-50 rounded-xl p-3">
              <p className="text-xs text-slate-400">الإجمالي</p>
              <p className="font-bold text-slate-800">{formatCurrency(invoice.total)}</p>
            </div>
            <div className="bg-green-50 rounded-xl p-3">
              <p className="text-xs text-slate-400">المدفوع</p>
              <p className="font-bold text-green-700">{formatCurrency(paidTotal)}</p>
            </div>
            <div className={`rounded-xl p-3 ${balance > 0 ? 'bg-amber-50' : 'bg-slate-50'}`}>
              <p className="text-xs text-slate-400">المتبقي</p>
              <p className={`font-bold ${balance > 0 ? 'text-amber-700' : 'text-slate-500'}`}>{formatCurrency(balance)}</p>
            </div>
          </div>

          {payments.length > 0 && (
            <div className="mb-5 space-y-2">
              {payments.map((p, i) => editPay?.index === i ? (
                <div key={i} className="grid grid-cols-12 gap-2 items-end bg-amber-50 rounded-lg p-2">
                  <input type="date" max={todayStr()} value={editPay.date}
                    onChange={e => setEditPay({ ...editPay, date: e.target.value })}
                    className="col-span-3 border border-slate-200 rounded-lg px-2 py-1.5 text-sm" />
                  <select value={editPay.method} onChange={e => setEditPay({ ...editPay, method: e.target.value })}
                    className="col-span-3 border border-slate-200 rounded-lg px-2 py-1.5 text-sm">
                    <option>نقدًا</option><option>تحويل بنكي</option><option>شبكة</option><option>شيك</option>
                  </select>
                  <input value={editPay.note} placeholder="ملاحظة"
                    onChange={e => setEditPay({ ...editPay, note: e.target.value })}
                    className="col-span-4 border border-slate-200 rounded-lg px-2 py-1.5 text-sm" />
                  <div className="col-span-2 flex gap-1">
                    <button type="button" onClick={saveEditPay} disabled={payBusy}
                      className="flex-1 bg-blue-600 text-white rounded-lg py-1.5 text-xs disabled:opacity-60">حفظ</button>
                    <button type="button" onClick={() => setEditPay(null)}
                      className="flex-1 border border-slate-200 rounded-lg py-1.5 text-xs text-slate-500">إلغاء</button>
                  </div>
                </div>
              ) : (
                <div key={i} className="flex items-center justify-between text-sm border-b border-slate-50 pb-2 last:border-0">
                  <div className="flex items-center gap-3">
                    <span className="px-2.5 py-1 rounded-full text-xs font-medium bg-green-100 text-green-700">
                      {formatCurrency(p.amount)}
                    </span>
                    <span className="text-slate-500">{p.method}{p.note ? ` — ${p.note}` : ''}</span>
                  </div>
                  <span className="text-slate-400 text-xs flex items-center gap-2">
                    {formatGregorian(p.date)} · {p.by}
                    {isSuper && invoice.status !== 'cancelled' && (
                      <button type="button" className="text-blue-600 hover:underline"
                        onClick={() => setEditPay({
                          index: i,
                          date: new Date(p.date).toLocaleDateString('en-CA'),
                          method: p.method || 'نقدًا',
                          note: p.note || '',
                        })}>تصحيح</button>
                    )}
                  </span>
                </div>
              ))}
            </div>
          )}

          {canPay ? (
            <form onSubmit={submitPayment} className="grid grid-cols-12 gap-2 items-end">
              <div className="col-span-3">
                <label className="block text-xs text-slate-500 mb-1">المبلغ</label>
                <input type="number" step="0.01" min="0" max={balance} required
                  value={payAmount} onChange={e => setPayAmount(e.target.value)}
                  placeholder={String(balance)}
                  className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
              </div>
              <div className="col-span-2">
                <label className="block text-xs text-slate-500 mb-1">الطريقة</label>
                <select value={payMethod} onChange={e => setPayMethod(e.target.value)}
                  className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
                  <option>نقدًا</option><option>تحويل بنكي</option><option>شبكة</option><option>شيك</option>
                </select>
              </div>
              <div className="col-span-3">
                <label className="block text-xs text-slate-500 mb-1">تاريخ الدفعة</label>
                <input type="date" max={todayStr()} value={payDate}
                  onChange={e => setPayDate(e.target.value || todayStr())}
                  className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
              </div>
              <div className="col-span-2">
                <label className="block text-xs text-slate-500 mb-1">ملاحظة</label>
                <input value={payNote} onChange={e => setPayNote(e.target.value)}
                  className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
              </div>
              <button type="submit" disabled={payBusy}
                className="col-span-2 bg-blue-600 hover:bg-blue-700 text-white py-2 rounded-lg text-sm font-medium disabled:opacity-60">
                {payBusy ? '...' : 'تسجيل دفعة'}
              </button>
            </form>
          ) : (
            <p className="text-sm text-center text-slate-400">
              {balance <= 0 ? 'تم السداد بالكامل ✓' : 'لا يمكن تسجيل دفعات على هذا المستند'}
            </p>
          )}
        </div>
      )}

      {invoice.audit?.length > 0 && (
        <div className="no-print max-w-3xl mx-auto mt-6 bg-white rounded-2xl shadow-sm border border-slate-100 p-6">
          <h3 className="font-semibold text-slate-700 mb-4">سجل التدقيق</h3>
          <div className="space-y-2">
            {[...invoice.audit].reverse().map((a, i) => {
              const actionLabels = { created: 'إنشاء', edited: 'تعديل', issued: 'إصدار', payment: 'دفعة', payment_amended: 'تصحيح دفعة', paid: 'سداد كامل', cancelled: 'إلغاء' }
              const colors = {
                created: 'bg-blue-100 text-blue-700', edited: 'bg-amber-100 text-amber-700',
                payment: 'bg-teal-100 text-teal-700',
                payment_amended: 'bg-amber-100 text-amber-700', issued: 'bg-blue-100 text-blue-700',
                paid: 'bg-green-100 text-green-700', cancelled: 'bg-red-100 text-red-700',
              }
              return (
                <div key={i} className="flex items-center justify-between text-sm border-b border-slate-50 pb-2 last:border-0">
                  <div className="flex items-center gap-3">
                    <span className={`px-2.5 py-1 rounded-full text-xs font-medium ${colors[a.action] || 'bg-slate-100 text-slate-600'}`}>
                      {actionLabels[a.action] || a.action}
                    </span>
                    <span className="text-slate-600">{a.by}</span>
                    {a.issueDate && (
                      <span className="text-xs text-amber-700">بتاريخ إصدار {a.issueDate.split('-').reverse().join('/')}</span>
                    )}
                  </div>
                  <span className="text-slate-400 text-xs">
                    {new Date(a.at).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' })}
                  </span>
                </div>
              )
            })}
          </div>
        </div>
      )}
    </Layout>
  )
}

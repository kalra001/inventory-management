import { useRef, useState } from 'react'
import { extractPdfPages } from '../lib/creditNotePdf'
import { parsePurchaseOrder, matchPoLine } from '../lib/poPdf'

const letters = (s) => String(s ?? '').toLowerCase().replace(/[^a-z]/g, '')

// Reads a JK Paper purchase order PDF on this device and hands the new-PO form its date and
// item rows (product + ordered kg). Rates, discounts and the SO number are left for you to type.
// Nothing is saved here: the usual Create Purchase Order button does the saving.
export default function PoPdfUpload({ products, companies, sources, onFill }) {
  const fileRef = useRef(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  async function onFile(e) {
    const file = e.target.files?.[0]
    if (!file) return
    setBusy(true)
    setError(null)
    try {
      const po = parsePurchaseOrder((await extractPdfPages(file)).flat())
      if (po.items.length === 0) {
        setError('No order lines could be read from this PDF. Is it a scanned copy? Enter the PO manually instead.')
        return
      }
      const issues = []
      const rows = po.items.map((it) => {
        const { candidates, reason } = matchPoLine(it, products)
        const where = `Line ${Number(it.lineNo)} (${it.size} cm, ${it.gsm} GSM, ${it.reamWeight} kg, ${it.qtyKg} kg)`
        if (candidates.length === 1) return { product_id: candidates[0].product_id, ordered_qty_kg: String(it.qtyKg) }
        if (candidates.length > 1) issues.push(`${where}: more than one product fits (${candidates.map((p) => p.product_id).join(', ')}). Choose the product.`)
        else issues.push(`${where}: ${reason} Create the product first, then upload again.`)
        return { product_id: '', ordered_qty_kg: String(it.qtyKg) }
      })
      po.items.forEach((it) => {
        if (!it.gsmChecked) issues.push(`Line ${Number(it.lineNo)}: the GSM in the item name (${it.gsm}) does not fit its size and ream weight. Check it.`)
      })
      if (!po.checks.every((c) => c.ok)) issues.push('The lines do not add up to the PDF total. Check the quantities.')
      const b = letters(po.billTo)
      const company = companies.find((c) => b && (letters(c).includes(b) || b.includes(letters(c)))) || (b.includes('kalrapaper') ? companies.find((c) => letters(c).includes('kalrapaper')) : '') || ''
      const source = /QSC/i.test(po.plant) ? sources.find((s) => /QSC/i.test(s)) : /CPM/i.test(po.plant) ? sources.find((s) => /CPM/i.test(s)) : ''
      onFill({ soNumber: po.soNumber, docDate: po.docDate, company: company || '', source: source || '', shipTo: po.shipTo, rows, issues, summary: po.checks[0]?.text, plant: po.plant })
    } catch (err) {
      setError(`Could not read this PDF: ${err.message || err}`)
    } finally {
      setBusy(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  return (
    <div className="qe-top">
      <label className="qe-inline">
        Fill from a JK purchase order PDF{' '}
        <input ref={fileRef} type="file" accept="application/pdf,.pdf" onChange={onFile} disabled={busy} />
      </label>
      {busy && <span className="hint"> Reading…</span>}
      {error && <p className="error">{error}</p>}
    </div>
  )
}

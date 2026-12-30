// Reads JK Paper tax invoices from a PDF in the browser — no OCR, no AI. The PDF has a real
// text layer, so we rebuild its lines (see creditNotePdf.js) and pick the fields out with
// fixed patterns. One PDF can hold several invoices (one per page); each becomes one bill.
//
// Mill Billed Amount per item = the item's "Total Value" from the discount table, plus its
// weight share of Depot Incidental and Depot Insurance, so the items add up to the invoice's
// Taxable Amount.

const num = (s) => Number(String(s).replace(/,/g, ''))
const round2 = (n) => Math.round(n * 100) / 100

function isoDate(dmy) {
  const m = /(\d{2})-(\d{2})-(\d{4})/.exec(dmy || '')
  return m ? `${m[3]}-${m[2]}-${m[1]}` : ''
}

// item line: 70 JK ENDURA 320.0 48109200 76.2X61.0 1 BDL 2 14.90 29.8 75,000 2235.00
const ITEM_RE = /^(\d+)\s+(.+?)\s+(\d{8})\s+(\d+(?:\.\d+)?)\s*[Xx]\s*(\d+(?:\.\d+)?)\s+(\d+)\s+([A-Z]{2,4})\s+(\d+)\s+(\d+(?:\.\d+)?)\s+([\d,]+(?:\.\d+)?)\s+(.+)$/
const ITEMS_TOTAL_RE = /^Total\s+(?:(\d+)\s+)?([\d,]+(?:\.\d+)?)\s+([\d,]+\.\d{2})$/
const DISC_ROW_RE = /^(?:-?[\d,]+(?:\.\d+)?\s+){5,}(-?[\d,]+\.\d{2})$/
const DISC_TOTAL_RE = /^Total\s+(?:-?[\d,]+(?:\.\d+)?\s+){3,}(-?[\d,]+\.\d{2})$/

// pages (each an array of text lines) -> one array of lines per invoice
export function splitInvoices(pages) {
  const groups = []
  for (const lines of pages) {
    if (lines.some((l) => /Invoice No\.\s*:\s*\S+/.test(l))) groups.push([...lines])
    else if (groups.length) groups[groups.length - 1].push(...lines) // a continuation page
  }
  return groups
}

function amountAfter(text, label) {
  const m = new RegExp(`${label}\\s+(-?[\\d,]+\\.\\d{2})`).exec(text)
  return m ? num(m[1]) : null
}

export function parseInvoice(lines) {
  const text = lines.join('\n')
  const invLine = lines.find((l) => /Invoice No\./.test(l)) || ''
  const invoiceNo = (/Invoice No\.\s*:\s*(\S+)/.exec(invLine) || [])[1] || ''
  const date = isoDate((/Invoice No\.\s*:\s*\S+.*?Date\s*:\s*(\d{2}-\d{2}-\d{4})/.exec(invLine) || [])[1])
  const soNumber = (/Sales Order No\s*:\s*(\d+)/.exec(text) || [])[1] || ''

  // item lines, grouped by the invoice's Item number (one item can span several lines)
  const items = []
  const byNo = new Map()
  let itemsTotal = null
  const discRows = []
  let discTotal = null
  for (const l of lines) {
    const m = ITEM_RE.exec(l)
    if (m) {
      const tokens = m[11].trim().split(/\s+/)
      const gross = num(tokens[tokens.length - 1])
      const d = /^(.+?)\s+(\d+(?:\.\d+)?)(?:\s*GSM)?$/i.exec(m[2].trim())
      const key = m[1]
      if (!byNo.has(key)) {
        const it = {
          // "JK EASY FOLD GC2" -> the trailing grade code (GC, GC2) is not part of the variety
          itemNo: m[1], name: (d ? d[1] : m[2].trim()).replace(/\s+GC\s*\d*$/i, ''), gsm: d ? Number(d[2]) : null,
          size: `${Number(m[4])}*${Number(m[5])}`, reamWeight: num(m[9]), qty: 0, gross: 0, packets: 0, lines: 0,
        }
        byNo.set(key, it)
        items.push(it)
      }
      const it = byNo.get(key)
      it.qty = Math.round((it.qty + num(m[10])) * 1000) / 1000
      it.gross = round2(it.gross + gross)
      it.packets += Number(m[6]) * Number(m[8]) // packages x reams per package
      it.lines += 1
      continue
    }
    const t = ITEMS_TOTAL_RE.exec(l)
    if (t && itemsTotal === null) { itemsTotal = { qty: num(t[2]), gross: num(t[3]) }; continue }
    const dt = DISC_TOTAL_RE.exec(l)
    if (dt) { discTotal = num(dt[1]); continue }
    const dr = DISC_ROW_RE.exec(l)
    if (dr) discRows.push(num(dr[1]))
  }

  const incidental = amountAfter(text, 'Depot Incidental') || 0
  const depotIns = amountAfter(text, 'Depot Insurance') || 0
  const taxable = amountAfter(text, 'Taxable Amount')
  const net = amountAfter(text, 'Net Amount \\(R/Off\\)')
  let gstRate = null
  let gstAmount = null
  const igst = /IGST\s*(\d+(?:\.\d+)?)\s*%\s+([\d,]+\.\d{2})/.exec(text)
  if (igst) { gstRate = Number(igst[1]); gstAmount = num(igst[2]) } else {
    const c = /CGST\s*(\d+(?:\.\d+)?)\s*%\s+([\d,]+\.\d{2})/.exec(text)
    const s = /SGST\s*(\d+(?:\.\d+)?)\s*%\s+([\d,]+\.\d{2})/.exec(text)
    if (c && s) { gstRate = Number(c[1]) + Number(s[1]); gstAmount = round2(num(c[2]) + num(s[2])) }
  }

  // each item's total value comes from its row of the discount table (same order as the items)
  const notes = []
  const totalQty = items.reduce((s, i) => s + i.qty, 0)
  const totalGross = items.reduce((s, i) => s + i.gross, 0)
  let values
  if (discRows.length === items.length && items.length > 0) values = discRows
  else {
    values = items.map((i) => round2((discTotal ?? totalGross) * i.gross / (totalGross || 1)))
    if (items.length) notes.push('The discount rows did not line up with the items, so the total value was split by gross value. Check the amounts.')
  }
  const extras = incidental + depotIns
  items.forEach((it, i) => {
    it.totalValue = values[i]
    it.amount = round2(values[i] + (totalQty ? extras * it.qty / totalQty : 0))
  })
  // the items must add up to the invoice's taxable amount: put any paise of rounding on the last item
  if (taxable !== null && items.length) {
    const others = round2(items.slice(0, -1).reduce((s, i) => s + i.amount, 0))
    const last = round2(taxable - others)
    if (Math.abs(last - items[items.length - 1].amount) < 1) items[items.length - 1].amount = last
  }

  const checks = []
  const add = (ok, t) => checks.push({ ok, text: t })
  if (!invoiceNo) add(false, 'Could not find the invoice number.')
  if (!date) add(false, 'Could not find the invoice date.')
  if (!soNumber) add(false, 'Could not find the Sales Order number.')
  if (items.length === 0) add(false, 'No item lines found.')
  if (itemsTotal) {
    add(Math.abs(totalQty - itemsTotal.qty) < 0.05, Math.abs(totalQty - itemsTotal.qty) < 0.05
      ? `Weights add up to the invoice total (${itemsTotal.qty} kg).`
      : `Item weights add up to ${round2(totalQty)} kg but the invoice total says ${itemsTotal.qty} kg.`)
    add(Math.abs(totalGross - itemsTotal.gross) < 0.5, Math.abs(totalGross - itemsTotal.gross) < 0.5
      ? `Gross values add up (${itemsTotal.gross.toFixed(2)}).`
      : `Gross values add up to ${round2(totalGross).toFixed(2)} but the invoice says ${itemsTotal.gross.toFixed(2)}.`)
  }
  if (discTotal !== null && discRows.length) {
    const s = round2(discRows.reduce((a, b) => a + b, 0))
    add(Math.abs(s - discTotal) < 0.05, Math.abs(s - discTotal) < 0.05
      ? `Item total values add up (${discTotal.toFixed(2)}).`
      : `Item total values add up to ${s.toFixed(2)} but the invoice says ${discTotal.toFixed(2)}.`)
  }
  if (taxable !== null && discTotal !== null) {
    const exp = round2(discTotal + incidental + depotIns)
    add(Math.abs(exp - taxable) < 0.05, Math.abs(exp - taxable) < 0.05
      ? `Taxable amount ${taxable.toFixed(2)} = total value + depot incidental + depot insurance.`
      : `Total value + depot charges is ${exp.toFixed(2)} but the taxable amount is ${taxable.toFixed(2)}.`)
  } else if (taxable === null) add(false, 'Could not find the taxable amount.')
  if (taxable !== null && gstRate !== null && gstAmount !== null) {
    const exp = round2(taxable * gstRate / 100)
    add(Math.abs(exp - gstAmount) < 0.03, Math.abs(exp - gstAmount) < 0.03
      ? `GST at ${gstRate}% matches (${gstAmount.toFixed(2)}).`
      : `${gstRate}% of ${taxable.toFixed(2)} is ${exp.toFixed(2)} but the invoice says ${gstAmount.toFixed(2)}.`)
    if (net !== null) {
      const ok = Math.abs(Math.round(taxable + gstAmount) - net) <= 1
      add(ok, ok ? `Net amount ${net.toFixed(2)} matches after round-off.` : `Taxable + GST is ${round2(taxable + gstAmount).toFixed(2)} but the net amount is ${net.toFixed(2)}.`)
    }
  } else if (gstRate === null) add(false, 'Could not find the GST rate.')
  // packets counted from the packages should agree with weight / ream weight
  const off = items.filter((it) => it.reamWeight && Math.abs(it.packets - it.qty / it.reamWeight) > 0.5)
  if (items.length) {
    add(off.length === 0, off.length === 0
      ? `Packet counts agree with the weights (${items.map((i) => i.packets).join(' + ')} packets).`
      : `Item ${off.map((i) => i.itemNo).join(', ')}: packets counted from the packages do not match weight / ream weight.`)
  }
  for (const n of notes) add(false, n)

  return { invoiceNo, date, soNumber, gstRate, taxable, items, checks, ok: checks.every((c) => c.ok) }
}

export function parseInvoices(pages) {
  return splitInvoices(pages).map(parseInvoice)
}

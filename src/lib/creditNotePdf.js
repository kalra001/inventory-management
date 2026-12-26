// Reads a mill credit-note PDF (JK Paper layout) in the browser — no OCR, no AI.
// The PDF has a real text layer, so we rebuild its lines from the text positions and
// pick the fields out with fixed patterns. Nothing is uploaded anywhere.

// pdf.js text items -> text lines, top to bottom, left to right
export function itemsToLines(items) {
  const cells = items
    .filter((it) => typeof it.str === 'string' && it.str.trim() !== '')
    .map((it) => ({ str: it.str, x: it.transform[4], y: it.transform[5], w: it.width || 0 }))
    .sort((a, b) => b.y - a.y || a.x - b.x)
  const lines = []
  for (const c of cells) {
    const last = lines[lines.length - 1]
    if (last && Math.abs(last.y - c.y) <= 2.5) last.cells.push(c)
    else lines.push({ y: c.y, cells: [c] })
  }
  return lines.map((l) => {
    l.cells.sort((a, b) => a.x - b.x)
    let text = ''
    let prevEnd = null
    for (const c of l.cells) {
      if (prevEnd !== null && c.x - prevEnd > 1.5) text += ' '
      text += c.str
      prevEnd = c.x + c.w
    }
    return text.replace(/\s+/g, ' ').trim()
  })
}

export async function extractPdfPages(file) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const worker = await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default
  const data = new Uint8Array(await file.arrayBuffer())
  const doc = await pdfjs.getDocument({ data }).promise
  const pages = []
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p)
    const content = await page.getTextContent()
    pages.push(itemsToLines(content.items))
  }
  return pages
}

export async function extractPdfLines(file) {
  return (await extractPdfPages(file)).flat()
}

const num = (s) => Number(String(s).replace(/,/g, ''))
const round2 = (n) => Math.round(n * 100) / 100

function isoDate(dmy) {
  const m = /(\d{2})\.(\d{2})\.(\d{4})/.exec(dmy || '')
  return m ? `${m[3]}-${m[2]}-${m[1]}` : ''
}

const LINE_RE = /^(\d{3})\s+(\d{8})\s+(\S+)\s+(\d{2}\.\d{2}\.\d{4})\s+(\S+)\s+(.*?)\s+([A-Z]{2,4})\s+([\d,]+\.\d+)\s+([\d,]+\.\d+)\s+(-?[\d,]+\.\d{2})$/

// lines of text -> { docNo, docDate, lines[], invoices[], totals{}, checks[] , ok }
export function parseCreditNote(textLines) {
  const text = textLines.join('\n')
  const docNoLine = textLines.find((l) => /Doc No\s*:/i.test(l)) || ''
  const docNo = (/Doc No\s*:\s*(.+)$/i.exec(docNoLine) || [])[1] || ''
  const docDate = isoDate((/Doc Date\s*:\s*(\d{2}\.\d{2}\.\d{4})/.exec(text) || [])[1])
  const isCredit = /CREDIT NOTE/i.test(text)

  const lines = []
  for (const l of textLines) {
    const m = LINE_RE.exec(l)
    if (m) {
      lines.push({
        sno: m[1], hsn: m[2], invoiceNo: m[3], invoiceDate: isoDate(m[4]), cnRef: m[5],
        remark: m[6], uom: m[7], qty: num(m[8]), rate: num(m[9]), taxable: num(m[10]),
      })
    }
  }

  // one row per original invoice (an invoice can appear on several lines)
  const byInvoice = new Map()
  for (const ln of lines) {
    const key = ln.invoiceNo.trim().toLowerCase()
    if (!byInvoice.has(key)) byInvoice.set(key, { invoiceNo: ln.invoiceNo, invoiceDate: ln.invoiceDate, lineCount: 0, qty: 0, amount: 0 })
    const inv = byInvoice.get(key)
    inv.lineCount += 1
    inv.qty += ln.qty
    inv.amount = round2(inv.amount + ln.taxable)
  }
  const invoices = [...byInvoice.values()]

  const totalRow = textLines.map((l) => /^Total\s+([\d,]+\.\d+)\s+([\d,]+\.\d{2})$/.exec(l)).find(Boolean)
  const assessable = (/Assess?able\.?\s*Val\s*:?\s*([\d,]+\.\d{2})/i.exec(text) || [])[1]
  const grand = (/Total\.?\s*Amount\s*:?\s*([\d,]+\.\d{2})/i.exec(text) || [])[1]
  const rate = (/@\s*(\d+(?:\.\d+)?)\s*%/.exec(text) || [])[1]
  const totals = {
    qty: totalRow ? num(totalRow[1]) : null,
    taxable: totalRow ? num(totalRow[2]) : (assessable ? num(assessable) : null),
    grand: grand ? num(grand) : null,
    gstRate: rate ? Number(rate) : null,
  }

  // checks against the PDF's own totals — anything off is shown as a warning
  const checks = []
  const sumTaxable = round2(lines.reduce((s, l) => s + l.taxable, 0))
  const sumQty = Math.round(lines.reduce((s, l) => s + l.qty, 0) * 1000) / 1000
  if (!isCredit) checks.push({ ok: false, text: 'This does not look like a credit note.' })
  if (!docNo) checks.push({ ok: false, text: 'Could not find the document number.' })
  if (!docDate) checks.push({ ok: false, text: 'Could not find the document date.' })
  if (lines.length === 0) checks.push({ ok: false, text: 'No item lines found in this PDF.' })
  if (totals.taxable !== null) {
    checks.push(Math.abs(sumTaxable - totals.taxable) < 0.5
      ? { ok: true, text: `Line amounts add up to the PDF total (${sumTaxable.toFixed(2)}).` }
      : { ok: false, text: `Line amounts add up to ${sumTaxable.toFixed(2)} but the PDF total says ${totals.taxable.toFixed(2)}. A line may have been missed.` })
  } else {
    checks.push({ ok: false, text: 'Could not find the PDF total to check against.' })
  }
  if (totals.qty !== null) {
    checks.push(Math.abs(sumQty - totals.qty) < 0.01
      ? { ok: true, text: `Quantity adds up (${sumQty} kg).` }
      : { ok: false, text: `Quantity adds up to ${sumQty} kg but the PDF says ${totals.qty} kg.` })
  }
  if (totals.grand !== null && totals.gstRate !== null && totals.taxable !== null) {
    const expect = round2(totals.taxable * (1 + totals.gstRate / 100))
    checks.push(Math.abs(expect - totals.grand) < 1
      ? { ok: true, text: `GST at ${totals.gstRate}% matches the PDF grand total (${totals.grand.toFixed(2)}).` }
      : { ok: false, text: `Taxable ${totals.taxable.toFixed(2)} + ${totals.gstRate}% GST should be ${expect.toFixed(2)}, but the PDF grand total is ${totals.grand.toFixed(2)}.` })
  }

  return { docNo: docNo.trim(), docDate, lines, invoices, totals, sumTaxable, checks, ok: checks.every((c) => c.ok) }
}

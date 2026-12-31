// Reads a JK Paper "Purchase Order" PDF (the one downloaded from their portal) in the browser:
// no OCR, no AI. Only what the PDF is reliable for is taken: the order date and, per line,
// the size, ream weight, GSM, packages and quantity. Rates and amounts on it are ignored.
import { sizeKey } from './orderPlan'
import { parseSizePair } from './sizeMatch'

const num = (s) => Number(String(s).replace(/,/g, ''))
const letters = (s) => String(s ?? '').toLowerCase().replace(/[^a-z]/g, '')

// "PO2612109731-010 DUR/BDL/82.00X77.50/100/22.20 24 48109200 1598.40 111888.00" (some POs end with a route code, e.g. SNDE03,
// and some have an FSC type word, e.g. "None", between the HSN code and the quantity)
const LINE_RE = /PO\d+-(\d{3})\s+(.*?)\b([A-Z]{2,4})\/BDL\/(\d+(?:\.\d+)?)X(\d+(?:\.\d+)?)\/(\d+)\/(\d+(?:\.\d+)?)\s+(\d+)\s+\d{8}\s+(?:[A-Za-z][A-Za-z0-9 ./%-]*?\s+)?([\d,]+\.\d{2})\s+[\d,]+\.\d{2}(?:\s+[A-Z0-9]{3,10})?\s*$/
const GSM_RE = /(\d{2,3})\s*GSM/i

// a ream's weight follows from its size, GSM and sheet count, so a GSM can be worked out
// when the item text wraps oddly: kg = (w x h cm / 10000) x gsm x sheets / 1000
const gsmFromWeight = (w, h, sheets, kg) => Math.round((kg * 1e7) / (w * h * sheets) / 5) * 5

export function parsePurchaseOrder(lines) {
  const out = { docDate: '', soNumber: '', items: [], totalKg: null, shipTo: '', plant: '', billTo: '', checks: [] }
  const text = lines.join('\n')
  out.docDate = (/Document Date:\s*(\d{4}-\d{2}-\d{2})/.exec(text) || [])[1] || ''
  out.soNumber = (/Sale Order No:\s*(\d{6,})/.exec(text) || [])[1] || ''
  out.plant = (/Plant Depot:\s*(.+)/.exec(text) || [])[1]?.trim() || ''
  const tq = /Total Quantity \(kg\)\s*:\s*([\d,]+(?:\.\d+)?)/.exec(text)
  out.totalKg = tq ? num(tq[1]) : null

  const billLine = lines.find((l) => /Bill To Party Name:/.test(l)) || ''
  out.billTo = ((/Bill To Party Name:\s*\d+\s*-\s*(.+?)(?:\s+Wholeseller|$)/.exec(billLine) || [])[1] || '').trim()

  // ship-to name: the third column of the party block ("KALRA PAPER" then "IMPEX - NOIDA" on the next line)
  const shipIdx = lines.findIndex((l) => /Ship To Party Name:/.test(l))
  if (shipIdx >= 0) {
    const first = (/Ship To Party Name:\s*\d+\s*-\s*(.+)$/.exec(lines[shipIdx]) || [])[1] || ''
    // the next line holds the rest of each column: bill-to and wholesaler repeat ("IMPEX - NOIDA IMPEX - NOIDA"),
    // so what follows the repeated part is the ship-to's rest
    const tokens = (lines[shipIdx + 1] || '').split(/\s+/).filter(Boolean)
    let third = ''
    for (let k = 1; k * 2 < tokens.length; k++) {
      if (tokens.slice(0, k).join(' ') === tokens.slice(k, k * 2).join(' ')) { third = tokens.slice(k * 2).join(' '); break }
    }
    out.shipTo = `${first} ${third.replace(/\s*-\s*.*$/, '')}`.replace(/\s+/g, ' ').trim()
  }

  // table lines. Item names wrap onto lines of their own ("JK ULTIMA HIGH" ... "BULK 400 GSM"), so any
  // table line that is not an order line is attached to the nearest order line whose own text has no GSM.
  const start = lines.findIndex((l) => /Order Line No/.test(l))
  const end = lines.findIndex((l) => /Total Quantity/.test(l))
  if (start < 0 || end < 0) return out
  const rows = []
  const extras = []
  for (let i = start + 1; i < end; i++) {
    const l = lines[i]
    const m = LINE_RE.exec(l)
    if (m) {
      rows.push({
        lineNo: m[1], own: m[2], mode: m[3], w: num(m[4]), h: num(m[5]), sheets: num(m[6]), reamWeight: num(m[7]),
        packages: num(m[8]), qtyKg: num(m[9]), after: [], before: [], idx: i,
      })
    } else if (!/^(Route|Code)$/i.test(l.trim())) {
      extras.push({ i, l })
    }
  }
  for (const e of extras) {
    const prev = [...rows].reverse().find((r) => r.idx < e.i)
    const next = rows.find((r) => r.idx > e.i)
    const prevOk = prev && !GSM_RE.test(prev.own) && !prev.after.some((a) => GSM_RE.test(a))
    const nextOk = next && !GSM_RE.test(next.own)
    if (prevOk && (!nextOk || e.i - prev.idx <= next.idx - e.i)) prev.after.push(e.l)
    else if (nextOk) next.before.push(e.l)
    else if (prev) prev.after.push(e.l)
  }
  for (const r of rows) {
    r.text = [...r.before, r.own, ...r.after].join(' ').replace(/\s+/g, ' ').trim()
    const g = GSM_RE.exec(r.text)
    const computed = gsmFromWeight(r.w, r.h, r.sheets, r.reamWeight)
    // the item name can wrap as "JK ENDURA 250" / "GSM": a number ending the text before the order line is the GSM
    const gb = g ? null : /(\d{3})\s*$/.exec(r.before.join(' '))
    r.gsm = g ? Number(g[1]) : gb ? Number(gb[1]) : computed
    r.gsmChecked = !(g || gb) || Math.abs(r.gsm - computed) <= Math.max(10, r.gsm * 0.03)
    const reams = r.qtyKg / r.reamWeight
    r.reams = Math.round(reams * 1000) / 1000
    r.size = `${r.w}*${r.h}`
    out.items.push(r)
  }

  const sum = Math.round(out.items.reduce((s, r) => s + r.qtyKg, 0) * 100) / 100
  out.checks.push({
    ok: out.items.length > 0 && (out.totalKg === null || Math.abs(sum - out.totalKg) < 0.05),
    text: out.items.length === 0
      ? 'No item lines found in this PDF.'
      : `${out.items.length} line${out.items.length === 1 ? '' : 's'}, ${sum.toLocaleString('en-IN')} kg${out.totalKg !== null ? ` (PDF total ${out.totalKg.toLocaleString('en-IN')} kg)` : ''}`,
  })
  return out
}

// product for one PDF line. Nothing is guessed: variety, GSM, size (either way round) and packet weight must
// all match one existing product exactly. If any of them does not, the line gets an error that says which
// part is missing, so the product can be created first.
const norm = (s) => letters(s).replace(/^jk/, '').replace(/highbulk/g, 'hibulk')

export function matchPoLine(line, products) {
  const q = parseSizePair(line.size)
  const t = norm(line.text)

  // 1. variety: the product variety named in the line ("JK ENDURA" -> JK Endura). The longest name wins,
  //    so "ULTIMA HIGH BULK" is the High Bulk variety and not plain Ultima.
  const varieties = [...new Set(products.map((p) => norm(p.variety)).filter(Boolean))]
  const named = varieties.filter((v) => t.includes(v))
  const top = named.filter((v) => !named.some((o) => o !== v && o.includes(v)))
  if (top.length === 0) return { candidates: [], reason: 'The variety in the item name does not match any product variety.' }
  if (top.length > 1) return { candidates: [], reason: `The item name fits more than one variety (${top.join(', ')}).` }
  const variety = top[0]
  const ofVariety = products.filter((p) => norm(p.variety) === variety)
  const label = ofVariety[0].variety

  // 2. GSM and 3. size, both exact (the sides may be either way round)
  const sizes = ofVariety.filter((p) => Number(p.gsm) === line.gsm)
  if (sizes.length === 0) return { candidates: [], reason: `No ${label} product at ${line.gsm} GSM.` }
  let c = sizes.filter((p) => sizeKey(p.size_cm) === sizeKey(line.size))
  if (c.length === 0) return { candidates: [], reason: `No ${label} product at ${line.gsm} GSM in exactly ${line.size} cm.` }

  // 4. packet weight
  const byWeight = c.filter((p) => Math.abs(Number(p.packet_weight) - line.reamWeight) <= 0.10 + 1e-9)
  if (byWeight.length === 0) return { candidates: [], reason: `${label} ${line.gsm} GSM ${line.size} cm exists, but not with a ${line.reamWeight} kg packet. Weights that exist: ${[...new Set(c.map((p) => Number(p.packet_weight)))].join(', ')} kg.` }
  c = byWeight

  // the same size can exist turned round (63.5*91.4 and 91.4*63.5): the PDF's own order of sides wins
  if (c.length > 1) {
    const sameWay = c.filter((p) => {
      const z = parseSizePair(p.size_cm)
      return z && q && Math.abs(z[0] - q[0]) < 0.01 && Math.abs(z[1] - q[1]) < 0.01
    })
    if (sameWay.length) c = sameWay
  }
  return { candidates: c, reason: null }
}

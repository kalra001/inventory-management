import { useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { extractPdfPages } from '../lib/creditNotePdf'
import { parseInvoices } from '../lib/invoicePdf'
import { normVariety, findProducts, explainNoMatch } from '../lib/quickEntry'

const norm = (s) => String(s ?? '').trim().toLowerCase()
const round2 = (n) => Math.round(n * 100) / 100
const money = (n) => Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

const poLabel = (p) => `SO ${p.so_number} (${p.po_number}) · balance ${Number(p.balance_kg).toLocaleString('en-IN')} kg${p.closed ? ' · closed' : ''}`

// Reads JK Paper tax invoice PDFs (several invoices per file are fine) on this device and
// pre-fills a bill and its items for each. Nothing is saved until the user presses Save.
export default function BillInvoiceUpload({ bills, user, onSaved }) {
  const fileRef = useRef(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [done, setDone] = useState(null)
  const [cards, setCards] = useState([])
  const [openIncoming, setOpenIncoming] = useState([])

  function reset() {
    setCards([])
    setError(null)
    setDone(null)
    if (fileRef.current) fileRef.current.value = ''
  }

  async function onFile(e) {
    const file = e.target.files?.[0]
    if (!file) return
    setBusy(true)
    setError(null)
    setDone(null)
    setCards([])
    try {
      const invoices = parseInvoices(await extractPdfPages(file))
      if (invoices.length === 0) {
        setError('No invoices could be read from this PDF. Is it a scanned copy? Enter the bill manually instead.')
        setBusy(false)
        return
      }
      const sos = [...new Set(invoices.map((i) => i.soNumber).filter(Boolean))]
      const { data: poRows, error: poErr } = await supabase
        .from('po_item_status')
        .select('po_item_id, so_number, po_number, product_id, variety, gsm, size_cm, packet_weight, actual_price_per_kg, balance_kg, closed')
        .in('so_number', sos)
      if (poErr) throw poErr
      // open incoming rows for these PO items, so a bill never adds a second row for goods already expected
      const poIds = (poRows ?? []).map((r) => r.po_item_id)
      let incoming = []
      if (poIds.length) {
        const { data: incRows, error: incErr } = await supabase.from('incoming_stock').select('incoming_id, po_item_id, packets, remarks').eq('received', false).in('po_item_id', poIds)
        if (incErr) throw incErr
        incoming = incRows ?? []
      }
      setOpenIncoming(incoming)
      setCards(invoices.map((inv, idx) => {
        const exists = bills.some((b) => norm(b.bill_number) === norm(inv.invoiceNo))
        const forSo = (poRows ?? []).filter((r) => String(r.so_number) === inv.soNumber)
        const items = inv.items.map((it) => {
          const base = { ...it, amount: String(it.amount), pick: '', force: false }
          if (forSo.length === 0) return { ...base, status: 'error', message: `SO ${inv.soNumber} is not in the app.` }
          const want = { word: normVariety(it.name), size: it.size, gsm: it.gsm, weight: it.reamWeight }
          const { candidates } = findProducts(want, forSo)
          if (candidates.length === 0) return { ...base, status: 'error', message: explainNoMatch(want, forSo) }
          return { ...base, status: candidates.length === 1 ? 'ok' : 'pick', candidates, po: candidates.length === 1 ? candidates[0] : null }
        })
        return { key: `${inv.invoiceNo}-${idx}`, inv, exists, tick: !exists, remarks: '', gstRate: String(inv.gstRate ?? ''), items, saved: false, addIncoming: true }
      }))
    } catch (err) {
      setError(`Could not read this PDF: ${err.message || err}`)
    }
    setBusy(false)
  }

  function patchCard(i, patch) {
    setCards((cs) => cs.map((c, idx) => (idx === i ? { ...c, ...patch } : c)))
  }
  function patchItem(i, j, patch) {
    setCards((cs) => cs.map((c, idx) => (idx === i ? { ...c, items: c.items.map((it, k) => (k === j ? { ...it, ...patch } : it)) } : c)))
  }

  const itemPo = (it) => (it.status === 'ok' ? it.po : it.status === 'pick' ? it.candidates.find((c) => String(c.po_item_id) === String(it.pick)) || null : null)
  // what to do about Incoming Stock for one item: add a row, or skip (already there)
  const incomingPlan = (c, it) => {
    const po = itemPo(it)
    if (!po || !(it.packets > 0)) return { action: 'none', note: '' }
    const rows = openIncoming.filter((r) => r.po_item_id === po.po_item_id)
    const billKey = norm(c.inv.invoiceNo)
    if (rows.some((r) => norm(r.remarks).includes(billKey))) return { action: 'skip', note: 'Already in Incoming Stock for this bill.' }
    if (rows.length) {
      const total = rows.reduce((s, r) => s + Number(r.packets), 0)
      return { action: it.force ? 'add' : 'skip', other: true, note: `Incoming Stock already has ${rows.length} open row${rows.length === 1 ? '' : 's'} for this PO item (${total} packets).` }
    }
    return { action: 'add', note: '' }
  }

  const problems = (c) => {
    const out = []
    if (c.saved) return out
    if (c.exists) out.push('A bill with this number already exists.')
    if (!c.inv.invoiceNo || !c.inv.date) out.push('The invoice number or date could not be read.')
    if (!(Number(c.gstRate) >= 0) || c.gstRate === '') out.push('Enter the GST rate.')
    c.items.forEach((it) => {
      if (it.status === 'error') out.push(`Item ${it.itemNo}: ${it.message}`)
      else if (!itemPo(it)) out.push(`Item ${it.itemNo}: pick the PO item.`)
      if (!(Number(it.amount) > 0)) out.push(`Item ${it.itemNo}: enter the billed amount.`)
    })
    return out
  }

  const ready = cards.filter((c) => c.tick && !c.saved && problems(c).length === 0)

  async function save() {
    if (ready.length === 0) return
    setBusy(true)
    setError(null)
    setDone(null)
    let saved = 0
    let incomingAdded = 0
    const failures = []
    for (const c of ready) {
      const idx = cards.indexOf(c)
      const { data: bill, error: billErr } = await supabase.from('bills').insert({
        bill_number: c.inv.invoiceNo,
        bill_date: c.inv.date,
        gst_rate: Number(c.gstRate),
        remarks: c.remarks.trim() || null,
        edited_by: user.id,
      }).select('bill_id').single()
      if (billErr) { failures.push(`${c.inv.invoiceNo}: ${billErr.code === '23505' ? 'bill already exists' : billErr.message}`); continue }
      const { error: itemErr } = await supabase.from('bill_items').insert(c.items.map((it) => ({
        bill_id: bill.bill_id,
        po_item_id: itemPo(it).po_item_id,
        qty_kg: it.qty,
        mill_billed_amount: Number(it.amount),
        edited_by: user.id,
      })))
      if (itemErr) {
        await supabase.from('bills').delete().eq('bill_id', bill.bill_id) // never leave a bill without its items
        failures.push(`${c.inv.invoiceNo}: ${itemErr.message} (nothing was saved for this bill)`)
        continue
      }
      saved += 1
      if (c.addIncoming) {
        const incRows = c.items
          .filter((it) => incomingPlan(c, it).action === 'add')
          .map((it) => ({
            product_id: itemPo(it).product_id,
            packets: it.packets,
            po_item_id: itemPo(it).po_item_id,
            remarks: `Bill ${c.inv.invoiceNo}`,
            edited_by: user.id,
          }))
        if (incRows.length) {
          const { error: incErr } = await supabase.from('incoming_stock').insert(incRows)
          if (incErr) failures.push(`${c.inv.invoiceNo}: the bill was saved, but adding it to Incoming Stock failed: ${incErr.message}`)
          else incomingAdded += incRows.length
        }
      }
      patchCard(idx, { saved: true, tick: false })
    }
    setBusy(false)
    if (saved && onSaved) onSaved()
    setDone(saved ? `Saved ${saved} bill${saved === 1 ? '' : 's'} with their items${incomingAdded ? `, and added ${incomingAdded} row${incomingAdded === 1 ? '' : 's'} to Incoming Stock` : ''}.` : null)
    if (failures.length) setError(failures.join(' · '))
  }

  return (
    <div className="panel" style={{ margin: '0.75rem 0' }}>
      <div className="panel-head">
        <h3 style={{ margin: 0 }}>Upload JK invoice PDF</h3>
        {(cards.length > 0 || done || error) && <button type="button" onClick={reset}>Clear</button>}
      </div>
      <p className="hint">
        Reads JK Paper tax invoices on this device (nothing is uploaded) and fills in a bill and its items for each
        invoice in the file. Mill Billed Amount is the item's share of the taxable amount. The items can also be added to Incoming Stock, ready to receive. Nothing is saved until you press Save.
      </p>
      <input ref={fileRef} type="file" accept="application/pdf,.pdf" onChange={onFile} disabled={busy} />
      {busy && <p>Working…</p>}
      {error && <p className="error">{error}</p>}
      {done && <p className="hint">{done}</p>}

      {cards.map((c, i) => {
        const probs = problems(c)
        return (
          <div className="panel" key={c.key} style={{ margin: '0.75rem 0', opacity: c.saved ? 0.7 : 1 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'center' }}>
              <label style={{ display: 'inline-flex', gap: '0.4rem', alignItems: 'center' }}>
                <input type="checkbox" checked={c.tick} disabled={c.saved || c.exists} onChange={(e) => patchCard(i, { tick: e.target.checked })} />
                <strong>Bill {c.inv.invoiceNo}</strong>
              </label>
              <span>{c.inv.date} · SO {c.inv.soNumber}</span>
              <label>GST % <input type="number" step="any" style={{ width: '5rem' }} value={c.gstRate} disabled={c.saved} onChange={(e) => patchCard(i, { gstRate: e.target.value })} /></label>
              <label style={{ display: 'inline-flex', gap: '0.4rem', alignItems: 'center' }}>
                <input type="checkbox" checked={c.addIncoming} disabled={c.saved} onChange={(e) => patchCard(i, { addIncoming: e.target.checked })} />
                Also add to Incoming Stock
              </label>
              <label>Remarks (optional) <input value={c.remarks} disabled={c.saved} onChange={(e) => patchCard(i, { remarks: e.target.value })} /></label>
              {c.saved && <span className="hint">✓ Saved</span>}
            </div>
            <ul className="hint" style={{ listStyle: 'none', paddingLeft: 0, margin: '0.4rem 0' }}>
              {c.inv.checks.map((k, n) => <li key={n} className={k.ok ? '' : 'error'}>{k.ok ? '✓' : '⚠'} {k.text}</li>)}
            </ul>
            <div className="table-scroll">
              <table className="card-table">
                <thead>
                  <tr><th>Item</th><th>Description</th><th>Qty (kg)</th><th>Mill Billed (taxable)</th><th>PO item</th><th>Expected</th><th>Variance</th><th>Incoming Stock</th></tr>
                </thead>
                <tbody>
                  {c.items.map((it, j) => {
                    const po = itemPo(it)
                    const expected = po ? round2(it.qty * Number(po.actual_price_per_kg)) : null
                    const variance = expected !== null ? round2(Number(it.amount) - expected) : null
                    return (
                      <tr key={it.itemNo}>
                        <td data-label="Item">{it.itemNo}</td>
                        <td data-label="Description">{it.name} {it.gsm} · {it.size} cm · {it.reamWeight} kg{it.lines > 1 ? ` · ${it.lines} lines added together` : ''}</td>
                        <td data-label="Qty (kg)">{it.qty}</td>
                        <td data-label="Mill Billed"><input type="number" step="any" style={{ width: '9rem' }} value={it.amount} disabled={c.saved} onChange={(e) => patchItem(i, j, { amount: e.target.value })} /></td>
                        <td data-label="PO item">
                          {it.status === 'error' && <span className="error">{it.message}</span>}
                          {it.status === 'ok' && poLabel(it.po)}
                          {it.status === 'pick' && (
                            <select value={it.pick} disabled={c.saved} onChange={(e) => patchItem(i, j, { pick: e.target.value })}>
                              <option value="">Choose PO item…</option>
                              {it.candidates.map((p) => <option key={p.po_item_id} value={p.po_item_id}>{poLabel(p)} · {p.product_id}</option>)}
                            </select>
                          )}
                        </td>
                        <td data-label="Expected">{expected !== null ? money(expected) : '—'}</td>
                        <td data-label="Variance" className={variance !== null && Math.abs(variance) >= 1 ? 'low-stock' : ''}>{variance !== null ? money(variance) : '—'}</td>
                        <td data-label="Incoming Stock">
                          {(() => {
                            if (!c.addIncoming) return <span className="hint">Not added</span>
                            const plan = incomingPlan(c, it)
                            if (plan.action === 'none') return '—'
                            return (
                              <>
                                {plan.action === 'add' ? <span>Adds {it.packets} packets</span> : <span className="hint">Not added</span>}
                                {plan.note && <div className={plan.other ? 'error' : 'hint'}>{plan.note}</div>}
                                {plan.other && !c.saved && (
                                  <label style={{ display: 'inline-flex', gap: '0.3rem' }}>
                                    <input type="checkbox" checked={it.force} onChange={(e) => patchItem(i, j, { force: e.target.checked })} /> Add anyway
                                  </label>
                                )}
                              </>
                            )
                          })()}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            {probs.length > 0 && <ul className="error" style={{ margin: '0.4rem 0 0', paddingLeft: '1.2rem' }}>{probs.map((p, n) => <li key={n}>{p}</li>)}</ul>}
          </div>
        )
      })}

      {cards.length > 0 && (
        <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
          <button type="button" onClick={save} disabled={busy || ready.length === 0}>
            Save {ready.length} bill{ready.length === 1 ? '' : 's'}
          </button>
          <span className="hint">Only ticked bills with no problems are saved. Each bill is saved with all its items together.</span>
        </div>
      )}
    </div>
  )
}

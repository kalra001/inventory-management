import { useMemo, useState } from 'react'
import { supabase } from '../lib/supabase'
import { todayStr } from '../lib/csv'
import SearchableSelect from './SearchableSelect'

const num = (n) => Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })

// Receive everything that came on one bill/truck in one go: pick the bill, type what actually
// arrived against each item (it starts at the billed packets), and save. Items that came short
// are saved as what arrived; the shortfall is noted on the receipt. Nothing is saved before Save.
export default function ReceiveIncomingBill({ pending, user, onDone }) {
  const [group, setGroup] = useState('')
  const [rows, setRows] = useState([])
  const [date, setDate] = useState(todayStr())
  const [challan, setChallan] = useState('')
  const [vehicle, setVehicle] = useState('')
  const [remarks, setRemarks] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [message, setMessage] = useState(null)

  // open incoming rows grouped by their remarks (e.g. "Bill 112606001899"). Rows with no remarks
  // were not entered from a bill: they are received with the Receive button in the table below.
  const groups = useMemo(() => {
    const map = new Map()
    for (const r of pending) {
      const key = (r.remarks || '').trim()
      if (!key) continue
      if (!map.has(key)) map.set(key, [])
      map.get(key).push(r)
    }
    return [...map.entries()].map(([key, list]) => ({
      key,
      list,
      label: `${key} — ${list.length} item${list.length === 1 ? '' : 's'}, ${num(list.reduce((s, r) => s + Number(r.packets), 0))} packets`,
    }))
  }, [pending])

  function choose(key) {
    setGroup(key)
    setError(null)
    setMessage(null)
    const g = groups.find((x) => x.key === key)
    if (!g) { setRows([]); return }
    setRows(g.list.map((r) => ({
      incoming_id: r.incoming_id,
      product_id: r.product_id,
      label: `${r.products?.product_id ?? r.product_id} — ${r.products?.variety ?? ''}`,
      so: r.purchase_order_items?.purchase_orders?.so_number ?? '',
      po_item_id: r.po_item_id,
      billed: Number(r.packets),
      received: String(r.packets),
      take: true,
      keepOpen: false,
    })))
    setVehicle(g.list[0].vehicle || '')
  }

  function patch(i, p) {
    setRows((rs) => rs.map((r, idx) => (idx === i ? { ...r, ...p } : r)))
  }

  const chosen = groups.find((g) => g.key === group)
  const ticked = rows.filter((r) => r.take)
  const bad = ticked.some((r) => !(Number(r.received) > 0))

  async function save() {
    setError(null)
    setMessage(null)
    if (ticked.length === 0 || bad) return
    const notes = []
    for (const r of ticked) {
      if (Number(r.received) > r.billed) notes.push(`${r.label}: receiving ${num(r.received)}, more than the ${num(r.billed)} billed.`)
    }
    if (!challan.trim()) notes.push('No challan number entered.')
    if (notes.length && !window.confirm(`${notes.join('\n')}\n\nSave anyway?`)) return

    setBusy(true)
    // make sure nobody received these rows in the meantime
    const ids = ticked.map((r) => r.incoming_id)
    const { data: still, error: readErr } = await supabase.from('incoming_stock').select('incoming_id').eq('received', false).in('incoming_id', ids)
    if (readErr) { setBusy(false); setError(readErr.message); return }
    if ((still ?? []).length !== ids.length) { setBusy(false); setError('Some of these items were already received. Refresh the page and check.'); return }

    const groupName = chosen ? chosen.key : ''
    const receipts = ticked.map((r) => {
      const short = Number(r.received) !== r.billed
      const note = short ? `Billed ${num(r.billed)}, received ${num(r.received)}${groupName ? ` (${groupName})` : ''}` : ''
      return {
        product_id: r.product_id,
        date,
        packets: Number(r.received),
        vehicle: vehicle.trim() || null,
        challan_no: challan.trim() || null,
        remarks: [remarks.trim(), note].filter(Boolean).join(' · ') || null,
        po_item_id: r.po_item_id || null,
        edited_by: user.id,
      }
    })
    const { data: saved, error: insErr } = await supabase.from('receipts').insert(receipts).select('receipt_id, product_id, packets')
    if (insErr) { setBusy(false); setError(`Nothing was saved. ${insErr.message}`); return }

    // mark each incoming row received (or shrink it, when you keep the balance open)
    const inOrder = Array.isArray(saved) && saved.length === receipts.length && saved.every((s, i) => s.product_id === receipts[i].product_id && Number(s.packets) === receipts[i].packets)
    let closed = 0
    let kept = 0
    let failed = 0
    if (inOrder) {
      for (let i = 0; i < ticked.length; i++) {
        const r = ticked[i]
        const keep = r.keepOpen && Number(r.received) < r.billed
        const upd = keep
          ? { packets: r.billed - Number(r.received), edited_by: user.id }
          : { received: true, received_date: date, linked_receipt_id: saved[i].receipt_id, edited_by: user.id }
        const { error: updErr } = await supabase.from('incoming_stock').update(upd).eq('incoming_id', r.incoming_id)
        if (updErr) failed += 1
        else if (keep) kept += 1
        else closed += 1
      }
    }
    setBusy(false)
    if (!inOrder) setError('The receipts were saved, but the incoming rows could not be marked received automatically. Use the Receive button on each row, or delete them, so they are not counted twice.')
    else if (failed) setError(`The receipts were saved, but ${failed} incoming row${failed === 1 ? '' : 's'} could not be updated. Check the pending list below.`)
    setMessage(`Saved ${receipts.length} receipt${receipts.length === 1 ? '' : 's'}. ${closed} incoming row${closed === 1 ? '' : 's'} marked received${kept ? `, ${kept} kept open for the balance` : ''}.`)
    setGroup('')
    setRows([])
    setChallan('')
    setRemarks('')
    if (onDone) onDone()
  }

  return (
    <div className="panel" style={{ margin: '1rem 0' }}>
      <div className="panel-head"><h3 style={{ margin: 0 }}>Receive a bill</h3></div>
      <p className="hint">
        Pick the bill, check what actually came against each item, and save. Items that came short are saved as what
        arrived, with the shortfall noted on the receipt. Nothing is saved until you press Save.
      </p>
      <label>Bill
        <SearchableSelect
          options={groups.map((g) => ({ value: g.key, label: g.label }))}
          value={group}
          onChange={choose}
          placeholder={groups.length ? 'Type the bill number to search…' : 'No incoming items with a bill number'}
          disabled={groups.length === 0}
        />
      </label>
      <p className="hint">Lists bills whose items were added to Incoming Stock from the invoice upload. Items entered without a bill number are received with the Receive button in the table below.</p>

      {rows.length > 0 && (
        <>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', margin: '0.6rem 0' }}>
            <label>Received date <input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
            <label>Challan No. <input value={challan} onChange={(e) => setChallan(e.target.value)} /></label>
            <label>Vehicle <input value={vehicle} onChange={(e) => setVehicle(e.target.value)} /></label>
            <label>Remarks <input value={remarks} onChange={(e) => setRemarks(e.target.value)} /></label>
          </div>
          <div className="table-scroll">
            <table className="card-table">
              <thead>
                <tr><th>Receive</th><th>Product</th><th>SO</th><th>Billed</th><th>Received</th><th>Difference</th><th></th></tr>
              </thead>
              <tbody>
                {rows.map((r, i) => {
                  const diff = Number(r.received) - r.billed
                  return (
                    <tr key={r.incoming_id} style={!r.take ? { opacity: 0.55 } : undefined}>
                      <td data-label="Receive"><input type="checkbox" checked={r.take} onChange={(e) => patch(i, { take: e.target.checked })} /></td>
                      <td data-label="Product">{r.label}</td>
                      <td data-label="SO">{r.so}</td>
                      <td data-label="Billed">{num(r.billed)}</td>
                      <td data-label="Received">
                        <input type="number" min="0" step="any" style={{ width: '6rem' }} value={r.received} disabled={!r.take} onChange={(e) => patch(i, { received: e.target.value })} />
                      </td>
                      <td data-label="Difference" className={r.take && diff < 0 ? 'low-stock' : ''}>{r.take && diff !== 0 ? (diff > 0 ? `+${num(diff)}` : num(diff)) : ''}</td>
                      <td data-label="Balance">
                        {r.take && diff < 0 && (
                          <label style={{ display: 'inline-flex', gap: '0.3rem' }}>
                            <input type="checkbox" checked={r.keepOpen} onChange={(e) => patch(i, { keepOpen: e.target.checked })} />
                            Keep the {num(-diff)} balance open
                          </label>
                        )}
                        {!r.take && <span className="hint">Stays in Incoming Stock</span>}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', marginTop: '0.5rem', flexWrap: 'wrap' }}>
            <button type="button" onClick={save} disabled={busy || ticked.length === 0 || bad}>
              {busy ? 'Saving…' : `Save ${ticked.length} receipt${ticked.length === 1 ? '' : 's'}`}
            </button>
            <button type="button" onClick={() => choose('')}>Cancel</button>
            {bad && <span className="error">Every ticked item needs a received amount above 0.</span>}
          </div>
        </>
      )}
      {error && <p className="error">{error}</p>}
      {message && <p className="hint">{message}</p>}
    </div>
  )
}

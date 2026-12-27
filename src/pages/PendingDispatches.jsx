import { useEffect, useMemo, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useRefreshOnReturn } from '../hooks/useRefreshOnReturn'
import { useAuth } from '../hooks/useAuth'
import { todayStr, daysAgoStr, kgOf } from '../lib/csv'

const num = (n) => Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })

// Challans the godown has entered that are not billed yet. Once a challan is billed, put the bill
// number in, tick it and press Dispatch: that records the real dispatch (stock goes down) and takes
// the lines off the pending list.
export default function PendingDispatches() {
  const { user } = useAuth()
  const [rows, setRows] = useState([])
  const [done, setDone] = useState([])
  const [stock, setStock] = useState({}) // product_id -> { in_stock, available }
  const [selected, setSelected] = useState([]) // challan numbers ticked
  const [edits, setEdits] = useState({}) // entry_id -> packets being typed
  const [bill, setBill] = useState('')
  const [dispatchDate, setDispatchDate] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [message, setMessage] = useState(null)

  useEffect(() => { load() }, [])
  useRefreshOnReturn(() => load(true))

  async function load(silent = false) {
    const { data, error: err } = await supabase
      .from('challan_entries')
      .select('entry_id, challan_no, date, vehicle, packets, from_hold_by, hold_packets, flag, product_id, entered_by_user:profiles!entered_by(name), products(product_id, variety, gsm, size_cm, packet_weight)')
      .eq('status', 'pending')
      .order('date', { ascending: true })
      .order('entry_id', { ascending: true })
    if (err) { if (!silent) setError(err.message); return }
    setRows(data ?? [])
    const ids = [...new Set((data ?? []).map((r) => r.product_id))]
    if (ids.length) {
      const { data: st } = await supabase.from('stock_summary').select('product_id, packets_in_stock, packets_available').in('product_id', ids)
      setStock(Object.fromEntries((st ?? []).map((s) => [s.product_id, { inStock: Number(s.packets_in_stock), available: Number(s.packets_available) }])))
    } else setStock({})
    const { data: d } = await supabase
      .from('challan_entries')
      .select('entry_id, challan_no, date, packets, bill_number, products(product_id, variety)')
      .eq('status', 'dispatched')
      .gte('date', daysAgoStr(5))
      .order('entry_id', { ascending: false })
      .limit(100)
    setDone(d ?? [])
  }

  const groups = useMemo(() => {
    const map = new Map()
    for (const r of rows) {
      if (!map.has(r.challan_no)) map.set(r.challan_no, [])
      map.get(r.challan_no).push(r)
    }
    return [...map.entries()].map(([no, lines]) => ({ no, lines }))
  }, [rows])

  const chosenIds = rows.filter((r) => selected.includes(r.challan_no)).map((r) => r.entry_id)
  const totalPending = rows.reduce((s, r) => s + Number(r.packets), 0)

  // does the stock cover what is ticked? (same rule the database applies on dispatch)
  const shortages = useMemo(() => {
    const need = {}
    for (const r of rows) if (selected.includes(r.challan_no)) need[r.product_id] = (need[r.product_id] || 0) + Number(r.packets)
    return Object.entries(need).filter(([pid, n]) => n > (stock[pid]?.inStock ?? 0)).map(([pid, n]) => `${pid}: ${num(n)} to dispatch, only ${num(stock[pid]?.inStock ?? 0)} in stock`)
  }, [rows, selected, stock])

  function toggle(no) {
    setSelected((s) => (s.includes(no) ? s.filter((x) => x !== no) : [...s, no]))
  }

  async function dispatch() {
    setError(null)
    setMessage(null)
    if (chosenIds.length === 0) return
    if (!bill.trim()) { setError('Enter the bill number first.'); return }
    if (!window.confirm(`Dispatch ${chosenIds.length} line${chosenIds.length === 1 ? '' : 's'} on bill ${bill.trim()}? This deducts them from stock.`)) return
    setBusy(true)
    const { data, error: err } = await supabase.rpc('dispatch_challans', { p_entry_ids: chosenIds, p_bill: bill.trim(), p_date: dispatchDate || null })
    setBusy(false)
    if (err) { setError(err.message); return }
    setMessage(`Dispatched ${data} line${data === 1 ? '' : 's'} on bill ${bill.trim()}.`)
    setSelected([])
    setBill('')
    setDispatchDate('')
    load()
  }

  async function savePackets(r) {
    setError(null)
    const value = Number(edits[r.entry_id])
    if (!(value > 0)) { setError('Packets must be above 0.'); return }
    const { error: err } = await supabase.from('challan_entries').update({ packets: value, edited_by: user.id }).eq('entry_id', r.entry_id).eq('status', 'pending')
    if (err) { setError(err.message); return }
    setEdits((e) => { const n = { ...e }; delete n[r.entry_id]; return n })
    load()
  }

  async function cancelLine(r) {
    setError(null)
    if (!window.confirm(`Cancel challan ${r.challan_no}: ${num(r.packets)} packets of ${r.product_id}?`)) return
    let back = false
    if (Number(r.hold_packets) > 0) {
      back = window.confirm(`${num(r.hold_packets)} of these packets came from the hold for ${r.from_hold_by}.\n\nPut them back on hold for ${r.from_hold_by}?\n\nOK = put back on hold, Cancel = do not.`)
    }
    const { error: err } = await supabase.rpc('cancel_challan_entry', { p_entry_id: r.entry_id, p_return_to_hold: back })
    if (err) { setError(err.message); return }
    load()
  }

  return (
    <div className="page">
      <h1>Pending Dispatches</h1>
      <p className="hint">
        Challans entered by the godown that are not billed yet. They already count against available stock.
        After billing, enter the bill number, tick the challans and press Dispatch.
      </p>

      <div className="panel" style={{ margin: '0.75rem 0' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'flex-end' }}>
          <label>Bill number <input value={bill} onChange={(e) => setBill(e.target.value)} /></label>
          <label>Dispatch date (blank = the challan's own date) <input type="date" value={dispatchDate} max={todayStr()} onChange={(e) => setDispatchDate(e.target.value)} /></label>
          <button type="button" onClick={dispatch} disabled={busy || chosenIds.length === 0 || shortages.length > 0}>
            {busy ? 'Dispatching…' : `Dispatch ${selected.length} challan${selected.length === 1 ? '' : 's'}`}
          </button>
        </div>
        {shortages.length > 0 && <p className="error">Not enough stock: {shortages.join(' · ')}</p>}
        <p className="hint">{groups.length} pending challan{groups.length === 1 ? '' : 's'}, {rows.length} line{rows.length === 1 ? '' : 's'}, {num(totalPending)} packets.</p>
        {error && <p className="error">{error}</p>}
        {message && <p className="hint">{message}</p>}
      </div>

      {groups.map((g) => {
        const first = g.lines[0]
        return (
          <div className="panel" key={g.no} style={{ margin: '0.75rem 0' }}>
            <label style={{ display: 'inline-flex', gap: '0.5rem', alignItems: 'center' }}>
              <input type="checkbox" checked={selected.includes(g.no)} onChange={() => toggle(g.no)} />
              <strong>Challan {g.no}</strong>
            </label>
            <span className="hint"> · {first.date}{first.vehicle ? ` · ${first.vehicle}` : ''}{first.entered_by_user?.name ? ` · entered by ${first.entered_by_user.name}` : ''}</span>
            <div className="table-scroll">
              <table className="card-table compact-table">
                <thead>
                  <tr><th>Product</th><th>Packets</th><th>Quantity (kg)</th><th>Stock</th><th>Notes</th><th></th></tr>
                </thead>
                <tbody>
                  {g.lines.map((r) => {
                    const st = stock[r.product_id]
                    const typed = edits[r.entry_id]
                    return (
                      <tr key={r.entry_id}>
                        <td data-label="Product">{r.products?.product_id} — {r.products?.variety}</td>
                        <td data-label="Packets">
                          <input type="number" min="0" step="any" style={{ width: '6rem' }} value={typed ?? r.packets} onChange={(e) => setEdits((x) => ({ ...x, [r.entry_id]: e.target.value }))} />
                          {typed !== undefined && Number(typed) !== Number(r.packets) && <button type="button" onClick={() => savePackets(r)}>Update</button>}
                        </td>
                        <td data-label="Quantity (kg)">{r.products?.packet_weight != null ? num(kgOf(r.packets, r.products.packet_weight)) : ''}</td>
                        <td data-label="Stock" className={st && Number(r.packets) > st.inStock ? 'low-stock' : ''}>
                          {st ? `in stock ${num(st.inStock)}` : ''}
                        </td>
                        <td data-label="Notes">
                          {r.from_hold_by && <span>From hold: <strong>{r.from_hold_by}</strong> ({num(r.hold_packets)} packets). </span>}
                          {r.flag && <span className="error">⚠ {r.flag}. </span>}
                        </td>
                        <td><button type="button" className="danger" onClick={() => cancelLine(r)}>Cancel</button></td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )
      })}
      {groups.length === 0 && <p>No pending challans.</p>}

      <h2>Recently dispatched from challans (last 5 days)</h2>
      <div className="table-scroll">
        <table className="card-table compact-table">
          <thead><tr><th>Date</th><th>Challan No</th><th>Product</th><th>Packets</th><th>Bill</th></tr></thead>
          <tbody>
            {done.map((r) => (
              <tr key={r.entry_id}>
                <td data-label="Date">{r.date}</td>
                <td data-label="Challan No">{r.challan_no}</td>
                <td data-label="Product">{r.products?.product_id} — {r.products?.variety}</td>
                <td data-label="Packets">{r.packets}</td>
                <td data-label="Bill">{r.bill_number}</td>
              </tr>
            ))}
            {done.length === 0 && <tr><td colSpan={5}>Nothing dispatched from challans in the last 5 days.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  )
}

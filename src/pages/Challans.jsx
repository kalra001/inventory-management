import { useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { fetchAll } from '../lib/fetchAll'
import { useRefreshOnReturn } from '../hooks/useRefreshOnReturn'
import { todayStr, kgOf } from '../lib/csv'
import { parsePacketsText } from '../lib/quickEntry'
import { matchesWords } from '../lib/productSearch'
import SearchableSelect from '../components/SearchableSelect'

const num = (n) => Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })
const STATUS_TEXT = { pending: 'With the office', dispatched: 'Dispatched', cancelled: 'Cancelled' }

// what one line shows: empty | incomplete | error | ok
function evalLine(l, byId) {
  const hasPackets = String(l.packets).trim() !== ''
  if (!l.product_id && !hasPackets) return { status: 'empty' }
  if (!l.product_id) return { status: 'incomplete', message: 'Choose the product.' }
  if (!hasPackets) return { status: 'incomplete', message: 'Enter the packets.' }
  const pk = parsePacketsText(l.packets)
  if (pk.error) return { status: 'error', message: pk.error }
  return { status: 'ok', product: byId.get(l.product_id), packets: pk.packets }
}

// The godown's page: for each challan, its number, the vehicle, and the items (product + packets).
// If an item is on hold for a trader it asks before saving. The office bills the challans later
// from Pending Dispatches. A godown login can open nothing else (the database enforces that too).
export default function Challans() {
  const nextId = useRef(1)
  const mkLine = () => ({ id: nextId.current++, product_id: '', packets: '' })
  const mkChallan = () => ({ id: nextId.current++, challan_no: '', vehicle: '', lines: [mkLine()] })

  const [date, setDate] = useState(todayStr())
  const [challans, setChallans] = useState(() => [mkChallan()])
  const [products, setProducts] = useState([])
  const [available, setAvailable] = useState(null) // Set of product ids with stock left; null until known
  const [recent, setRecent] = useState([])
  const [stage, setStage] = useState('edit') // 'edit' | 'holds'
  const [holds, setHolds] = useState([])
  const [answers, setAnswers] = useState({}) // line id -> 'none' | hold_id
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [message, setMessage] = useState(null)

  useEffect(() => { loadProducts(); loadRecent() }, [])
  useRefreshOnReturn(() => { loadProducts(); loadRecent() })

  async function loadProducts() {
    const { data } = await fetchAll(() => supabase
      .from('products')
      .select('product_id, variety, gsm, size_cm, size_in, packet_weight')
      .eq('active', true)
      .order('variety')
      .order('gsm')
      .order('product_id'))
    setProducts(data ?? [])
    // products with nothing left are not offered. If the check fails (e.g. the database update is
    // not installed yet) everything is offered and the database still refuses an empty product on save.
    const { data: ids, error: availErr } = await supabase.rpc('godown_available_products')
    setAvailable(!availErr && Array.isArray(ids) ? new Set(ids) : null)
  }

  async function loadRecent() {
    const since = new Date(Date.now() - 7 * 86400000).toISOString()
    const { data } = await supabase
      .from('challan_entries')
      .select('entry_id, challan_no, date, vehicle, packets, status, from_hold_by, products(product_id, variety, size_cm, gsm, packet_weight)')
      .gte('created_at', since)
      .order('entry_id', { ascending: false })
      .limit(200)
    setRecent(data ?? [])
  }

  const byId = useMemo(() => new Map(products.map((p) => [p.product_id, p])), [products])
  const productOptions = useMemo(() => products
    .filter((p) => !available || available.has(p.product_id))
    .map((p) => ({
      value: p.product_id,
      label: `${p.variety} · ${p.gsm} gsm · ${p.size_cm} cm · ${p.packet_weight} kg`,
      row: p,
    })), [products, available])

  const evaluated = useMemo(
    () => challans.map((c) => ({ ...c, lines: c.lines.map((l) => ({ ...l, r: evalLine(l, byId) })) })),
    [challans, byId]
  )
  const okItems = evaluated.flatMap((c) => c.lines.filter((l) => l.r.status === 'ok').map((l) => ({ c, l })))
  const blockers = evaluated.flatMap((c) => c.lines).filter((l) => !['empty', 'ok'].includes(l.r.status)).length
  const missingNo = evaluated.filter((c) => c.lines.some((l) => l.r.status === 'ok') && !c.challan_no.trim()).length
  const totalPackets = okItems.reduce((s, x) => s + x.l.r.packets, 0)
  const missingVehicle = evaluated.filter((c) => c.lines.some((l) => l.r.status === 'ok') && !c.vehicle.trim()).length
  const canReview = okItems.length > 0 && blockers === 0 && missingNo === 0 && missingVehicle === 0 && !busy

  function patchChallan(cid, patch) {
    setChallans((cs) => cs.map((c) => (c.id === cid ? { ...c, ...patch } : c)))
  }
  function patchLine(cid, lid, patch) {
    setChallans((cs) => cs.map((c) => (c.id === cid ? { ...c, lines: c.lines.map((l) => (l.id === lid ? { ...l, ...patch } : l)) } : c)))
  }
  function addLine(cid) {
    setChallans((cs) => cs.map((c) => (c.id === cid ? { ...c, lines: [...c.lines, mkLine()] } : c)))
  }
  function removeLine(cid, lid) {
    setChallans((cs) => cs.map((c) => {
      if (c.id !== cid) return c
      const lines = c.lines.filter((l) => l.id !== lid)
      return { ...c, lines: lines.length ? lines : [mkLine()] }
    }))
  }
  function removeChallan(cid) {
    setChallans((cs) => (cs.length > 1 ? cs.filter((c) => c.id !== cid) : [mkChallan()]))
  }

  // step 1: find out whether any of these products is on hold; if so, ask before saving
  async function review() {
    if (!canReview) return
    setError(null)
    setMessage(null)
    setBusy(true)
    const ids = [...new Set(okItems.map((x) => x.l.r.product.product_id))]
    const { data, error: holdErr } = await supabase.rpc('godown_open_holds', { p_product_ids: ids })
    if (holdErr) { setBusy(false); setError(holdErr.message); return }
    if (!data || data.length === 0) {
      await submit({})
      return
    }
    setHolds(data)
    setAnswers({})
    setStage('holds')
    setBusy(false)
  }

  // step 2: save the sheet in one go (holds are moved to pending dispatch by the database)
  async function submit(answerMap) {
    setBusy(true)
    setError(null)
    const lines = okItems.map(({ c, l }) => {
      const a = answerMap[l.id]
      return {
        challan_no: c.challan_no.trim(),
        vehicle: c.vehicle.trim(),
        product_id: l.r.product.product_id,
        packets: l.r.packets,
        hold_id: a && a !== 'none' ? Number(a) : null,
      }
    })
    const { data, error: saveErr } = await supabase.rpc('godown_submit_challan', { p_date: date, p_lines: lines })
    setBusy(false)
    if (saveErr) {
      setError(saveErr.message)
      setStage('edit')
      return
    }
    setMessage(`Challan saved: ${data} item${data === 1 ? '' : 's'} (${num(totalPackets)} packets). The office will bill it. You can enter the next challan now.`)
    setChallans([mkChallan()])
    setStage('edit')
    setHolds([])
    setAnswers({})
    loadRecent()
    loadProducts()
  }

  // ---- hold questions ----
  const askItems = okItems.filter(({ l }) => holds.some((h) => h.product_id === l.r.product.product_id))
  const allAnswered = askItems.every(({ l }) => answers[l.id])

  if (stage === 'holds') {
    return (
      <div className="page">
        <h1>Check holds</h1>
        <p className="hint">Some of these items are on hold for a trader. If a challan is for that trader, answer Yes and the hold moves to this challan.</p>
        {askItems.map(({ c, l }) => {
          const options = holds.filter((h) => h.product_id === l.r.product.product_id)
          return (
            <div className="panel" key={l.id} style={{ margin: '0.75rem 0' }}>
              <strong>Challan {c.challan_no.trim()}</strong> · {l.r.product.variety} · {l.r.product.gsm} gsm · {l.r.product.size_cm} cm · {num(l.r.packets)} packets
              {options.map((h) => {
                const use = Math.min(Number(h.packets), l.r.packets)
                const rest = Number(h.packets) - use
                return (
                  <label key={h.hold_id} style={{ display: 'block', margin: '0.5rem 0' }}>
                    <input type="radio" name={`ans-${l.id}`} checked={answers[l.id] === String(h.hold_id)} onChange={() => setAnswers((a) => ({ ...a, [l.id]: String(h.hold_id) }))} />
                    {' '}<strong>Yes</strong>, it is for <strong>{h.held_by}</strong> ({num(h.packets)} packets on hold since {h.held_date}{h.note ? `, note: ${h.note}` : ''}).
                    <span className="hint"> {rest > 0 ? `${num(rest)} packets stay on hold.` : l.r.packets > Number(h.packets) ? `The whole hold is used, the other ${num(l.r.packets - Number(h.packets))} packets are from other stock.` : 'The whole hold is used.'}</span>
                  </label>
                )
              })}
              <label style={{ display: 'block', margin: '0.5rem 0' }}>
                <input type="radio" name={`ans-${l.id}`} checked={answers[l.id] === 'none'} onChange={() => setAnswers((a) => ({ ...a, [l.id]: 'none' }))} />
                {' '}<strong>No</strong>, this is not from a hold.
              </label>
            </div>
          )
        })}
        {error && <p className="error">{error}</p>}
        <div className="qe-actions">
          <button type="button" onClick={() => submit(answers)} disabled={busy || !allAnswered}>{busy ? 'Saving…' : 'Save challans'}</button>
          <button type="button" onClick={() => setStage('edit')} disabled={busy}>Back</button>
          {!allAnswered && <span className="hint">Answer every question to save.</span>}
        </div>
      </div>
    )
  }

  return (
    <div className="page">
      <h1>Challans</h1>
      <p className="hint">Enter one challan at a time: its number, the vehicle, and the items. Press Save, then enter the next one. The office bills them afterwards.</p>

      {available && <p className="hint">Only products that have stock are listed. If a product you loaded is missing, tell the office.</p>}

      <div className="qe-top">
        <label className="qe-inline">Date <input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
      </div>

      <div className="qe-sheet" style={{ maxWidth: '60rem' }}>
        {evaluated.map((c) => (
          <div className="panel qe-challan" key={c.id}>
            <div className="qe-challan-head">
              <label>Challan No.
                <input value={c.challan_no} onChange={(e) => patchChallan(c.id, { challan_no: e.target.value })} />
              </label>
              <label>Vehicle
                <input value={c.vehicle} onChange={(e) => patchChallan(c.id, { vehicle: e.target.value })} />
              </label>
            </div>
            {c.lines.some((l) => l.r.status === 'ok') && !c.challan_no.trim() && <p className="error qe-note">Enter the challan number.</p>}
            {c.lines.some((l) => l.r.status === 'ok') && !c.vehicle.trim() && <p className="error qe-note">Enter the vehicle number.</p>}

            {c.lines.map((l) => (
              <div className="qe-line" key={l.id}>
                <div className="ch-line">
                  <SearchableSelect
                    options={productOptions}
                    value={l.product_id}
                    onChange={(v) => patchLine(c.id, l.id, { product_id: String(v) })}
                    placeholder="Product: type e.g. ultima 300 58.5"
                    filter={(o, text) => matchesWords(`${o.label} ${o.row.product_id}`, text)}
                  />
                  <input
                    value={l.packets}
                    onChange={(e) => patchLine(c.id, l.id, { packets: e.target.value })}
                    placeholder="Packets (e.g. 67 or 22x3+1x1)"
                    inputMode="text"
                    autoComplete="off"
                  />
                  <button type="button" onClick={() => removeLine(c.id, l.id)} title="Remove this item">✕</button>
                </div>
                {l.r.status === 'incomplete' && <p className="hint qe-note">{l.r.message}</p>}
                {l.r.status === 'error' && <p className="error qe-note">{l.r.message}</p>}
                {l.r.status === 'ok' && (
                  <p className="qe-note qe-ok">
                    ✓ <strong>{num(l.r.packets)} packets</strong>
                    {l.r.product.packet_weight != null && ` (${num(kgOf(l.r.packets, l.r.product.packet_weight))} kg)`}
                  </p>
                )}
              </div>
            ))}
            <button type="button" onClick={() => addLine(c.id)}>+ Add item</button>
          </div>
        ))}

        <div className="qe-actions">
          <button type="button" onClick={() => { setChallans([mkChallan()]); setError(null); setMessage(null) }}>Clear</button>
        </div>

        <div className="panel qe-summary">
          <strong>{okItems.length} item{okItems.length === 1 ? '' : 's'} ready · {num(totalPackets)} packets</strong>
          {blockers > 0 && <span className="error"> · {blockers} item{blockers === 1 ? '' : 's'} need attention</span>}
          <div>
            <button type="button" onClick={review} disabled={!canReview}>
              {busy ? 'Checking…' : `Save challan (${okItems.length} item${okItems.length === 1 ? '' : 's'})`}
            </button>
          </div>
          {error && <p className="error">{error}</p>}
          {message && <p className="hint">{message}</p>}
        </div>
      </div>

      <h2>Your recent challans (last 7 days)</h2>
      <div className="table-scroll">
        <table className="card-table compact-table">
          <thead>
            <tr><th>Date</th><th>Challan No</th><th>Product</th><th>Packets</th><th>Vehicle</th><th>Status</th></tr>
          </thead>
          <tbody>
            {recent.map((r) => (
              <tr key={r.entry_id}>
                <td data-label="Date">{r.date}</td>
                <td data-label="Challan No">{r.challan_no}</td>
                <td data-label="Product">{r.products?.variety} · {r.products?.gsm} gsm · {r.products?.size_cm} cm · {r.products?.packet_weight} kg</td>
                <td data-label="Packets">{r.packets}{r.from_hold_by ? ' (from hold)' : ''}</td>
                <td data-label="Vehicle">{r.vehicle}</td>
                <td data-label="Status">{STATUS_TEXT[r.status] ?? r.status}</td>
              </tr>
            ))}
            {recent.length === 0 && <tr><td colSpan={6}>No challans entered in the last 7 days.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  )
}

import { useEffect, useMemo, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { fetchAll } from '../lib/fetchAll'
import { useRefreshOnReturn } from '../hooks/useRefreshOnReturn'
import { useAuth } from '../hooks/useAuth'
import { rowsToCsv, downloadCsv, addMonths, todayStr, kgOf } from '../lib/csv'
import SearchableSelect from '../components/SearchableSelect'
import { matchesSearch } from '../lib/productSearch'

const emptyForm = { product_id: '', date: todayStr(), packets: '', vehicle: '', challan_no: '', remarks: '', po_id: '', po_item_id: '' }

const REPORT_COLUMNS = [
  { label: 'SO Number', value: (r) => r.purchase_order_items?.purchase_orders?.so_number },
  { label: 'Date', value: (r) => r.date },
  { label: 'Product ID', value: (r) => r.products?.product_id },
  { label: 'Variety', value: (r) => r.products?.variety },
  { label: 'GSM', value: (r) => r.products?.gsm },
  { label: 'Size (cm)', value: (r) => r.products?.size_cm },
  { label: 'Size (in)', value: (r) => r.products?.size_in },
  { label: 'Packet Weight', value: (r) => r.products?.packet_weight },
  { label: 'Packets', value: (r) => r.packets },
  { label: 'Quantity (kg)', value: (r) => (r.products?.packet_weight != null ? kgOf(r.packets, r.products.packet_weight) : '') },
  { label: 'Vehicle', value: (r) => r.vehicle },
  { label: 'Challan No', value: (r) => r.challan_no },
  { label: 'Remarks', value: (r) => r.remarks },
  { label: 'Edited By', value: (r) => r.profiles?.name },
]

export default function Receipts() {
  const { user, isAdmin } = useAuth()
  const location = useLocation()
  const navigate = useNavigate()
  const [products, setProducts] = useState([])
  const [pos, setPos] = useState([])
  const [poItems, setPoItems] = useState([])
  const [recent, setRecent] = useState([])
  const [form, setForm] = useState(emptyForm)
  const [error, setError] = useState(null)
  const [submitting, setSubmitting] = useState(false)
  const [editingId, setEditingId] = useState(null)
  const [fromIncomingId, setFromIncomingId] = useState(null)
  const [reportFrom, setReportFrom] = useState(todayStr())
  const [reportTo, setReportTo] = useState(todayStr())
  const [reportError, setReportError] = useState(null)
  const [reportBusy, setReportBusy] = useState(false)

  const productOptions = useMemo(
    () => products.map((p) => ({
      value: p.product_id,
      label: `${p.product_id} — ${p.variety}${p.active ? '' : ' (archived)'}`,
      row: p,
    })),
    [products]
  )

  const poOptions = useMemo(
    () => [{ value: 'none', label: 'No PO' }, ...pos.map((po) => ({ value: po.po_id, label: `${po.so_number} (${po.po_number})` }))],
    [pos]
  )

  // both '' (nothing picked yet) and 'none' (explicitly "No PO") mean no PO linked
  const hasPo = form.po_id && form.po_id !== 'none'

  const poItemOptions = useMemo(
    () => poItems.map((i) => ({
      value: i.po_item_id,
      label: `${i.product_id} — ${i.variety} (balance ${i.balance_kg} kg)${i.closed ? ' (closed)' : ''}`,
    })),
    [poItems]
  )

  useEffect(() => {
    loadProducts()
    loadPos()
    loadRecent()
  }, [])

  useRefreshOnReturn(() => {
    loadProducts()
    loadPos()
    loadRecent(true)
  })

  useEffect(() => {
    if (location.state?.fromIncomingId) {
      setForm((f) => ({
        ...f,
        product_id: location.state.product_id,
        packets: String(location.state.packets),
        vehicle: location.state.vehicle || '',
        po_id: location.state.po_id || '',
        po_item_id: location.state.po_item_id || '',
      }))
      setFromIncomingId(location.state.fromIncomingId)
      navigate(location.pathname, { replace: true, state: null })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.state])

  useEffect(() => {
    if (!hasPo) {
      setPoItems([])
      return
    }
    supabase
      .from('po_item_status')
      .select('po_item_id, product_id, variety, ordered_qty_kg, received_kg, balance_kg, closed')
      .eq('po_id', form.po_id)
      .then(({ data }) => setPoItems(data ?? []))
  }, [form.po_id])

  async function loadProducts() {
    const { data } = await fetchAll(() => supabase.from('products').select('product_id, variety, gsm, size_cm, size_in, active').order('variety').order('product_id'))
    setProducts(data ?? [])
  }

  async function loadPos() {
    // only POs whose SO number has arrived — this page works by SO number only
    const { data } = await fetchAll(() => supabase
      .from('purchase_orders')
      .select('po_id, po_number, so_number')
      .not('so_number', 'is', null)
      .order('so_number')
      .order('po_id'))
    setPos(data ?? [])
  }

  async function loadRecent(silent = false) {
    const { data, error } = await supabase
      .from('receipts')
      .select('receipt_id, date, packets, vehicle, challan_no, remarks, product_id, po_item_id, products(product_id, variety, size_cm, size_in, packet_weight), profiles(name), purchase_order_items(po_id, purchase_orders(so_number))')
      .order('receipt_id', { ascending: false })
      .limit(25)
    if (error) { if (!silent) setError(error.message) }
    else setRecent(data)
  }

  function updateField(field, value) {
    setForm((f) => ({ ...f, [field]: value }))
  }

  function selectPo(poId) {
    // clear any PO-item selection carried over from a previously chosen PO
    setForm((f) => ({ ...f, po_id: poId, po_item_id: '' }))
  }

  function selectPoItem(poItemId) {
    const item = poItems.find((i) => String(i.po_item_id) === String(poItemId))
    setForm((f) => ({ ...f, po_item_id: poItemId, product_id: item ? item.product_id : f.product_id }))
  }

  function startEdit(r) {
    setEditingId(r.receipt_id)
    setForm({
      product_id: r.product_id,
      date: r.date,
      packets: String(r.packets),
      vehicle: r.vehicle || '',
      challan_no: r.challan_no || '',
      remarks: r.remarks || '',
      po_id: r.purchase_order_items?.po_id ? String(r.purchase_order_items.po_id) : '',
      po_item_id: r.po_item_id ? String(r.po_item_id) : '',
    })
  }

  function cancelEdit() {
    setEditingId(null)
    setFromIncomingId(null)
    setForm(emptyForm)
  }

  async function deleteReceipt(receiptId) {
    if (!window.confirm('Permanently delete this receipt? This cannot be undone.')) return
    setError(null)
    const { error } = await supabase.from('receipts').delete().eq('receipt_id', receiptId)
    if (error) {
      setError(
        error.code === '23503'
          ? 'Cannot delete this receipt — it is linked from an incoming stock entry that was received against it. Clear that link in Supabase (set its linked_receipt_id to null) first, then try again.'
          : error.message
      )
      return
    }
    loadRecent()
  }

  async function handleSubmit(e) {
    e.preventDefault()
    setSubmitting(true)
    setError(null)
    const payload = {
      product_id: form.product_id,
      date: form.date,
      packets: Number(form.packets),
      vehicle: form.vehicle || null,
      challan_no: form.challan_no || null,
      remarks: form.remarks || null,
      po_item_id: form.po_item_id || null,
      edited_by: user.id,
    }
    const { data: savedReceipt, error } = editingId
      ? await supabase.from('receipts').update(payload).eq('receipt_id', editingId).select().single()
      : await supabase.from('receipts').insert(payload).select().single()

    if (error) {
      setSubmitting(false)
      setError(error.message)
      return
    }

    if (!editingId && fromIncomingId) {
      const { error: incomingError } = await supabase
        .from('incoming_stock')
        .update({
          received: true,
          received_date: todayStr(),
          linked_receipt_id: savedReceipt.receipt_id,
          edited_by: user.id,
        })
        .eq('incoming_id', fromIncomingId)
      if (incomingError) {
        setSubmitting(false)
        setError(`Receipt recorded, but failed to mark the incoming stock as received: ${incomingError.message}`)
        return
      }
    }

    setSubmitting(false)
    setEditingId(null)
    setFromIncomingId(null)
    setForm({ ...emptyForm, date: form.date })
    loadRecent()
  }

  async function handleDownloadReport(e) {
    e.preventDefault()
    setReportError(null)

    if (!reportFrom || !reportTo) {
      setReportError('Pick both a from and to date.')
      return
    }
    if (reportTo < reportFrom) {
      setReportError('To date must be on or after the from date.')
      return
    }
    if (reportTo > addMonths(reportFrom, 2)) {
      setReportError('Date range cannot exceed 2 months.')
      return
    }

    setReportBusy(true)
    const { data, error } = await fetchAll(() => supabase
      .from('receipts')
      .select('receipt_id, date, packets, vehicle, challan_no, remarks, products(product_id, variety, gsm, size_cm, size_in, packet_weight), profiles(name), purchase_order_items(po_id, purchase_orders(so_number))')
      .gte('date', reportFrom)
      .lte('date', reportTo)
      .order('date', { ascending: true })
      .order('receipt_id', { ascending: true }))
    setReportBusy(false)

    if (error) {
      setReportError(error.message)
      return
    }
    downloadCsv(`receipts-${reportFrom}-to-${reportTo}.csv`, rowsToCsv(data, REPORT_COLUMNS))
  }

  return (
    <div className="page">
      <h1>Receipts (incoming stock)</h1>

      {fromIncomingId && (
        <p className="hint">
          Receiving incoming stock — submitting this will mark it as received.{' '}
          <button type="button" onClick={() => { setFromIncomingId(null); setForm(emptyForm) }}>Cancel</button>
        </p>
      )}

      <form className="stack-form" onSubmit={handleSubmit}>
        <label>
          Purchase Order (optional)
          <SearchableSelect
            options={poOptions}
            value={form.po_id}
            onChange={selectPo}
            placeholder="Type to search…"
            className="narrow"
          />
        </label>
        {hasPo && (
          <label>
            PO Item
            <SearchableSelect
              options={poItemOptions}
              value={form.po_item_id}
              onChange={selectPoItem}
              placeholder="Type to search…"
            />
          </label>
        )}
        <label>
          Product
          <SearchableSelect
            options={productOptions}
            filter={(o, text) => matchesSearch(o.row, text)}
            value={form.product_id}
            onChange={(v) => updateField('product_id', v)}
            placeholder="Type to search…"
            required
          />
        </label>
        <label>
          Date
          <input type="date" value={form.date} onChange={(e) => updateField('date', e.target.value)} required />
        </label>
        <label>
          Packets
          <input type="number" min="0.01" step="any" value={form.packets} onChange={(e) => updateField('packets', e.target.value)} required />
        </label>
        <label>
          Vehicle
          <input value={form.vehicle} onChange={(e) => updateField('vehicle', e.target.value)} />
        </label>
        <label>
          Challan No
          <input value={form.challan_no} onChange={(e) => updateField('challan_no', e.target.value)} />
        </label>
        <label>
          Remarks
          <input value={form.remarks} onChange={(e) => updateField('remarks', e.target.value)} />
        </label>
        <button type="submit" disabled={submitting}>
          {submitting ? 'Saving…' : editingId ? 'Update receipt' : 'Record receipt'}
        </button>
        {editingId && <button type="button" onClick={cancelEdit}>Cancel</button>}
      </form>

      {error && <p className="error">{error}</p>}

      <h2>Download report</h2>
      <form className="inline-form" onSubmit={handleDownloadReport}>
        <label>
          From
          <input type="date" value={reportFrom} max={reportTo} onChange={(e) => setReportFrom(e.target.value)} required />
        </label>
        <label>
          To
          <input type="date" value={reportTo} min={reportFrom} max={addMonths(reportFrom, 2)} onChange={(e) => setReportTo(e.target.value)} required />
        </label>
        <button type="submit" disabled={reportBusy}>{reportBusy ? 'Preparing…' : 'Download CSV'}</button>
      </form>
      {reportError && <p className="error">{reportError}</p>}
      <p className="hint">Date range is limited to 2 months.</p>

      <h2>Recent receipts</h2>
      <div className="table-scroll">
        <table className="card-table compact-table">
          <thead>
            <tr>
              <th>SO Number</th><th>Date</th><th>Product</th><th>Size (cm)</th><th>Size (in)</th><th>Packet Wt</th><th>Packets</th><th>Quantity (kg)</th><th>Vehicle</th><th>Challan No</th><th>Remarks</th><th>Edited By</th><th></th><th></th>
            </tr>
          </thead>
          <tbody>
            {recent.map((r) => (
              <tr key={r.receipt_id}>
                <td data-label="SO Number">{r.purchase_order_items?.purchase_orders?.so_number}</td>
                <td data-label="Date">{r.date}</td>
                <td data-label="Product">{r.products?.product_id} — {r.products?.variety}</td>
                <td data-label="Size (cm)">{r.products?.size_cm}</td>
                <td data-label="Size (in)">{r.products?.size_in}</td>
                <td data-label="Packet Wt">{r.products?.packet_weight}</td>
                <td data-label="Packets">{r.packets}</td>
                <td data-label="Quantity (kg)">{r.products?.packet_weight != null ? kgOf(r.packets, r.products.packet_weight) : ''}</td>
                <td data-label="Vehicle">{r.vehicle}</td>
                <td data-label="Challan No">{r.challan_no}</td>
                <td data-label="Remarks">{r.remarks}</td>
                <td data-label="Edited By">{r.profiles?.name}</td>
                <td><button type="button" onClick={() => startEdit(r)}>Edit</button></td>
                <td>{isAdmin && <button type="button" className="danger" onClick={() => deleteReceipt(r.receipt_id)}>Delete</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

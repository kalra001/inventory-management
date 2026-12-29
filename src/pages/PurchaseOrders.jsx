import { useEffect, useMemo, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { fetchAll } from '../lib/fetchAll'
import { useRefreshOnReturn } from '../hooks/useRefreshOnReturn'
import { useAuth } from '../hooks/useAuth'
import { rowsToCsv, downloadCsv, todayStr } from '../lib/csv'
import { ORDER_LIST_KEY } from '../lib/orderSheet'
import SearchableSelect from '../components/SearchableSelect'
import PoPdfUpload from '../components/PoPdfUpload'

const COMPANIES = ['Kalra Paper Impex', 'Reliable Papers']
const SOURCES = ['JK Paper CPM', 'JK Paper QSC']

const STATUS_COLUMNS = [
  { label: 'PO Number', value: (r) => r.po_number },
  { label: 'SO Number', value: (r) => r.so_number },
  { label: 'Company', value: (r) => r.company },
  { label: 'Source', value: (r) => r.source },
  { label: 'Ship To', value: (r) => r.ship_to },
  { label: 'Order Placed', value: (r) => r.order_placed_date },
  { label: 'SO Date', value: (r) => r.so_date },
  { label: 'Product ID', value: (r) => r.product_id },
  { label: 'Variety', value: (r) => r.variety },
  { label: 'GSM', value: (r) => r.gsm },
  { label: 'Size (cm)', value: (r) => r.size_cm },
  { label: 'Size (in)', value: (r) => r.size_in },
  { label: 'NSR Rate', value: (r) => r.nsr_rate },
  { label: 'Actual Price/kg', value: (r) => r.actual_price_per_kg },
  { label: 'Ordered (kg)', value: (r) => r.ordered_qty_kg },
  { label: 'Received (kg)', value: (r) => r.received_kg },
  { label: 'Balance (kg)', value: (r) => r.balance_kg },
  { label: 'Addl Disc Ack No.', value: (r) => r.additional_discount_ack_number },
  { label: 'Addl Disc Ack Date', value: (r) => r.additional_discount_ack_date },
  { label: 'Closed', value: (r) => (r.closed ? 'Yes' : 'No') },
]

const emptyPoForm = { so_number: '', order_placed_date: todayStr(), so_date: '', company: '', source: '', ship_to: '', remarks: '' }
const emptyItemRow = {
  product_id: '',
  ordered_qty_kg: '',
  nsr_rate: '',
  cash_discount_pct: '2',
  customer_discount_per_kg: '0',
  additional_discount_per_kg: '0',
  additional_discount_ack_number: '',
  additional_discount_ack_date: '',
  freight_per_kg: '0',
  insurance_per_kg: '0.070',
  qsc_incidental_per_kg: '0',
  qsc_freight_discount_per_kg: '0',
}

// the rate/discount boxes of an item. Typing one in the first item copies it to the other items,
// except those the user has already changed to something else (see updateItemRow).
const RATE_FIELDS = [
  'nsr_rate', 'cash_discount_pct', 'customer_discount_per_kg', 'additional_discount_per_kg',
  'additional_discount_ack_number', 'additional_discount_ack_date', 'freight_per_kg', 'insurance_per_kg',
  'qsc_incidental_per_kg', 'qsc_freight_discount_per_kg',
]

function itemPayload(row) {
  return {
    product_id: row.product_id,
    ordered_qty_kg: Number(row.ordered_qty_kg),
    nsr_rate: row.nsr_rate ? Number(row.nsr_rate) : null,
    cash_discount_pct: Number(row.cash_discount_pct || 0),
    customer_discount_per_kg: Number(row.customer_discount_per_kg || 0),
    additional_discount_per_kg: Number(row.additional_discount_per_kg || 0),
    additional_discount_ack_number: row.additional_discount_ack_number || null,
    additional_discount_ack_date: row.additional_discount_ack_date || null,
    freight_per_kg: Number(row.freight_per_kg || 0),
    insurance_per_kg: Number(row.insurance_per_kg || 0),
    qsc_incidental_per_kg: Number(row.qsc_incidental_per_kg || 0),
    qsc_freight_discount_per_kg: Number(row.qsc_freight_discount_per_kg || 0),
  }
}

export default function PurchaseOrders() {
  const { user } = useAuth()
  const [products, setProducts] = useState([])
  const [pos, setPos] = useState([])
  const [statusRows, setStatusRows] = useState([])
  const [showClosed, setShowClosed] = useState(false)
  const [poListSearch, setPoListSearch] = useState('')
  const [statusSearch, setStatusSearch] = useState('')
  const [poForm, setPoForm] = useState(emptyPoForm)
  const [itemRows, setItemRows] = useState([{ ...emptyItemRow }])
  const [addItemPoId, setAddItemPoId] = useState('')
  const [newItem, setNewItem] = useState({ ...emptyItemRow })
  const [addItemBusy, setAddItemBusy] = useState(false)
  const [editingPoItemId, setEditingPoItemId] = useState(null)
  const [editingPoId, setEditingPoId] = useState(null)
  const [poNumberPreview, setPoNumberPreview] = useState(null)
  const [error, setError] = useState(null)
  const [submitting, setSubmitting] = useState(false)
  const location = useLocation()
  const navigate = useNavigate()
  const [prefillNote, setPrefillNote] = useState(null)
  const [fromPlanner, setFromPlanner] = useState(false)
  const [syncRates, setSyncRates] = useState(true)
  const [pdfIssues, setPdfIssues] = useState([])
  const [onlyNoSo, setOnlyNoSo] = useState(false)

  // arriving from the Order Planner: fill the new-PO item rows; nothing is saved until Save PO
  useEffect(() => {
    const items = location.state?.fromPlanner
    if (items?.length) {
      setItemRows(items.map((i) => ({ ...emptyItemRow, product_id: i.product_id, ordered_qty_kg: String(i.ordered_qty_kg) })))
      setFromPlanner(true)
      setPrefillNote(`${items.length} item${items.length === 1 ? '' : 's'} filled in from the Order Planner. Choose the company, mill unit and ship-to, add the rates, then click Create Purchase Order. Nothing is saved until you do.`)
      navigate(location.pathname, { replace: true, state: null })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.state])

  const productOptions = useMemo(
    () => products.map((p) => ({
      value: p.product_id,
      label: `${p.product_id} — ${p.variety}${p.active ? '' : ' (archived)'}`,
    })),
    [products]
  )

  const poOptions = useMemo(
    () => pos.map((po) => ({ value: po.po_id, label: `${po.po_number} — ${po.so_number || 'no SO yet'}` })),
    [pos]
  )

  useEffect(() => {
    loadProducts()
    loadPos()
    loadStatus()
  }, [])

  useRefreshOnReturn(() => {
    loadProducts()
    loadPos()
    loadStatus(true)
  })

  // preview-only — the real number is assigned atomically when the PO is
  // actually saved, so this can in rare cases be off by one if someone
  // else creates a PO in the same financial year at the same moment
  useEffect(() => {
    if (editingPoId || !poForm.order_placed_date) return
    supabase.rpc('peek_next_po_number', { order_date: poForm.order_placed_date })
      .then(({ data, error }) => {
        if (!error) setPoNumberPreview(data)
      })
  }, [poForm.order_placed_date, editingPoId])

  async function loadProducts() {
    const { data } = await fetchAll(() => supabase.from('products').select('product_id, variety, active, gsm, size_cm, packet_weight').order('variety').order('product_id'))
    setProducts(data ?? [])
  }

  async function loadPos() {
    const { data } = await fetchAll(() => supabase
      .from('purchase_orders')
      .select('po_id, po_number, so_number, order_placed_date, so_date, company, source, ship_to, remarks')
      .order('po_id', { ascending: false }))
    setPos(data ?? [])
  }

  async function loadStatus(silent = false) {
    const { data, error } = await fetchAll(() => supabase
      .from('po_item_status')
      .select('*')
      .order('so_number', { ascending: true })
      .order('product_id', { ascending: true })
      .order('po_item_id', { ascending: true }))
    if (error) { if (!silent) setError(error.message) }
    else setStatusRows(data)
  }

  function updatePoField(field, value) {
    setPoForm((f) => ({ ...f, [field]: value }))
  }

  function updateItemRow(index, field, value) {
    setItemRows((rows) => {
      const old = rows[index]?.[field]
      // the first item sets the rates for the rest: other items still holding the value it had
      // (never changed by hand) follow it. Typing in any other item changes only that item.
      const share = syncRates && index === 0 && RATE_FIELDS.includes(field)
      return rows.map((row, i) => (i === index || (share && row[field] === old) ? { ...row, [field]: value } : row))
    })
  }

  // a new item starts with the same rates as the first one
  function addItemRow() {
    setItemRows((rows) => {
      const first = rows[0]
      const rates = first && syncRates ? Object.fromEntries(RATE_FIELDS.map((f) => [f, first[f]])) : {}
      return [...rows, { ...emptyItemRow, ...rates }]
    })
  }

  // force one item's rates onto all the others
  function copyRatesToAll(index) {
    setItemRows((rows) => rows.map((row) => ({ ...row, ...Object.fromEntries(RATE_FIELDS.map((f) => [f, rows[index][f]])) })))
  }

  // a purchase order PDF: date, company/source/ship-to and the item rows; nothing is saved
  function fillFromPdf(r) {
    setPoForm((f) => ({
      ...f,
      so_number: r.soNumber || f.so_number,
      order_placed_date: r.docDate || f.order_placed_date,
      company: r.company || f.company,
      source: r.source || f.source,
      ship_to: r.shipTo || f.ship_to,
    }))
    setItemRows(r.rows.map((row) => ({ ...emptyItemRow, ...row })))
    setFromPlanner(false)
    const dup = r.soNumber ? pos.find((p) => String(p.so_number ?? '').trim() === r.soNumber) : null
    setPdfIssues(dup ? [...r.issues, `SO ${r.soNumber} is already in the app on ${dup.po_number}. Check before saving a second one.`] : r.issues)
    setPrefillNote(`Read from the PDF: ${r.summary}${r.soNumber ? `, SO ${r.soNumber}` : ''}. Plant: ${r.plant}. Check the company, source and ship-to, then enter the rates and discounts (they are not taken from the PDF). Nothing is saved until you click Create Purchase Order.`)
  }

  function removeItemRow(index) {
    setItemRows((rows) => rows.filter((_, i) => i !== index))
  }

  function startEditPo(po) {
    setEditingPoId(po.po_id)
    setPoForm({
      so_number: po.so_number || '',
      order_placed_date: po.order_placed_date,
      so_date: po.so_date || '',
      company: po.company || '',
      source: po.source || '',
      ship_to: po.ship_to || '',
      remarks: po.remarks || '',
    })
  }

  function cancelEditPo() {
    setEditingPoId(null)
    setPoForm(emptyPoForm)
  }

  async function handleSavePO(e) {
    e.preventDefault()
    setError(null)

    const poPayload = {
      so_number: poForm.so_number.trim() || null,
      order_placed_date: poForm.order_placed_date,
      so_date: poForm.so_date || null,
      company: poForm.company || null,
      source: poForm.source || null,
      ship_to: poForm.ship_to || null,
      remarks: poForm.remarks || null,
      edited_by: user.id,
    }

    if (editingPoId) {
      setSubmitting(true)
      const { error } = await supabase.from('purchase_orders').update(poPayload).eq('po_id', editingPoId)
      setSubmitting(false)
      if (error) {
        setError(error.message)
        return
      }
      setEditingPoId(null)
      setPoForm(emptyPoForm)
      loadPos()
      loadStatus()
      return
    }

    const validItems = itemRows.filter((r) => r.product_id && r.ordered_qty_kg)
    if (validItems.length === 0) {
      setError('Enter at least one item with a product and ordered quantity.')
      return
    }

    setSubmitting(true)
    const { data: po, error: poError } = await supabase
      .from('purchase_orders')
      .insert(poPayload)
      .select()
      .single()

    if (poError) {
      setSubmitting(false)
      setError(poError.message)
      return
    }

    const { error: itemsError } = await supabase.from('purchase_order_items').insert(
      validItems.map((r) => ({
        po_id: po.po_id,
        ...itemPayload(r),
        edited_by: user.id,
      }))
    )
    setSubmitting(false)

    if (itemsError) {
      setError(itemsError.message)
      return
    }

    setPoForm(emptyPoForm)
    setItemRows([{ ...emptyItemRow }])
    loadPos()
    loadStatus()

    // this PO came from the Order Planner's list: it is ordered now, so empty that list
    // (only after a fully successful save; a failed save returned above and keeps the list)
    if (fromPlanner) {
      try {
        sessionStorage.removeItem(ORDER_LIST_KEY)
      } catch {
        /* storage blocked: nothing to clear */
      }
      setFromPlanner(false)
    }
    setPrefillNote(null)
    setPdfIssues([])
  }

  function startEditItem(r) {
    setEditingPoItemId(r.po_item_id)
    setAddItemPoId(String(r.po_id))
    setNewItem({
      product_id: r.product_id,
      ordered_qty_kg: String(r.ordered_qty_kg),
      nsr_rate: r.nsr_rate != null ? String(r.nsr_rate) : '',
      cash_discount_pct: String(r.cash_discount_pct),
      customer_discount_per_kg: String(r.customer_discount_per_kg),
      additional_discount_per_kg: String(r.additional_discount_per_kg),
      additional_discount_ack_number: r.additional_discount_ack_number || '',
      additional_discount_ack_date: r.additional_discount_ack_date || '',
      freight_per_kg: String(r.freight_per_kg),
      insurance_per_kg: String(r.insurance_per_kg),
      qsc_incidental_per_kg: String(r.qsc_incidental_per_kg),
      qsc_freight_discount_per_kg: String(r.qsc_freight_discount_per_kg),
    })
  }

  function cancelEditItem() {
    setEditingPoItemId(null)
    setAddItemPoId('')
    setNewItem({ ...emptyItemRow })
  }

  async function handleAddItem(e) {
    e.preventDefault()
    setError(null)

    if (!addItemPoId || !newItem.product_id || !newItem.ordered_qty_kg) {
      setError('Pick an SO number, product, and ordered quantity.')
      return
    }

    setAddItemBusy(true)
    const payload = {
      po_id: addItemPoId,
      ...itemPayload(newItem),
      edited_by: user.id,
    }
    const { error } = editingPoItemId
      ? await supabase.from('purchase_order_items').update(payload).eq('po_item_id', editingPoItemId)
      : await supabase.from('purchase_order_items').insert(payload)
    setAddItemBusy(false)

    if (error) {
      setError(error.message)
      return
    }
    const wasEditing = editingPoItemId !== null
    setEditingPoItemId(null)
    if (wasEditing) setAddItemPoId('')
    setNewItem({ ...emptyItemRow })
    loadStatus()
  }

  async function closeItem(poItemId) {
    if (!window.confirm('Close this item? It will stop showing as pending regardless of remaining balance.')) return
    const { error } = await supabase
      .from('purchase_order_items')
      .update({ closed: true, closed_date: todayStr(), closed_by: user.id })
      .eq('po_item_id', poItemId)
    if (error) setError(error.message)
    else loadStatus()
  }

  function matchesPoSearch(poNumber, soNumber, query) {
    if (!query) return true
    const q = query.trim().toLowerCase()
    return (poNumber || '').toLowerCase().includes(q) || (soNumber || '').toLowerCase().includes(q)
  }

  // POs still waiting for their SO number, oldest first
  const waitingSo = pos
    .filter((po) => !String(po.so_number ?? '').trim())
    .map((po) => ({ ...po, days: Math.max(0, Math.round((Date.parse(todayStr()) - Date.parse(po.order_placed_date)) / 86400000)) }))
    .sort((a, b) => b.days - a.days)
  const filteredPos = (onlyNoSo ? waitingSo : pos).filter((po) => matchesPoSearch(po.po_number, po.so_number, poListSearch))

  function showWaitingSo() {
    setOnlyNoSo(true)
    setPoListSearch('')
    setTimeout(() => document.getElementById('po-list')?.scrollIntoView({ behavior: 'smooth' }), 50)
  }
  const visibleRows = statusRows.filter((r) => (showClosed || !r.closed) && matchesPoSearch(r.po_number, r.so_number, statusSearch))
  const addItemSource = pos.find((p) => String(p.po_id) === String(addItemPoId))?.source
  const isQscCreate = poForm.source === 'JK Paper QSC'
  const isQscAddItem = addItemSource === 'JK Paper QSC'

  function handleDownloadStatus() {
    const csv = rowsToCsv(visibleRows, STATUS_COLUMNS)
    downloadCsv(`purchase-order-status-${todayStr()}.csv`, csv)
  }

  return (
    <div className="page">
      <h1>Purchase Orders</h1>
      {waitingSo.length > 0 && (
        <p className="prefill-note">
          {waitingSo.length} purchase order{waitingSo.length === 1 ? ' is' : 's are'} waiting for an SO number
          {' '}(oldest: {waitingSo[0].po_number}, {waitingSo[0].days} day{waitingSo[0].days === 1 ? '' : 's'}).{' '}
          <button type="button" className="link-button" onClick={showWaitingSo}>Show them</button>
        </p>
      )}

      <h2>{editingPoId ? 'Edit Purchase Order' : 'Create Purchase Order'}</h2>
      {!editingPoId && <PoPdfUpload products={products} companies={COMPANIES} sources={SOURCES} onFill={fillFromPdf} />}
      {prefillNote && !editingPoId && <p className="prefill-note">{prefillNote}</p>}
      {!editingPoId && pdfIssues.map((t, i) => <p className="error" key={i}>{t}</p>)}
      <form className="stack-form" onSubmit={handleSavePO}>
        <label>
          PO Number
          <input
            value={editingPoId ? (pos.find((p) => p.po_id === editingPoId)?.po_number ?? '') : (poNumberPreview ?? 'Calculating…')}
            disabled
          />
          {!editingPoId && <span className="hint">Preview only — the final number is assigned when you save.</span>}
        </label>
        <label>
          SO Number
          <input value={poForm.so_number} onChange={(e) => updatePoField('so_number', e.target.value)} placeholder="Leave blank until received" />
        </label>
        <label>
          Order Placed Date
          <input type="date" value={poForm.order_placed_date} onChange={(e) => updatePoField('order_placed_date', e.target.value)} required />
        </label>
        <label>
          SO Date
          <input type="date" value={poForm.so_date} onChange={(e) => updatePoField('so_date', e.target.value)} />
        </label>
        <label>
          Bill To (Company)
          <select value={poForm.company} onChange={(e) => updatePoField('company', e.target.value)} required>
            <option value="" disabled>Select company…</option>
            {COMPANIES.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
        </label>
        <label>
          Source
          <select value={poForm.source} onChange={(e) => updatePoField('source', e.target.value)} required>
            <option value="" disabled>Select source…</option>
            {SOURCES.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
        </label>
        <label>
          Ship To
          <input value={poForm.ship_to} onChange={(e) => updatePoField('ship_to', e.target.value)} placeholder="Customer name" />
        </label>
        <label>
          Remarks
          <input value={poForm.remarks} onChange={(e) => updatePoField('remarks', e.target.value)} />
        </label>
      </form>

      {!editingPoId && (
      <>
      <h2>Items on this SO</h2>
      {itemRows.length > 1 && (
        <label className="qe-inline">
          <input type="checkbox" checked={syncRates} onChange={(e) => setSyncRates(e.target.checked)} />{' '}
          Rates typed in the first item are copied to the other items (an item you change yourself keeps its own)
        </label>
      )}
      {itemRows.map((row, i) => (
        <div className="item-card" key={i}>
          <label>
            Product
            <SearchableSelect
              options={productOptions}
              value={row.product_id}
              onChange={(v) => updateItemRow(i, 'product_id', v)}
              placeholder="Type to search…"
            />
          </label>
          <label>
            Ordered Qty (kg)
            <input type="number" min="0.01" step="any" value={row.ordered_qty_kg} onChange={(e) => updateItemRow(i, 'ordered_qty_kg', e.target.value)} />
          </label>
          <label>
            NSR Rate
            <input type="number" min="0" step="any" value={row.nsr_rate} onChange={(e) => updateItemRow(i, 'nsr_rate', e.target.value)} />
          </label>
          <label>
            Cash Disc %
            <input type="number" min="0" step="any" value={row.cash_discount_pct} onChange={(e) => updateItemRow(i, 'cash_discount_pct', e.target.value)} />
          </label>
          <label>
            Customer Disc/kg
            <input type="number" step="any" value={row.customer_discount_per_kg} onChange={(e) => updateItemRow(i, 'customer_discount_per_kg', e.target.value)} />
          </label>
          <label>
            Additional Disc/kg
            <input type="number" step="any" value={row.additional_discount_per_kg} onChange={(e) => updateItemRow(i, 'additional_discount_per_kg', e.target.value)} />
          </label>
          <label>
            Addl Disc Ack No.
            <input value={row.additional_discount_ack_number} onChange={(e) => updateItemRow(i, 'additional_discount_ack_number', e.target.value)} />
          </label>
          <label>
            Addl Disc Ack Date
            <input type="date" value={row.additional_discount_ack_date} onChange={(e) => updateItemRow(i, 'additional_discount_ack_date', e.target.value)} />
          </label>
          <label>
            Freight/kg
            <input type="number" step="any" value={row.freight_per_kg} onChange={(e) => updateItemRow(i, 'freight_per_kg', e.target.value)} />
          </label>
          <label>
            Insurance/kg
            <input type="number" step="any" value={row.insurance_per_kg} onChange={(e) => updateItemRow(i, 'insurance_per_kg', e.target.value)} />
          </label>
          {isQscCreate && (
            <>
              <label>
                QSC Incidental/kg
                <input type="number" step="any" value={row.qsc_incidental_per_kg} onChange={(e) => updateItemRow(i, 'qsc_incidental_per_kg', e.target.value)} />
              </label>
              <label>
                QSC Freight Disc/kg
                <input type="number" step="any" value={row.qsc_freight_discount_per_kg} onChange={(e) => updateItemRow(i, 'qsc_freight_discount_per_kg', e.target.value)} />
              </label>
            </>
          )}
          {itemRows.length > 1 && (
            <>
              {i === 0 && <button type="button" onClick={() => copyRatesToAll(i)} title="Put this item's rates and discounts on every item, including ones you changed by hand">Copy these rates to all items</button>}
              <button type="button" className="item-card-remove" onClick={() => removeItemRow(i)}>Remove</button>
            </>
          )}
        </div>
      ))}
      <button type="button" onClick={addItemRow}>Add item</button>{' '}
      </>
      )}
      <button type="button" onClick={handleSavePO} disabled={submitting}>
        {submitting ? 'Saving…' : editingPoId ? 'Save changes' : 'Create Purchase Order'}
      </button>
      {editingPoId && <button type="button" onClick={cancelEditPo}>Cancel</button>}

      {error && <p className="error">{error}</p>}

      <h2>{editingPoItemId ? 'Edit item' : 'Add item to an existing PO'}</h2>
      <form className="stack-form compact-form" onSubmit={handleAddItem}>
        <label>
          PO / SO Number
          <SearchableSelect
            options={poOptions}
            value={addItemPoId}
            onChange={setAddItemPoId}
            placeholder="Type to search…"
            required
            disabled={!!editingPoItemId}
            className="narrow"
          />
        </label>
        <label>
          Product
          <SearchableSelect
            options={productOptions}
            value={newItem.product_id}
            onChange={(v) => setNewItem((r) => ({ ...r, product_id: v }))}
            placeholder="Type to search…"
            required
            className="narrow"
          />
        </label>
        <label>
          Ordered Qty (kg)
          <input type="number" min="0.01" step="any" value={newItem.ordered_qty_kg} onChange={(e) => setNewItem((r) => ({ ...r, ordered_qty_kg: e.target.value }))} required />
        </label>
        <label>
          NSR Rate
          <input type="number" min="0" step="any" value={newItem.nsr_rate} onChange={(e) => setNewItem((r) => ({ ...r, nsr_rate: e.target.value }))} />
        </label>
        <label>
          Cash Disc %
          <input type="number" min="0" step="any" value={newItem.cash_discount_pct} onChange={(e) => setNewItem((r) => ({ ...r, cash_discount_pct: e.target.value }))} />
        </label>
        <label>
          Customer Disc/kg
          <input type="number" step="any" value={newItem.customer_discount_per_kg} onChange={(e) => setNewItem((r) => ({ ...r, customer_discount_per_kg: e.target.value }))} />
        </label>
        <label>
          Additional Disc/kg
          <input type="number" step="any" value={newItem.additional_discount_per_kg} onChange={(e) => setNewItem((r) => ({ ...r, additional_discount_per_kg: e.target.value }))} />
        </label>
        <label>
          Addl Disc Ack No.
          <input value={newItem.additional_discount_ack_number} onChange={(e) => setNewItem((r) => ({ ...r, additional_discount_ack_number: e.target.value }))} />
        </label>
        <label>
          Addl Disc Ack Date
          <input type="date" value={newItem.additional_discount_ack_date} onChange={(e) => setNewItem((r) => ({ ...r, additional_discount_ack_date: e.target.value }))} />
        </label>
        <label>
          Freight/kg
          <input type="number" step="any" value={newItem.freight_per_kg} onChange={(e) => setNewItem((r) => ({ ...r, freight_per_kg: e.target.value }))} />
        </label>
        <label>
          Insurance/kg
          <input type="number" step="any" value={newItem.insurance_per_kg} onChange={(e) => setNewItem((r) => ({ ...r, insurance_per_kg: e.target.value }))} />
        </label>
        {isQscAddItem && (
          <>
            <label>
              QSC Incidental/kg
              <input type="number" step="any" value={newItem.qsc_incidental_per_kg} onChange={(e) => setNewItem((r) => ({ ...r, qsc_incidental_per_kg: e.target.value }))} />
            </label>
            <label>
              QSC Freight Disc/kg
              <input type="number" step="any" value={newItem.qsc_freight_discount_per_kg} onChange={(e) => setNewItem((r) => ({ ...r, qsc_freight_discount_per_kg: e.target.value }))} />
            </label>
          </>
        )}
        <button type="submit" disabled={addItemBusy}>
          {addItemBusy ? 'Saving…' : editingPoItemId ? 'Save changes' : 'Add item'}
        </button>
        {editingPoItemId && <button type="button" onClick={cancelEditItem}>Cancel</button>}
      </form>

      <div className="page-header" id="po-list">
        <h2>Purchase Orders</h2>
        <label className="qe-inline">
          <input type="checkbox" checked={onlyNoSo} onChange={(e) => setOnlyNoSo(e.target.checked)} />{' '}
          Only POs waiting for an SO number ({waitingSo.length})
        </label>
        <input
          className="search-box"
          placeholder="Search PO or SO number…"
          value={poListSearch}
          onChange={(e) => setPoListSearch(e.target.value)}
        />
      </div>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>PO Number</th><th>SO Number</th><th>Company</th><th>Source</th><th>Ship To</th><th>Order Placed</th><th>SO Date</th><th>Remarks</th><th></th>
            </tr>
          </thead>
          <tbody>
            {filteredPos.map((po) => (
              <tr key={po.po_id}>
                <td>{po.po_number}</td>
                <td>{po.so_number || <span className="hint">not received yet</span>}</td>
                <td>{po.company}</td>
                <td>{po.source}</td>
                <td>{po.ship_to}</td>
                <td>{po.order_placed_date}</td>
                <td>{po.so_date}</td>
                <td>{po.remarks}</td>
                <td><button type="button" onClick={() => startEditPo(po)}>Edit</button></td>
              </tr>
            ))}
            {filteredPos.length === 0 && (
              <tr><td colSpan={9}>{poListSearch ? 'No purchase orders match that search.' : onlyNoSo ? 'Every purchase order has an SO number.' : 'No purchase orders yet.'}</td></tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="page-header">
        <h2>Purchase order status</h2>
        <input
          className="search-box"
          placeholder="Search PO or SO number…"
          value={statusSearch}
          onChange={(e) => setStatusSearch(e.target.value)}
        />
        <button type="button" onClick={handleDownloadStatus} disabled={visibleRows.length === 0}>Download CSV</button>
      </div>
      <label className="hint">
        <input type="checkbox" checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} /> Show closed items
      </label>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>PO Number</th><th>SO Number</th><th>Company</th><th>Source</th><th>Ship To</th><th>Order Placed</th><th>SO Date</th>
              <th>Product</th><th>GSM</th><th>Size (cm)</th>
              <th>NSR Rate</th><th>Actual Price/kg</th><th>Ordered (kg)</th><th>Received (kg)</th><th>Balance (kg)</th>
              <th>Addl Disc Ack No.</th><th>Addl Disc Ack Date</th>
              <th>Closed</th><th></th><th></th>
            </tr>
          </thead>
          <tbody>
            {visibleRows.map((r) => (
              <tr key={r.po_item_id} className={r.closed ? 'archived-row' : ''}>
                <td>{r.po_number}</td>
                <td>{r.so_number}</td>
                <td>{r.company}</td>
                <td>{r.source}</td>
                <td>{r.ship_to}</td>
                <td>{r.order_placed_date}</td>
                <td>{r.so_date}</td>
                <td>{r.product_id} — {r.variety}</td>
                <td>{r.gsm}</td>
                <td>{r.size_cm}</td>
                <td>{r.nsr_rate}</td>
                <td>{r.actual_price_per_kg}</td>
                <td>{r.ordered_qty_kg}</td>
                <td>{r.received_kg}</td>
                <td className={r.balance_kg !== 0 ? 'low-stock' : ''}>{r.balance_kg}</td>
                <td>{r.additional_discount_ack_number}</td>
                <td>{r.additional_discount_ack_date}</td>
                <td>{r.closed ? 'Yes' : 'No'}</td>
                <td><button type="button" onClick={() => startEditItem(r)}>Edit</button></td>
                <td>{!r.closed && <button type="button" onClick={() => closeItem(r.po_item_id)}>Close</button>}</td>
              </tr>
            ))}
            {visibleRows.length === 0 && (
              <tr><td colSpan={20}>{statusSearch ? 'No items match that search.' : 'No purchase order items to show.'}</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}

import { roundUp100, ROUND_KG } from '../lib/orderSheet'

const fmt = (n) => Math.round(Number(n ?? 0)).toLocaleString('en-IN')

// The review list: what you are about to order. Each line is one product (cm size) and a
// quantity in 100 kg steps. Pure display + editing of the list; it never touches stored data.
export default function OrderList({
  lines, groups, memberIndex, validCount, totalKg, busy, message,
  onChange, onRemove, onSplit, onClear, onDownload, onCreatePo,
}) {
  const groupByKey = new Map(groups.map((g) => [g.key, g]))
  const firstLineOfGroup = new Set()
  const seen = new Set()
  for (const l of lines) {
    if (!seen.has(l.groupKey)) {
      seen.add(l.groupKey)
      firstLineOfGroup.add(l.id)
    }
  }
  const skipped = lines.length - validCount

  return (
    <section className="order-list" id="order-list">
      <div className="page-header">
        <h2>Order list</h2>
        <div className="order-list-actions">
          <button type="button" onClick={onDownload} disabled={validCount === 0 || busy}>
            {busy ? 'Preparing…' : 'Download Excel'}
          </button>
          <button type="button" className="btn-primary" onClick={onCreatePo} disabled={validCount === 0}>
            Create draft PO
          </button>
          <button type="button" onClick={onClear}>Clear list</button>
        </div>
      </div>
      <p className="hint">
        Quantities are in {ROUND_KG} kg steps (rounded up). Pick the exact product (cm size) for each item, and use “split” to
        order an item across more than one cm size. “Create draft PO” opens Purchase Orders with these items filled in — nothing
        is saved until you click Create Purchase Order there.
      </p>
      {message && <p className="hint">{message}</p>}

      <div className="table-scroll">
        <table className="card-table compact-table">
          <thead>
            <tr>
              <th>Item</th>
              <th>Product (cm size)</th>
              <th>Available (kg)</th>
              <th>Coming (kg)</th>
              <th>Order (kg)</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => {
              const g = groupByKey.get(l.groupKey)
              const info = memberIndex.get(l.productId)
              const m = info?.member
              const kgNum = Number(l.kg)
              const bad = !(kgNum > 0)
              const groupTotal = lines.filter((x) => x.groupKey === l.groupKey).reduce((a, x) => a + (Number(x.kg) > 0 ? Number(x.kg) : 0), 0)
              return (
                <tr key={l.id}>
                  <td data-label="Item">
                    {g ? (
                      <>
                        <strong>{g.family}{g.gsm ? ` ${g.gsm} gsm` : ''} · {g.sizeIn}</strong>
                        {firstLineOfGroup.has(l.id) && (
                          <small className="order-list-note">
                            suggested {fmt(g.suggestedKg)} kg{groupTotal > 0 ? ` · in list ${fmt(groupTotal)} kg` : ''}
                          </small>
                        )}
                      </>
                    ) : <strong>{l.productId}</strong>}
                  </td>
                  <td data-label="Product (cm size)">
                    <select value={l.productId} onChange={(e) => onChange(l.id, { productId: e.target.value })}>
                      {(g ? g.members : [{ product_id: l.productId, size_cm: '' }]).map((mm) => (
                        <option key={mm.product_id} value={mm.product_id}>
                          {mm.size_cm ? `${mm.size_cm} cm — ` : ''}{mm.product_id}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td data-label="Available (kg)" className={m && m.availableKg <= 0 ? 'low-stock' : ''}>{m ? fmt(m.availableKg) : '—'}</td>
                  <td data-label="Coming (kg)">{m ? fmt(m.inTransitKg + m.notDispatchedKg) : '—'}</td>
                  <td data-label="Order (kg)">
                    <input
                      className={`qty-input${bad ? ' invalid' : ''}`}
                      type="number"
                      min="0"
                      step={ROUND_KG}
                      inputMode="numeric"
                      value={l.kg}
                      placeholder="kg"
                      onChange={(e) => onChange(l.id, { kg: e.target.value })}
                      onBlur={() => l.kg !== '' && onChange(l.id, { kg: String(roundUp100(l.kg)) })}
                      aria-label="Order quantity in kg"
                    />
                  </td>
                  <td>
                    <div className="order-line-actions">
                      {g && g.members.length > 1 && firstLineOfGroup.has(l.id) && (
                        <button type="button" onClick={() => onSplit(l.groupKey)}>+ split</button>
                      )}
                      <button type="button" className="danger" onClick={() => onRemove(l.id)}>Remove</button>
                    </div>
                  </td>
                </tr>
              )
            })}
            {lines.length === 0 && <tr><td colSpan={6}>Nothing selected yet. Tick items in the table above.</td></tr>}
          </tbody>
        </table>
      </div>

      <div className="ledger-summary">
        <strong>{validCount} line{validCount === 1 ? '' : 's'} · {fmt(totalKg)} kg</strong>
        {skipped > 0 && <span className="error">{skipped} line{skipped === 1 ? ' has' : 's have'} no quantity and will be left out.</span>}
      </div>
    </section>
  )
}

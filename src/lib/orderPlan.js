// Shared order-planning calculation: used by the Order Planner page and the Home page
// so both always show identical numbers. Pure functions, no data access or writes.

// Standard stocked sizes (inches). Orientation does not matter: 28*40 also matches 40*28.
export const STANDARD_SIZES_IN = [
  '20*38', '21*36', '22*28', '22*32', '23*33', '23*36', '23*39', '25*30',
  '25*33', '25*36', '26*38', '28*36', '28*40', '31.5*41.5',
]
// Varieties that are kept in stock. Anything else (or any other size) is made to order.
export const FAMILIES = ['Endura', 'Ultima', 'Easyfold']
const FAMILY_PATTERNS = [
  ['Endura', /endura/i],
  ['Ultima', /ultima/i],
  ['Easyfold', /easy\s*fold/i],
]

// "28*40" and "40*28" give the same key
export function sizeKey(str) {
  if (!str) return null
  const nums = String(str).replace(/\s+/g, '').split(/[*xX]/).map(Number)
  if (nums.length !== 2 || nums.some((n) => Number.isNaN(n))) return null
  return nums.sort((a, b) => a - b).join('*')
}
const STANDARD_BY_KEY = new Map(STANDARD_SIZES_IN.map((s) => [sizeKey(s), s]))

export function familyOf(s) {
  const text = `${s.variety} ${s.product_id}`
  for (const [name, pattern] of FAMILY_PATTERNS) if (pattern.test(text)) return name
  return null
}

// one row per variety + GSM + inch size; cm-size variants are combined
export function buildPlannerRows({ stock, dispatches, poItems, incoming, salesDays, monthsToHold }) {
  const weight = new Map(stock.map((s) => [s.product_id, Number(s.packet_weight ?? 0)]))

  // kg dispatched per product within the sales window
  const soldKg = new Map()
  for (const d of dispatches) {
    const kg = Number(d.packets) * (weight.get(d.product_id) ?? 0)
    soldKg.set(d.product_id, (soldKg.get(d.product_id) ?? 0) + kg)
  }

  // incoming (in transit): linked to a PO item, or not linked to any SO
  const transitByItem = new Map()
  const unlinked = new Map() // product_id -> { kg, rows }
  for (const i of incoming) {
    const kg = Number(i.packets) * (weight.get(i.product_id) ?? 0)
    if (i.po_item_id) {
      transitByItem.set(i.po_item_id, (transitByItem.get(i.po_item_id) ?? 0) + kg)
    } else {
      const u = unlinked.get(i.product_id) ?? { kg: 0, rows: [] }
      u.kg += kg
      u.rows.push(i)
      unlinked.set(i.product_id, u)
    }
  }

  // open SO items per product. Stock in transit that is linked to an SO is already
  // part of that SO's balance, so it is split out rather than added a second time.
  const itemsByProduct = new Map()
  for (const it of poItems) {
    const balance = Math.max(0, Number(it.balance_kg ?? 0))
    const transit = transitByItem.get(it.po_item_id) ?? 0
    if (balance <= 0 && transit <= 0) continue
    const row = {
      id: it.po_item_id,
      product_id: it.product_id,
      so: it.so_number,
      po: it.po_number,
      soDate: it.so_date ?? it.order_placed_date,
      ordered: Number(it.ordered_qty_kg ?? 0),
      received: Number(it.received_kg ?? 0),
      balance,
      transit,
      notDispatched: Math.max(0, balance - transit),
    }
    if (!itemsByProduct.has(it.product_id)) itemsByProduct.set(it.product_id, [])
    itemsByProduct.get(it.product_id).push(row)
  }

  // per product, then grouped by variety + gsm + inch size
  const groups = new Map()
  for (const s of stock) {
    const fam = familyOf(s)
    const key = sizeKey(s.size_in)
    const standardSize = STANDARD_BY_KEY.has(key)
    const items = itemsByProduct.get(s.product_id) ?? []
    const un = unlinked.get(s.product_id) ?? { kg: 0, rows: [] }
    const inTransitKg = items.reduce((a, i) => a + i.transit, 0) + un.kg
    const notDispatchedKg = items.reduce((a, i) => a + i.notDispatched, 0)

    const member = {
      product_id: s.product_id,
      size_cm: s.size_cm,
      size_in: s.size_in,
      availableKg: Number(s.quantity_after_hold_kg ?? 0),
      holdKg: Number(s.packets_on_hold ?? 0) * Number(s.packet_weight ?? 0),
      inTransitKg,
      notDispatchedKg,
      avgMonthlyKg: 0, // filled below
      soldKg: soldKg.get(s.product_id) ?? 0,
    }

    const groupKey = `${fam ?? s.variety}|${s.gsm ?? ''}|${key ?? s.size_in}`
    let g = groups.get(groupKey)
    if (!g) {
      g = {
        key: groupKey,
        family: fam ?? s.variety,
        stocked: Boolean(fam) && standardSize,
        gsm: s.gsm,
        sizeIn: standardSize ? STANDARD_BY_KEY.get(key) : s.size_in,
        sizeKey: key,
        members: [],
        items: [],
        unlinkedRows: [],
        unlinkedKg: 0,
      }
      groups.set(groupKey, g)
    }
    g.members.push(member)
    g.items.push(...items)
    g.unlinkedRows.push(...un.rows.map((u) => ({ ...u })))
    g.unlinkedKg += un.kg
  }

  const months = salesDays / 30
  const list = []
  for (const g of groups.values()) {
    g.members.forEach((m) => { m.avgMonthlyKg = m.soldKg / months })
    const sum = (f) => g.members.reduce((a, m) => a + m[f], 0)
    const availableKg = sum('availableKg')
    const inTransitKg = sum('inTransitKg')
    const notDispatchedKg = sum('notDispatchedKg')
    const comingKg = inTransitKg + notDispatchedKg
    const avgMonthlyKg = sum('avgMonthlyKg')
    const targetKg = avgMonthlyKg * monthsToHold
    const suggestedKg = Math.max(0, Math.ceil(targetKg - (availableKg + comingKg)))

    let status
    if (avgMonthlyKg <= 0) status = 'nosales'
    else if (suggestedKg > 0) status = 'order'
    else if (availableKg < targetKg) status = 'coming'
    else status = 'ok'

    list.push({
      ...g,
      members: [...g.members].sort((a, b) => String(a.size_cm).localeCompare(String(b.size_cm), undefined, { numeric: true })),
      holdKg: sum('holdKg'),
      availableKg,
      inTransitKg,
      notDispatchedKg,
      comingKg,
      avgMonthlyKg,
      targetKg,
      suggestedKg,
      coverMonths: avgMonthlyKg > 0 ? (availableKg + comingKg) / avgMonthlyKg : null,
      status,
    })
  }
  return list
}

// Builds the order list that gets emailed to the mill: quantities in 100 kg steps and a plain
// Excel sheet. Display/export only: nothing here reads or writes data.
export const ROUND_KG = 100

// where the planner keeps the current order list (browser session storage)
export const ORDER_LIST_KEY = 'orderPlannerList'

// 1,764 -> 1,800 (always up to the next 100 kg; zero or invalid -> 0)
export function roundUp100(value) {
  const n = Number(value)
  if (!(n > 0)) return 0
  return Math.ceil(n / ROUND_KG - 1e-9) * ROUND_KG
}

// lines: [{ productId, kg }]  ->  sheet rows, sorted variety / GSM / size, duplicates of a product merged
export function buildOrderRows(lines, stockById) {
  const merged = new Map()
  for (const l of lines) {
    const kg = Number(l.kg)
    if (!(kg > 0)) continue
    merged.set(l.productId, (merged.get(l.productId) ?? 0) + kg)
  }
  const rows = []
  for (const [productId, kg] of merged) {
    const s = stockById.get(productId)
    const w = Number(s?.packet_weight)
    rows.push({
      productId,
      variety: s?.variety ?? '',
      gsm: s?.gsm ?? null,
      sizeIn: s?.size_in ?? '',
      sizeCm: s?.size_cm ?? '',
      kg,
      packets: w > 0 ? Math.round((kg / w) * 10) / 10 : null,
    })
  }
  return rows.sort((a, b) =>
    String(a.variety).localeCompare(String(b.variety))
    || (a.gsm ?? 0) - (b.gsm ?? 0)
    || (parseFloat(a.sizeIn) || 0) - (parseFloat(b.sizeIn) || 0)
    || String(a.sizeCm).localeCompare(String(b.sizeCm), undefined, { numeric: true })
  )
}

// the columns the mill's order sheet uses
const HEADERS = ['Item', 'GSM', 'Size in inch', 'Size in cm', 'Quantity in Kg']

// the cells of the sheet, as plain data (kept separate so it can be tested without a browser)
export function buildSheetData(rows) {
  const head = HEADERS.map((h, i) => ({ value: h, fontWeight: 'bold', align: i === 4 ? 'right' : 'left' }))
  const body = rows.map((r) => [
    { value: String(r.variety) },
    r.gsm === null || r.gsm === undefined ? null : { value: Number(r.gsm), type: Number, align: 'left' },
    { value: String(r.sizeIn) },
    { value: String(r.sizeCm) },
    { value: r.kg, type: Number, format: '#,##0' },
  ])
  const total = rows.reduce((a, r) => a + r.kg, 0)
  const foot = [{ value: 'Total', fontWeight: 'bold' }, null, null, null,
    { value: total, type: Number, format: '#,##0', fontWeight: 'bold' }]
  return [head, ...body, foot]
}

export const SHEET_COLUMNS = [{ width: 22 }, { width: 8 }, { width: 14 }, { width: 14 }, { width: 16 }]

// builds the .xlsx and saves it from the browser; the Excel library loads only on click
export async function downloadOrderXlsx(rows, dateStr) {
  const { default: writeExcelFile } = await import('write-excel-file/universal-single-thread')
  const blob = await writeExcelFile(buildSheetData(rows), {
    sheet: 'Order',
    columns: SHEET_COLUMNS,
    stickyRowsCount: 1,
  }).toBlob()
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `order-list-${dateStr}.xlsx`
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

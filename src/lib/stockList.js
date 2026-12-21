// Builds the "available stock" list shared on WhatsApp, from the stock_summary rows.
// Only products with packets available after holds above 0 are included. Sizes are
// shown exactly as stored. A GSM with `lowAt` packets or fewer gets its count after it.

export const DEFAULT_LOW_AT = 25

function sizeParts(size) {
  return String(size ?? '').split('*').map((p) => parseFloat(p))
}

function bySize(a, b) {
  const pa = sizeParts(a)
  const pb = sizeParts(b)
  for (let i = 0; i < 2; i++) {
    const x = Number.isFinite(pa[i]) ? pa[i] : Infinity
    const y = Number.isFinite(pb[i]) ? pb[i] : Infinity
    if (x !== y) return x - y
  }
  return String(a).localeCompare(String(b))
}

// spellings differ in the data ("JK Easy fold", "JK Easy Fold", "JK EasyFold"): treat
// them as one variety, ignoring case, spaces and punctuation. Display only - no data changes.
const KNOWN = { jkendura: 'JK Endura', jkultima: 'JK Ultima', jkeasyfold: 'JK Easyfold', jkplatina: 'JK Platina' }
function varietyKey(v) {
  return String(v || '').toLowerCase().replace(/[^a-z0-9]/g, '')
}

function plain(n) {
  const v = Number(n)
  return Number.isInteger(v) ? String(v) : String(Math.round(v * 100) / 100)
}

// -> [{ variety, sizes: [{ size, gsms: [{ gsm, packets }] }] }]
export function buildStockGroups(rows) {
  const byVariety = new Map()
  const spellings = new Map() // key -> Map(spelling -> count)
  for (const r of rows) {
    const packets = Number(r.packets_available)
    if (!r.active || !(packets > 0) || r.gsm === null || r.gsm === undefined) continue
    const spelled = (r.variety || '').trim() || 'Other'
    const variety = varietyKey(spelled)
    if (!spellings.has(variety)) spellings.set(variety, new Map())
    spellings.get(variety).set(spelled, (spellings.get(variety).get(spelled) || 0) + 1)
    const size = (r.size_in || '').toString().trim()
    if (!byVariety.has(variety)) byVariety.set(variety, new Map())
    const sizes = byVariety.get(variety)
    if (!sizes.has(size)) sizes.set(size, new Map())
    const gsms = sizes.get(size)
    const gsm = Number(r.gsm)
    gsms.set(gsm, (gsms.get(gsm) || 0) + packets)
  }
  return [...byVariety.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([key, sizes]) => ({
      variety: KNOWN[key] || [...spellings.get(key).entries()].sort((a, b) => b[1] - a[1])[0][0],
      sizes: [...sizes.entries()]
        .sort((a, b) => bySize(a[0], b[0]))
        .map(([size, gsms]) => ({
          size,
          gsms: [...gsms.entries()].sort((a, b) => a[0] - b[0]).map(([gsm, packets]) => ({ gsm, packets })),
        })),
    }))
}

export function buildStockListText(groups, { title, lowAt = DEFAULT_LOW_AT, date = new Date() } = {}) {
  const dateText = date.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' })
  const lines = [`📦 *${title || 'Available Stock'}*`, `🗓️ ${dateText}`]
  for (const g of groups) {
    lines.push('', `━━━━━━━━━━━━━━`, `*${g.variety}*`, '')
    for (const s of g.sizes) {
      const gsmText = s.gsms
        .map(({ gsm, packets }) => (packets <= lowAt ? `${plain(gsm)} (${plain(packets)}P)` : plain(gsm)))
        .join(', ')
      lines.push(`▪️ ${s.size} = ${gsmText}`)
    }
  }
  if (groups.length === 0) {
    lines.push('', 'No stock available.')
  } else {
    lines.push('', '━━━━━━━━━━━━━━')
  }
  return lines.join('\n')
}

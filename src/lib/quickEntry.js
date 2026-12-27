// Quick entry: turns a line typed from a godown sheet into a product + packet count.
//   endura 58.5x91.4 350 18.7 22x3,1x1 => 67 PKT
//   variety  size(cm) gsm weight(kg) packets written as groups, optional written total
// Plain code, no AI and no data access. The product comes from variety + size (cm) + GSM +
// packet weight, the packets from the arithmetic, and the written total is only a cross-check.
import { sizeKey } from './orderPlan'
import { parseSizePair } from './sizeMatch'

const round3 = (n) => Math.round(n * 1000) / 1000
const NUM = '\\d+(?:\\.\\d+)?'

export function normVariety(v) {
  return String(v ?? '').toLowerCase().replace(/^\s*jk\s*/, '').replace(/[^a-z]/g, '')
}

// the variety words in use, e.g. ['endura', 'ultima', 'easyfold']
export function varietyWords(products) {
  return [...new Set(products.map((p) => normVariety(p.variety)).filter(Boolean))]
}

function lev1(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1) // one wrong letter
  const [s, l] = a.length < b.length ? [a, b] : [b, a]
  return s.slice(i) === l.slice(i + 1) // one missing letter
}

function wordFor(tok, words) {
  if (tok.length < 3) return null
  return words.find((w) => w.startsWith(tok)) || words.find((w) => tok.length >= 4 && lev1(w, tok)) || null
}

// Read one typed line. Never throws; problems come back in `errors`, loose ends in `missing`.
export function parseEntryText(text, words) {
  const out = { empty: false, word: null, size: null, gsm: null, weight: null, packets: null, written: null, errors: [], missing: [], notes: [] }
  let s = ` ${String(text ?? '').toLowerCase()} `
  if (!s.trim()) { out.empty = true; return out }
  s = s.replace(/×/g, 'x').replace(/easy[\s-]*fold/g, ' easyfold ')
  s = s.replace(/(\d)\s*(?:kgs?|cms?)\b/g, '$1 ')
  s = s.replace(/\bpkts?\b.*$/, ' ') // "... PKT x 200 sheet": only the packet count matters

  // variety: any word that starts like (or is one typo from) a known variety
  for (const tok of s.match(/[a-z]+/g) || []) {
    const w = wordFor(tok, words)
    if (w) {
      out.word = w
      s = s.replace(new RegExp(`\\b${tok}\\b`), ' ')
      break
    }
  }

  // size (cm): the first A x B, so type it before the packets
  const sm = s.match(new RegExp(`(${NUM})\\s*(?:\\*|x|by)\\s*(${NUM})`))
  if (sm) {
    out.size = `${Number(sm[1])}*${Number(sm[2])}`
    s = s.replace(sm[0], ' ')
  }

  s = s.replace(/\b[a-z]{2,}\b/g, ' ') // leftover words (sheet, pcs...) carry nothing
  s = s.replace(/(\d)\s*[x*]\s*(\d)/g, '$1x$2').replace(/\s*([,+;])\s*/g, '$1')
  const tokens = s.trim().split(/\s+/).filter(Boolean)
  // GSM: the first 3-digit number
  const gi = tokens.findIndex((t) => /^\d{3}$/.test(t))
  if (gi >= 0) {
    out.gsm = Number(tokens[gi])
    tokens.splice(gi, 1)
    // weight: a plain number straight after the GSM, as long as something follows it
    if (tokens[gi] && new RegExp(`^${NUM}$`).test(tokens[gi]) && tokens.length > gi + 1) {
      out.weight = Number(tokens[gi])
      tokens.splice(gi, 1)
    }
  }

  // packets: "22x3,1x1" = 22*3 + 1*1; an optional "=> 67" is checked against the sum
  let details = tokens.join(' ')
  const wm = details.match(new RegExp(`(?:=>|->|→|=)\\s*(${NUM})`))
  if (wm) {
    out.written = Number(wm[1])
    details = details.slice(0, wm.index)
  }
  const groups = details.split(/[,+;]/).map((g) => g.trim()).filter(Boolean)
  let sum = 0
  let counted = 0
  for (const g of groups) {
    const m = g.match(new RegExp(`^(${NUM})\\s*(?:x|\\*)\\s*(${NUM})$`))
    if (m) { sum += Number(m[1]) * Number(m[2]); counted += 1 } else if (new RegExp(`^${NUM}$`).test(g)) { sum += Number(g); counted += 1 } else out.errors.push(`Can't read "${g}" in the packets`)
  }
  if (counted > 0 && out.errors.length === 0) {
    out.packets = round3(sum)
    if (out.written !== null && Math.abs(out.packets - out.written) > 0.001) {
      out.errors.push(`Packets add up to ${out.packets}, but the sheet total is ${out.written}. Check what was written.`)
    }
  } else if (counted === 0 && out.written !== null) {
    out.packets = out.written
    out.notes.push('Packets taken from the written total.')
  }

  if (!out.word) out.missing.push('variety')
  if (!out.size) out.missing.push('size')
  if (!out.gsm) out.missing.push('GSM')
  if (out.packets === null && out.errors.length === 0) out.missing.push('packets')
  return out
}

function cmClose(sizeCm, q, tol) {
  const z = parseSizePair(sizeCm)
  if (!z || !q) return false
  const near = (a, b) => Math.abs(a - b) <= tol + 1e-9
  return (near(z[0], q[0]) && near(z[1], q[1])) || (near(z[0], q[1]) && near(z[1], q[0]))
}

// products that fit what was typed. A cm size a hair off (91.44 vs 91.4) still matches.
export function findProducts(parsed, products) {
  if (!parsed.word || !parsed.size || !parsed.gsm) return { candidates: [], approx: false }
  const base = products.filter((p) => normVariety(p.variety) === parsed.word && Number(p.gsm) === parsed.gsm)
  const q = parseSizePair(parsed.size)
  let c = base.filter((p) => sizeKey(p.size_cm) === sizeKey(parsed.size))
  let approx = false
  if (!c.length) {
    c = base.filter((p) => cmClose(p.size_cm, q, 0.3))
    approx = c.length > 0
  }
  if (parsed.weight !== null && c.length) {
    const diff = (p) => Math.abs(Number(p.packet_weight) - parsed.weight)
    c = c.filter((p) => diff(p) <= 0.15)
    if (c.length > 1) {
      const best = Math.min(...c.map(diff))
      c = c.filter((p) => diff(p) - best <= 0.05)
    }
  }
  return { candidates: c, approx }
}

// say which part of the line matched nothing, and what does exist
export function explainNoMatch(parsed, products) {
  const byWord = products.filter((p) => normVariety(p.variety) === parsed.word)
  if (!byWord.length) return `No product with variety "${parsed.word}".`
  const byGsm = byWord.filter((p) => Number(p.gsm) === parsed.gsm)
  if (!byGsm.length) {
    const have = [...new Set(byWord.map((p) => Number(p.gsm)))].sort((a, b) => a - b)
    return `No ${parsed.word} in ${parsed.gsm} GSM. It exists in ${have.join(', ')}.`
  }
  const q = parseSizePair(parsed.size)
  const bySize = byGsm.filter((p) => sizeKey(p.size_cm) === sizeKey(parsed.size) || cmClose(p.size_cm, q, 0.3))
  if (!bySize.length) {
    const have = [...new Set(byGsm.map((p) => p.size_cm))].slice(0, 8)
    return `No ${parsed.word} ${parsed.gsm} GSM in ${parsed.size} cm. Sizes in cm that exist: ${have.join(', ')}.`
  }
  const have = [...new Set(bySize.map((p) => Number(p.packet_weight)))].sort((a, b) => a - b)
  return `No product with packet weight ${parsed.weight} kg for that size. Weights that exist: ${have.join(', ')} kg.`
}

// One typed line -> what the screen shows for it: empty | incomplete | error | pick | ok.
// `line` is { text, pick } where pick is the product_id chosen when several products fit.
export function evalEntryLine(line, products, words) {
  return evalEntryLineImpl(line, products, words)
}

// Packets typed as a plain number or as the sheet's arithmetic: "67", "22x3+1x1", "22x3,1x1 => 67".
// A total typed after => is only a cross-check. -> { packets, error }
export function parsePacketsText(text) {
  const s = String(text ?? '').toLowerCase().replace(/×/g, 'x')
    .replace(/(\d)\s*[x*]\s*(\d)/g, '$1x$2').replace(/\s*([,+;])\s*/g, '$1').replace(/\s*(=>|->|=)\s*/g, '$1').trim()
  if (!s) return { packets: null, error: null }
  const wm = s.match(new RegExp(`(?:=>|->|=)(${NUM})`))
  const expr = wm ? s.slice(0, wm.index) : s
  let sum = 0
  let counted = 0
  for (const g of expr.split(/[,+;]/).map((x) => x.trim()).filter(Boolean)) {
    const m = g.match(new RegExp(`^(${NUM})x(${NUM})$`))
    if (m) { sum += Number(m[1]) * Number(m[2]); counted += 1 } else if (new RegExp(`^${NUM}$`).test(g)) { sum += Number(g); counted += 1 } else return { packets: null, error: `Can't read "${g}". Type a number like 67, or 22x3+1x1.` }
  }
  if (counted === 0 && wm) return { packets: Number(wm[1]), error: null }
  if (counted === 0) return { packets: null, error: 'Type the packets, for example 67 or 22x3+1x1.' }
  const packets = round3(sum)
  if (wm && Math.abs(packets - Number(wm[1])) > 0.001) return { packets: null, error: `That adds up to ${packets}, but you typed ${wm[1]}. Check the numbers.` }
  if (!(packets > 0)) return { packets: null, error: 'Packets must be above 0.' }
  return { packets, error: null }
}

function evalEntryLineImpl(line, products, words) {
  const parsed = parseEntryText(line.text, words)
  if (parsed.empty) return { status: 'empty' }
  if (parsed.errors.length) return { status: 'error', message: parsed.errors[0] }
  if (parsed.missing.length) return { status: 'incomplete', message: `Still needs: ${parsed.missing.join(', ')}` }
  const { candidates, approx } = findProducts(parsed, products)
  if (candidates.length === 0) return { status: 'error', message: explainNoMatch(parsed, products) }
  const product = candidates.length === 1 ? candidates[0] : candidates.find((cand) => cand.product_id === line.pick) || null
  if (!product) return { status: 'pick', candidates, message: 'More than one product fits. Add the packet weight to the line, or pick one:' }
  return { status: 'ok', product, approx, packets: parsed.packets, notes: parsed.notes }
}

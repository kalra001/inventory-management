// Stock Check: understands a typed message like "how much endura 290 gsm 28 by 40 do we have?"
// and answers from the stock list. Plain code, no AI: it pulls out clues (variety, GSM, size),
// drops filler words, fixes small typos, and suggests what to type when it can't match.
// Pure functions, read-only: nothing here touches the database.
import { familyOf, sizeKey, STANDARD_SIZES_IN } from './orderPlan'
import { sizeMatchesInches, SIZE_TOLERANCE_IN, parseSizePair } from './sizeMatch'

const MAX_CARDS = 12

const FAMILY_WORDS = ['endura', 'ultima', 'easyfold']
const FAMILY_LABEL = { endura: 'Endura', ultima: 'Ultima', easyfold: 'Easyfold' }

// words that carry no product meaning (English + common Hinglish)
const FILLER = new Set((
  'a an the is are was am be do does did we you i me my our us it its this that these those ' +
  'how much many what whats which who when where why can could would should will shall may ' +
  'have has had having left remaining remain balance qty quantity stock stocks available avail availability ' +
  'check show tell give get need want know see find search look lookup status info details detail please pls plz ' +
  'of in on at to for from with and or by about any some all item items product products size sizes ' +
  'paper papers packet packets pkt pkts kg kgs ton tons cm inch inches in. gsm ' +
  'kitna kitne kitni hai hain ho ka ki ke kya batao bata dikhao dikha mein me maal wala wali wale hamare apne abhi ' +
  'ye yeh woh wo aur ya se ko par'
).split(/\s+/))

function levenshtein(a, b) {
  const m = a.length
  const n = b.length
  if (Math.abs(m - n) > 3) return 99
  const dp = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)])
  for (let j = 0; j <= n; j++) dp[0][j] = j
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      )
    }
  }
  return dp[m][n]
}

// closest word in vocab, allowing 1 typo for short words and 2 for longer ones
function closest(word, vocab) {
  if (word.length < 4) return null
  const allowed = word.length >= 6 ? 2 : 1
  let best = null
  let bestDist = allowed + 1
  for (const v of vocab) {
    const d = levenshtein(word, v)
    if (d < bestDist) {
      best = v
      bestDist = d
    }
  }
  return best
}

function buildVocab(stock) {
  const words = new Set()
  for (const s of stock) {
    for (const w of String(s.variety ?? '').toLowerCase().split(/[^a-z]+/)) {
      if (w.length >= 4 && !FILLER.has(w)) words.add(w)
    }
  }
  return words
}

// ---- reading the message -------------------------------------------------

function parseClues(text, stock) {
  let s = ` ${text.toLowerCase()} `.replace(/[?!,;:()"'’]/g, ' ')
  const clues = { family: null, gsm: null, size: null, rest: [], unknown: [], corrections: [] }

  // easy fold / easy-fold / easyfold are one word
  s = s.replace(/easy[\s-]*fold/g, ' easyfold ')

  // size: 28*40, 28x40, 28 x 40, 28 by 40  ->  28*40
  const sizeRe = /(\d+(?:\.\d+)?)\s*(?:\*|x|×|by)\s*(\d+(?:\.\d+)?)/
  const sm = s.match(sizeRe)
  if (sm) {
    clues.size = `${sm[1]}*${sm[2]}`
    s = s.replace(sm[0], ' ')
  }

  // gsm: "290 gsm" / "gsm 290", or a lone 3-digit number
  const g1 = s.match(/(\d{2,3})\s*gsm/) || s.match(/gsm\s*(\d{2,3})/)
  if (g1) {
    clues.gsm = Number(g1[1])
    s = s.replace(g1[0], ' ')
  }

  const vocab = buildVocab(stock)
  for (const raw of s.split(/\s+/).filter(Boolean)) {
    const tok = raw.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '')
    if (!tok || FILLER.has(tok)) continue
    if (/^\d+$/.test(tok)) {
      if (clues.gsm === null && tok.length === 3) clues.gsm = Number(tok)
      else clues.unknown.push(tok)
      continue
    }
    if (FAMILY_WORDS.includes(tok)) { clues.family = FAMILY_LABEL[tok]; continue }
    const fam = closest(tok, FAMILY_WORDS)
    if (fam) {
      clues.family = FAMILY_LABEL[fam]
      clues.corrections.push([tok, FAMILY_LABEL[fam]])
      continue
    }
    if (vocab.has(tok)) { clues.rest.push(tok); continue }
    const near = closest(tok, vocab)
    if (near) {
      clues.rest.push(near)
      clues.corrections.push([tok, near])
      continue
    }
    clues.unknown.push(tok)
  }
  return clues
}

function hasClues(c) {
  return Boolean(c.family || c.gsm || c.size || c.rest.length)
}

function matches(clues, stock) {
  const k = clues.size ? sizeKey(clues.size) : null
  return stock.filter((s) => {
    if (clues.family && familyOf(s) !== clues.family) return false
    if (clues.gsm && Number(s.gsm) !== clues.gsm) return false
    // inch size within the tolerance (26*38 also finds 26.1*38); a cm size must match exactly
    if (k && !sizeMatchesInches(clues.size, s.size_in) && sizeKey(s.size_cm) !== k) return false
    if (clues.rest.length) {
      const hay = `${s.product_id} ${s.variety}`.toLowerCase()
      if (!clues.rest.every((w) => hay.includes(w))) return false
    }
    return true
  })
}

// a message that can be typed again to get the same search (used by suggestion buttons)
function canonical(c) {
  return [c.family, c.gsm ? `${c.gsm} gsm` : null, c.size, ...c.rest].filter(Boolean).join(' ')
}

function describe(c) {
  return canonical(c) || 'that'
}

function sortRows(rows) {
  return [...rows].sort((a, b) =>
    String(a.variety).localeCompare(String(b.variety))
    || (a.gsm ?? 0) - (b.gsm ?? 0)
    || (parseFloat(a.size_in) || 0) - (parseFloat(b.size_in) || 0)
    || String(a.size_cm).localeCompare(String(b.size_cm), undefined, { numeric: true })
  )
}

// examples built from products that really exist, so they always work when tapped
function exampleChips(stock) {
  const seen = new Set()
  const out = []
  for (const s of sortRows(stock)) {
    const fam = familyOf(s)
    const key = sizeKey(s.size_in)
    const std = STANDARD_SIZES_IN.find((x) => sizeKey(x) === key)
    if (!fam || !std || !s.gsm) continue
    const q = `${fam} ${s.gsm} ${std}`
    if (seen.has(q)) continue
    seen.add(q)
    out.push({ label: q, query: q })
    if (out.length >= 3) break
  }
  return out
}

// distinct inch sizes, with 28*40 and 40*28 counted as one (shown the standard way round)
function distinctSizes(rows) {
  const byKey = new Map()
  for (const r of rows) {
    const key = sizeKey(r.size_in)
    if (!key || byKey.has(key)) continue
    byKey.set(key, STANDARD_SIZES_IN.find((x) => sizeKey(x) === key) ?? r.size_in)
  }
  return [...byKey.values()]
}

function distinct(values) {
  return [...new Set(values.filter((v) => v !== null && v !== undefined && v !== ''))]
}

// ---- the reply -----------------------------------------------------------

export function helpReply(stock) {
  return {
    text: 'Ask me how much stock there is of an item. Type the variety, GSM and size, in any order.',
    cards: [],
    chips: exampleChips(stock),
  }
}

export function answer(text, stock) {
  const message = (text ?? '').trim()
  if (!message) return helpReply(stock)

  // a full product ID typed or pasted
  const lower = message.toLowerCase()
  const byId = stock.filter((s) => lower.includes(String(s.product_id).toLowerCase()))
  if (byId.length > 0) {
    return { text: `Found ${byId.length === 1 ? 'it' : `${byId.length} items`}:`, cards: sortRows(byId), chips: [] }
  }

  const clues = parseClues(message, stock)
  const notes = []
  for (const [from, to] of clues.corrections) notes.push(`Reading "${from}" as ${to}.`)
  if (clues.unknown.length && hasClues(clues)) notes.push(`Ignored: ${clues.unknown.join(', ')}.`)

  if (!hasClues(clues)) {
    return {
      text: "I couldn't understand that. Type the variety, GSM and size, for example:",
      cards: [],
      chips: exampleChips(stock),
      notes,
    }
  }

  const found = matches(clues, stock)

  if (found.length === 0) {
    // work out which part didn't match and show what does exist
    for (const key of ['gsm', 'size', 'family']) {
      if (!clues[key]) continue
      const relaxed = { ...clues, [key]: null }
      const near = matches(relaxed, stock)
      if (near.length === 0) continue
      let values
      let toLabel
      if (key === 'gsm') { values = distinct(near.map((r) => Number(r.gsm))).sort((a, b) => a - b); toLabel = (v) => `${v} gsm` }
      else if (key === 'size') { values = distinctSizes(near); toLabel = (v) => v }
      else { values = distinct(near.map((r) => familyOf(r))); toLabel = (v) => v }
      const chips = values.slice(0, 10).map((v) => ({
        label: toLabel(v),
        query: canonical({ ...relaxed, [key]: v }),
      }))
      const what = key === 'gsm' ? 'GSM' : key === 'size' ? 'size' : 'variety'
      return {
        text: `I couldn't find ${describe(clues)}. ${describe(relaxed)} exists in these ${what}s, tap one:`,
        cards: [],
        chips,
        notes,
      }
    }
    return {
      text: `I couldn't find ${describe(clues)}. Try something like:`,
      cards: [],
      chips: exampleChips(stock),
      notes,
    }
  }

  if (found.length > MAX_CARDS) {
    let chips = []
    let ask = ''
    if (!clues.family) {
      ask = 'variety'
      chips = distinct(found.map((r) => familyOf(r))).map((v) => ({ label: v, query: canonical({ ...clues, family: v }) }))
    }
    if (chips.length === 0 && !clues.gsm) {
      ask = 'GSM'
      chips = distinct(found.map((r) => Number(r.gsm))).sort((a, b) => a - b)
        .map((v) => ({ label: `${v} gsm`, query: canonical({ ...clues, gsm: v }) }))
    }
    if (chips.length === 0 && !clues.size) {
      ask = 'size'
      chips = distinctSizes(found).slice(0, 12).map((v) => ({ label: v, query: canonical({ ...clues, size: v }) }))
    }
    if (chips.length > 0) {
      return { text: `That matches ${found.length} items. Add a ${ask} to narrow it down:`, cards: [], chips, notes }
    }
    return { text: `That matches ${found.length} items, showing the first ${MAX_CARDS}. Add more detail to narrow it down.`, cards: sortRows(found).slice(0, MAX_CARDS), chips: [], notes }
  }

  if (clues.size && parseSizePair(clues.size)) {
    const q = parseSizePair(clues.size)
    const approx = found.filter((r) => {
      const z = parseSizePair(r.size_in)
      return z && !((z[0] === q[0] && z[1] === q[1]) || (z[0] === q[1] && z[1] === q[0]))
    })
    if (approx.length > 0) {
      notes.push(`Sizes within ±${SIZE_TOLERANCE_IN} in of ${clues.size} are included (${[...new Set(approx.map((r) => r.size_in))].join(', ')}).`)
    }
  }

  return {
    text: found.length === 1 ? `Stock for ${describe(clues)}:` : `${found.length} items match ${describe(clues)}:`,
    cards: sortRows(found),
    chips: [],
    notes,
  }
}

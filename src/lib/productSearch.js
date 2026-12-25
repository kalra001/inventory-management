// Product search shared by the Stock page and the product pickers: every word typed must match
// somewhere on the product (ID, variety, GSM, size), in any order, so "Endura 28*40" works.
// A size like 28*40 also finds 40*28, and inch sizes within 0.5 inch of it.
import { sizeMatchesInches } from './sizeMatch'

// if the query looks like "28*40", also try "40*28" so a search for one
// orientation of a size still finds it stored the other way round
function queryVariants(q) {
  const parts = q.split('*')
  if (parts.length === 2 && parts[0].trim() && parts[1].trim()) {
    return [q, `${parts[1].trim()}*${parts[0].trim()}`]
  }
  return [q]
}

export function matchesSearch(row, q) {
  const haystacks = [row.product_id, row.variety, row.gsm, row.size_cm, row.size_in]
    .map((v) => (v === null || v === undefined ? '' : String(v).toLowerCase()))
  return q.split(/\s+/).filter(Boolean).every((token) =>
    queryVariants(token).some((variant) => haystacks.some((h) => h.includes(variant)))
    // an inch size also matches sizes a little off it: 26*38 finds 26.1*38 (within 0.5 in)
    || sizeMatchesInches(token, row.size_in)
  )
}

// every word typed must appear in the text (any order); "102*71" also finds "71*102"
export function matchesWords(text, q) {
  const hay = String(text ?? '').toLowerCase()
  return q.split(/\s+/).filter(Boolean).every((token) => queryVariants(token).some((v) => hay.includes(v)))
}

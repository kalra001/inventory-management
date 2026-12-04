// Supabase returns at most 1000 rows per request. fetchAll keeps asking for the
// next 1000 until everything is in, so long lists are never silently cut off.
//
// Pass a function that builds the query (a fresh builder is needed for each page),
// and make sure its .order(...) ends on a unique column (e.g. the id) so pages
// don't overlap or skip rows. Returns { data, error } like a normal query.
const PAGE_SIZE = 1000

export async function fetchAll(buildQuery) {
  const all = []
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await buildQuery().range(from, from + PAGE_SIZE - 1)
    if (error) return { data: null, error }
    all.push(...(data ?? []))
    if (!data || data.length < PAGE_SIZE) return { data: all, error: null }
  }
}

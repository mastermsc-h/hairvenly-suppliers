// Alle Zeilen einer Supabase-Abfrage laden (PostgREST liefert max. 1.000 je Anfrage).
// Statt Seite für Seite nacheinander werden bis zu `parallel` Seiten gleichzeitig geholt — das spart
// bei 5.000 Zeilen vier von fünf Wartezeiten. Die Abfrage muss eine feste Reihenfolge haben (order …),
// sonst können Zeilen zwischen den Seiten doppelt sein oder fehlen (gilt genauso für das alte Verfahren).
type Antwort<T> = PromiseLike<{ data: T[] | null; error: { message: string } | null }>;

export async function alleSeiten<T>(build: (from: number, to: number) => Antwort<T>, opts: { seite?: number; parallel?: number; max?: number } = {}): Promise<T[]> {
  const seite = opts.seite ?? 1000;
  const parallel = opts.parallel ?? 4;
  const max = opts.max ?? 200_000;
  const out: T[] = [];
  for (let start = 0; start < max; start += seite * parallel) {
    const starts = Array.from({ length: parallel }, (_, i) => start + i * seite).filter((s) => s < max);
    const teile = await Promise.all(starts.map((s) => build(s, s + seite - 1)));
    for (const { data, error } of teile) {
      if (error) throw new Error(error.message);
      out.push(...(data ?? []));
      if (!data || data.length < seite) return out;
    }
  }
  return out;
}

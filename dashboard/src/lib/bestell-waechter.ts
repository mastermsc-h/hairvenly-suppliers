/**
 * Bestell-Wächter: Ist eine Auslandsbestellung „nur das Nötigste"?
 *
 * Reine Logik (keine Imports) — getestet in scripts/smoke/bestell-waechter.spec.mjs.
 *
 * Je Position (Methode + Länge + Farbe) gegen den Topseller-Tab (Lager, unterwegs, Verkauf 30/90 Tage):
 *   Verkauf/Tag  = höherer Wert aus Ø 90 Tagen und Ø 30 Tagen (vorsichtig → eher zu wenig Warnungen)
 *   vorhanden    = Lager + unterwegs − diese Bestellung (falls schon im Sheet als „unterwegs")
 *   Reichweite   = Lieferzeit + Bestellrhythmus + Puffer (Amanda 42+14+14, China 56+14+14, Türkei 14+14+14)
 *   nötig        = Verkauf/Tag × Reichweite − vorhanden (≥ 0)
 *   zu viel      = bestellt − nötig, gemeldet erst ab Toleranz max(300 g, 25 % der Position)
 * Kein Verkauf in 90 Tagen bei vorhandenem Lager → ganze Menge „zu viel" (Ladenhüter).
 * Kein Verkauf, aber auch kein Lager → nicht bewertbar (war vermutlich ausverkauft).
 */

export type Qualitaet = "glatt" | "wellig";

export interface WaechterPosition {
  methode: string;
  laenge: string;
  farbe: string;
  mengeG: number;
}

export interface WaechterProdukt {
  /** Gruppenname im Topseller-Tab, z.B. "Standard Tapes (Russisch Glatt)", "Tapes 55CM (Usbekisch Wellig)". */
  gruppe: string;
  /** Produkttitel, z.B. "#Pearl White | Eisblond | Echthaar …". */
  titel: string;
  lagerG: number;
  unterwegsG: number;
  verkauft30G: number;
  verkauft90G: number;
  /** Menge dieser Bestellung, die im Sheet schon als „unterwegs" zählt. */
  eigeneUnterwegsG?: number;
}

export interface WaechterZeile {
  position: WaechterPosition;
  produkt: string | null;
  vorhandenG: number;
  verkaufMonatG: number;
  /** Monate, die der vorhandene Bestand ohne diese Bestellung reicht; null = kein Verkauf. */
  reichweiteMonate: number | null;
  noetigG: number;
  zuVielG: number;
  bewertung: "ok" | "zu_viel" | "ladenhueter" | "nicht_bewertbar" | "nicht_gefunden";
}

export interface WaechterErgebnis {
  qualitaet: Qualitaet;
  reichweiteTage: number;
  bestelltG: number;
  noetigG: number;
  zuVielG: number;
  zeilen: WaechterZeile[];
  /** Warnen, wenn mindestens 500 g zu viel. */
  warnen: boolean;
}

export const RHYTHMUS_TAGE = 14;
export const PUFFER_TAGE = 14;
export const LIEFERZEIT_TAGE = { amanda: 42, china: 56, tuerkei: 14 } as const;
export const WARN_AB_G = 500;

const norm = (s: string) =>
  s.toLowerCase().replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "");

/** Methode des Bestell-Wizards → passt der Topseller-Gruppenname dazu? */
export function gruppePasst(gruppe: string, methode: string, laenge: string, q: Qualitaet): boolean {
  const g = gruppe.toLowerCase();
  const m = methode.toLowerCase();
  const isMini = /mini/.test(m);
  if (/mini/.test(g) !== isMini) return false;
  let schluessel: string;
  if (/clip/.test(m)) schluessel = "clip";
  else if (isMini) schluessel = "mini";
  else if (/butterfly/.test(m)) schluessel = "butterfly";
  else if (/invisible/.test(m)) schluessel = "invisible";
  else if (/genius/.test(m)) schluessel = "genius";
  else if (/classic/.test(m)) schluessel = "classic";
  else if (/bonding/.test(m)) schluessel = "bonding";
  else if (/pony/.test(m)) schluessel = "pony";
  else if (/tape/.test(m)) schluessel = "tape";
  else schluessel = norm(m.split(/\s+/)[0] ?? "");
  if (!g.includes(schluessel)) return false;
  // "Tapes" darf nicht "Invisible Tapes" treffen (und umgekehrt durch den Schlüssel oben)
  if (schluessel === "tape" && /invisible/.test(g)) return false;
  const l = laenge.toLowerCase().replace(/\s+/g, "");
  if (schluessel === "clip") return l !== "" && g.replace(/\s+/g, "").includes(l);
  // Wellig: Länge steht im Gruppennamen ("55CM"); glatt hat nur eine Länge (60 cm)
  if (q === "wellig" && l) return g.replace(/\s+/g, "").includes(l);
  return true;
}

/** Farbe der Bestellung → Produkt. Exakter Treffer vor Teiltreffer; kurze Codes ("2") nie als Teiltreffer. */
export function findeProdukt(pos: WaechterPosition, produkte: WaechterProdukt[], q: Qualitaet): WaechterProdukt | null {
  const kandidaten = produkte.filter((p) => gruppePasst(p.gruppe, pos.methode, pos.laenge, q));
  const c = norm(pos.farbe.replace(/\b(us|ru)\s*(wellig|wellige|glatt)\b/gi, ""));
  if (!c) return null;
  const teile = kandidaten.map((p) => {
    const seg = p.titel.split("|")[0] ?? "";
    return { p, seg: norm(seg), code: norm(seg.trim().split(/\s+/)[0] ?? "") };
  });
  const exakt = teile.find((t) => t.seg === c) ?? teile.find((t) => t.code === c);
  if (exakt) return exakt.p;
  if (c.length >= 3) {
    const enthalten = teile.filter((t) => t.seg.startsWith(c) || t.code.startsWith(c));
    if (enthalten.length === 1) return enthalten[0].p;
    const umgekehrt = teile.filter((t) => t.code.length >= 3 && c.startsWith(t.code)).sort((a, b) => b.code.length - a.code.length);
    if (umgekehrt.length) return umgekehrt[0].p;
    // Tippfehler mit doppelten Buchstaben ("VANILA OMBRE" ↔ "#Vanilla Ombré Balayage")
    const einfach = (s: string) => s.replace(/(.)\1+/g, "$1");
    const ce = einfach(c);
    const tipp = teile.filter((t) => einfach(t.seg).startsWith(ce));
    if (tipp.length === 1) return tipp[0].p;
  }
  return null;
}

export function pruefeBestellung(
  positionen: WaechterPosition[],
  produkte: WaechterProdukt[],
  opt: { qualitaet: Qualitaet; lieferzeitTage: number },
): WaechterErgebnis {
  const reichweiteTage = opt.lieferzeitTage + RHYTHMUS_TAGE + PUFFER_TAGE;
  const zeilen: WaechterZeile[] = positionen
    .filter((p) => p.mengeG > 0)
    .map((position) => {
      const p = findeProdukt(position, produkte, opt.qualitaet);
      if (!p) return { position, produkt: null, vorhandenG: 0, verkaufMonatG: 0, reichweiteMonate: null, noetigG: 0, zuVielG: 0, bewertung: "nicht_gefunden" as const };
      const proTag = Math.max(p.verkauft90G / 90, p.verkauft30G / 30, 0);
      const vorhandenG = Math.max(0, p.lagerG) + Math.max(0, p.unterwegsG - (p.eigeneUnterwegsG ?? 0));
      const verkaufMonatG = Math.round(proTag * 30);
      const reichweiteMonate = proTag > 0 ? Math.round((vorhandenG / proTag / 30) * 10) / 10 : null;
      const basis = { position, produkt: p.titel, vorhandenG, verkaufMonatG, reichweiteMonate };
      if (proTag === 0) {
        return p.lagerG > 0
          ? { ...basis, noetigG: 0, zuVielG: position.mengeG, bewertung: "ladenhueter" as const }
          : { ...basis, noetigG: 0, zuVielG: 0, bewertung: "nicht_bewertbar" as const };
      }
      const noetigG = Math.max(0, Math.round(proTag * reichweiteTage - vorhandenG));
      const ueber = position.mengeG - noetigG;
      const toleranz = Math.max(300, position.mengeG * 0.25);
      return ueber > toleranz
        ? { ...basis, noetigG, zuVielG: Math.round(ueber), bewertung: "zu_viel" as const }
        : { ...basis, noetigG, zuVielG: 0, bewertung: "ok" as const };
    });
  const bestelltG = zeilen.reduce((s, z) => s + z.position.mengeG, 0);
  const noetigG = zeilen.reduce((s, z) => s + Math.min(z.noetigG, z.position.mengeG), 0);
  const zuVielG = zeilen.reduce((s, z) => s + z.zuVielG, 0);
  return { qualitaet: opt.qualitaet, reichweiteTage, bestelltG, noetigG, zuVielG, zeilen, warnen: zuVielG >= WARN_AB_G };
}

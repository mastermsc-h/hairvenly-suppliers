/**
 * Auffälligkeiten auf den Geschäftskonten (Kontoumsätze-Seite, Warnbanner ganz oben).
 * Rein funktional (keine Imports zur Laufzeit) — Smoke-Test: scripts/smoke/bank-auffaelligkeiten.spec.mjs.
 * Ergänzt die Lieferanten-Prüfung (zahlungs-pruefung.ts), die Rechnungsnummern bei Amanda/Ebru prüft.
 *
 * Stufen: "rot" = sofort handeln (Geld weg / Zahlung geplatzt), "gelb" = bitte anschauen.
 * Umsatz-bezogene Warnungen haben einen Schlüssel "<regel>:<bank_transaction_id>" und lassen sich
 * abhaken (Tabelle zahlungs_warnungen_quittiert). Zustands-Warnungen (Kontostand, Abruf) verschwinden
 * von selbst, sobald der Zustand wieder passt.
 */

export type AuffTx = {
  id: string;
  account_iban: string | null;
  booking_date: string; // YYYY-MM-DD
  amount: number;
  counterparty_name: string | null;
  purpose: string | null;
  posting_text: string | null;
  kategorie: string | null;
};

export type AuffRegel =
  | "rueckbuchung"
  | "mahnung"
  | "zinsen"
  | "doppelt"
  | "ungewoehnlich_hoch"
  | "neuer_empfaenger"
  | "saldo_negativ"
  | "gehaltskonto_knapp"
  | "shopify_fehlt"
  | "abruf_alt"
  | "unklar_alt";

export type Auffaelligkeit = {
  schluessel: string | null; // null = nicht abhakbar (Zustand)
  regel: AuffRegel;
  stufe: "rot" | "gelb";
  titel: string;
  text: string;
  datum?: string;
  betrag?: number;
  konto?: string | null;
  txId?: string;
};

export type AuffOptionen = {
  heute: string; // YYYY-MM-DD (Berlin)
  berlinStunde: number;
  jetztMs: number;
  letzterAbruf: string | null; // ISO
  salden: { iban: string; saldo: number }[];
  fensterTage?: number; // Umsätze der letzten n Tage prüfen (Standard 14)
};

const TAG_MS = 86_400_000;
const tageZwischen = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / TAG_MS);
const plusTage = (iso: string, n: number) => new Date(Date.parse(iso) + n * TAG_MS).toISOString().slice(0, 10);
const eur = (n: number) => n.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €";

const TARGO_BLZ = "30020900";
/** Kategorien ohne echten Aufwand oder mit eigener Prüfung → keine Betrags-/Empfänger-Warnungen. */
const OHNE_BETRAGSPRUEFUNG = new Set(["umbuchung", "umbuchung_gehalt", "investition", "kredit_auszahlung", "aus_kredit", "privat", "aus_wareneinkauf", "aus_versand"]);
const istSteuer = (k: string | null) => !!k && k.startsWith("st_");

const RE_RUECK = /R(Ü|UE)CKLASTSCHRIFT|MANGELS\s+DECKUNG|R(Ü|UE)CKBUCHUNG|RETOURE\s+LASTSCHRIFT|LASTSCHRIFTR(Ü|UE)CKGABE|R(Ü|UE)CKGABE\s+LASTSCHRIFT|NICHT\s+EINGEL(Ö|OE)ST/i;
const RE_MAHNUNG = /\bMAHNUNG|MAHNGEB(Ü|UE)HR|INKASSO|S(Ä|AE)UMNISZUSCHL|VOLLSTRECKUNG|PF(Ä|AE)NDUNG/i;
const RE_ZINSEN = /(SOLL|(Ü|UE)BERZIEHUNGS)\s?ZINS|DISPOZINS|GEDULDETE\s+(Ü|UE)BERZIEHUNG/i;

/** Verwendungszweck ohne BIC-Schreibweise (wie rows.ts normZweck — hier ohne Import, wegen Smoke-Test). */
export function normZweck(p: string | null | undefined): string {
  return (p ?? "").replace(/BIC:?\s*[A-Z0-9]{8,11}/gi, " ").replace(/:[A-Z0-9]{8,11}(?=\s+IBAN)/g, " ").toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function normName(n: string | null): string {
  return (n ?? "").toLowerCase().replace(/\b(gmbh|ag|kg|co|e\.?\s?k\.?|ug|se|ltd|limited)\b/g, "").replace(/[^a-z0-9äöüß]+/g, " ").trim();
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

const kontoLabel = (iban: string | null) => (iban ? `…${iban.slice(-4)}` : "");

export function pruefeKonten(txs: AuffTx[], o: AuffOptionen): Auffaelligkeit[] {
  const fenster = o.fensterTage ?? 14;
  const ab = plusTage(o.heute, -fenster);
  const sortiert = [...txs].sort((a, b) => a.booking_date.localeCompare(b.booking_date) || a.id.localeCompare(b.id));
  const imFenster = sortiert.filter((t) => t.booking_date >= ab && t.booking_date <= o.heute);
  const out: Auffaelligkeit[] = [];
  const text = (t: AuffTx) => `${t.purpose ?? ""} ${t.posting_text ?? ""}`;
  const wer = (t: AuffTx) => t.counterparty_name?.trim() || "Unbekannt";

  // 1–3: Schlüsselwörter im Verwendungszweck
  for (const t of imFenster) {
    const s = text(t);
    if (RE_RUECK.test(s)) {
      out.push({
        schluessel: `bank_rueckbuchung:${t.id}`, regel: "rueckbuchung", stufe: "rot",
        titel: `Lastschrift geplatzt / zurückgebucht: ${wer(t)}`,
        text: "Eine Lastschrift wurde zurückgegeben (z. B. mangels Deckung). Die Zahlung ist dann NICHT erfolgt — Empfänger informieren und neu überweisen, sonst drohen Mahnung und Gebühren.",
        datum: t.booking_date, betrag: t.amount, konto: t.account_iban, txId: t.id,
      });
    } else if (RE_MAHNUNG.test(s)) {
      out.push({
        schluessel: `bank_mahnung:${t.id}`, regel: "mahnung", stufe: "rot",
        titel: `Mahnung / Säumnis / Inkasso: ${wer(t)}`,
        text: "Im Verwendungszweck steht eine Mahnung, ein Säumniszuschlag, Inkasso oder Pfändung. Prüfen, welche Zahlung zu spät oder nicht kam.",
        datum: t.booking_date, betrag: t.amount, konto: t.account_iban, txId: t.id,
      });
    } else if (t.amount < 0 && RE_ZINSEN.test(s)) {
      out.push({
        schluessel: `bank_zinsen:${t.id}`, regel: "zinsen", stufe: "gelb",
        titel: `Überziehungszinsen auf Konto ${kontoLabel(t.account_iban)}`,
        text: "Das Konto war im Minus — dafür berechnet die Bank Zinsen. Rechtzeitig Geld umbuchen.",
        datum: t.booking_date, betrag: t.amount, konto: t.account_iban, txId: t.id,
      });
    }
  }

  // 4: doppelte Abbuchung (gleicher Empfänger + Betrag auf demselben Konto, ≤ 7 Tage, ab 100 €).
  // Gleicher Zweck (ohne BIC-Schreibweise) = derselbe Vorgang zweimal → immer melden.
  // Anderer Zweck (z. B. andere Kartenzeit) = eigene Zahlungen → nur melden, wenn der Betrag
  // bei diesem Empfänger NICHT ohnehin regelmäßig vorkommt (z. B. 500-€-Kartenaufladungen).
  for (const t of imFenster) {
    if (t.amount > -100 || (t.kategorie ?? "").startsWith("umbuchung")) continue;
    const name = normName(t.counterparty_name);
    if (!name) continue;
    const gleiche = sortiert.filter(
      (v) => v.id !== t.id && v.amount === t.amount && normName(v.counterparty_name) === name && v.account_iban === t.account_iban,
    );
    const vorher = gleiche.find(
      (v) => (v.booking_date < t.booking_date || (v.booking_date === t.booking_date && v.id < t.id)) &&
        tageZwischen(v.booking_date, t.booking_date) <= 7,
    );
    if (!vorher) continue;
    const gleicherZweck = normZweck(vorher.purpose) === normZweck(t.purpose);
    const routine = gleiche.filter((v) => v.booking_date < t.booking_date && tageZwischen(v.booking_date, t.booking_date) <= 60).length >= 3;
    if (!gleicherZweck && routine) continue;
    out.push({
      schluessel: `bank_doppelt:${t.id}`, regel: "doppelt", stufe: "rot",
      titel: `Doppelt? ${wer(t)} · ${eur(-t.amount)}`,
      text: gleicherZweck
        ? `Derselbe Umsatz (gleicher Betrag, gleicher Verwendungszweck) steht am ${vorher.booking_date.split("-").reverse().join(".")} schon einmal da. Im Kontoauszug prüfen, ob wirklich zweimal abgebucht wurde.`
        : `Derselbe Betrag ging am ${vorher.booking_date.split("-").reverse().join(".")} schon einmal an diesen Empfänger. Prüfen, ob versehentlich zweimal gezahlt wurde.`,
      datum: t.booking_date, betrag: t.amount, konto: t.account_iban, txId: t.id,
    });
  }

  // 5 + 6: ungewöhnlich hohe Zahlung / neuer Empfänger mit großem Betrag
  for (const t of imFenster) {
    if (t.amount >= 0 || OHNE_BETRAGSPRUEFUNG.has(t.kategorie ?? "") || istSteuer(t.kategorie)) continue;
    if (out.some((w) => w.txId === t.id)) continue; // schon gewarnt
    const name = normName(t.counterparty_name);
    if (!name) continue;
    const frueher = sortiert.filter(
      (v) => v.amount < 0 && normName(v.counterparty_name) === name && v.booking_date < t.booking_date &&
        tageZwischen(v.booking_date, t.booking_date) <= 365,
    );
    const betrag = -t.amount;
    if (frueher.length >= 3) {
      const med = median(frueher.map((v) => -v.amount));
      if (betrag >= 1000 && betrag > med * 3) {
        out.push({
          schluessel: `bank_hoch:${t.id}`, regel: "ungewoehnlich_hoch", stufe: "gelb",
          titel: `Ungewöhnlich hohe Zahlung: ${wer(t)} · ${eur(betrag)}`,
          text: `Sonst zahlt ihr an diesen Empfänger meist um die ${eur(med)} (${frueher.length} Zahlungen im letzten Jahr) — diesmal ${Math.round(betrag / med * 10) / 10}× so viel.`,
          datum: t.booking_date, betrag: t.amount, konto: t.account_iban, txId: t.id,
        });
      }
    } else if (frueher.length === 0 && betrag >= 3000 && t.kategorie !== "aus_personal") {
      out.push({
        schluessel: `bank_neu:${t.id}`, regel: "neuer_empfaenger", stufe: "gelb",
        titel: `Neuer Empfänger mit großem Betrag: ${wer(t)} · ${eur(betrag)}`,
        text: "An diesen Empfänger ging im letzten Jahr noch nie Geld. Kurz prüfen, ob die Zahlung gewollt ist (Betrugsmaschen nutzen oft neue Kontodaten).",
        datum: t.booking_date, betrag: t.amount, konto: t.account_iban, txId: t.id,
      });
    }
  }

  // 7: Konto im Minus
  for (const s of o.salden) {
    if (s.iban !== "PAYPAL" && s.saldo < 0) {
      out.push({
        schluessel: null, regel: "saldo_negativ", stufe: "rot",
        titel: `Konto ${kontoLabel(s.iban)} im Minus: ${eur(s.saldo)}`,
        text: "Lastschriften können platzen und die Bank berechnet Überziehungszinsen. Geld von einem anderen Konto umbuchen.",
        konto: s.iban, betrag: s.saldo,
      });
    }
  }

  // 8: Gehaltskonto reicht evtl. nicht für die restlichen Monatsausgaben (ab dem 15.)
  const targo = o.salden.find((s) => s.iban.startsWith("DE") && s.iban.slice(4, 12) === TARGO_BLZ);
  const tagImMonat = Number(o.heute.slice(8, 10));
  if (targo && tagImMonat >= 15) {
    const monat = o.heute.slice(0, 7);
    const vormonatDatum = new Date(Date.UTC(Number(o.heute.slice(0, 4)), Number(o.heute.slice(5, 7)) - 2, 1));
    const vormonat = vormonatDatum.toISOString().slice(0, 7);
    const raus = (m: string) => sortiert
      .filter((t) => t.account_iban === targo.iban && t.amount < 0 && t.booking_date.startsWith(m) && !(t.kategorie ?? "").startsWith("umbuchung"))
      .reduce((s, t) => s - t.amount, 0);
    const bedarf = raus(vormonat) - raus(monat);
    if (bedarf > 1000 && targo.saldo < bedarf * 0.9) {
      out.push({
        schluessel: null, regel: "gehaltskonto_knapp", stufe: targo.saldo < bedarf * 0.5 ? "rot" : "gelb",
        titel: `Gehaltskonto könnte knapp werden: ${eur(targo.saldo)} auf dem Konto`,
        text: `Letzten Monat gingen vom Gehaltskonto ${eur(raus(vormonat))} raus (Löhne, Krankenkassen, Miete …), diesen Monat bisher ${eur(raus(monat))}. Es fehlen voraussichtlich noch rund ${eur(bedarf - targo.saldo)} — rechtzeitig umbuchen, sonst platzen Lastschriften.`,
        konto: targo.iban, betrag: targo.saldo,
      });
    }
  }

  // 9: Shopify-Auszahlungen bleiben aus
  const shop = sortiert.filter((t) => t.kategorie === "ein_shop" && t.amount > 0);
  if (shop.length >= 5) {
    const letzte = shop[shop.length - 1].booking_date;
    const tage = tageZwischen(letzte, o.heute);
    if (tage >= 4) {
      out.push({
        schluessel: null, regel: "shopify_fehlt", stufe: tage >= 7 ? "rot" : "gelb",
        titel: `Seit ${tage} Tagen keine Shop-Auszahlung`,
        text: `Die letzte Auszahlung von Shopify/PayPal kam am ${letzte.split("-").reverse().join(".")}. Sonst kommt fast täglich Geld. In Shopify unter „Auszahlungen“ prüfen, ob etwas gesperrt oder zurückgehalten ist.`,
        datum: letzte,
      });
    }
  }

  // 10: Bank-Abruf hängt
  if (o.letzterAbruf) {
    const stunden = (o.jetztMs - Date.parse(o.letzterAbruf)) / 3_600_000;
    const tagsueber = o.berlinStunde >= 10 && o.berlinStunde <= 21;
    if (stunden > 26 || (tagsueber && stunden > 2)) {
      out.push({
        schluessel: null, regel: "abruf_alt", stufe: stunden > 26 ? "rot" : "gelb",
        titel: `Bank-Abruf seit ${Math.floor(stunden)} Std. ohne neue Daten`,
        text: "Kontostände und Umsätze hier sind nicht aktuell. Unten im Kasten „Bank-Abruf“ nachsehen — oft braucht die Bank nur eine neue Freigabe.",
      });
    }
  }

  // 11: lange nicht zugeordnete Umsätze (älter als 14 Tage, aus den letzten 90 Tagen)
  const unklar = sortiert.filter(
    (t) => (t.kategorie ?? "unklar") === "unklar" && t.amount !== 0 &&
      tageZwischen(t.booking_date, o.heute) > 14 && tageZwischen(t.booking_date, o.heute) <= 90,
  );
  if (unklar.length >= 3) {
    out.push({
      schluessel: null, regel: "unklar_alt", stufe: "gelb",
      titel: `${unklar.length} Umsätze seit über 2 Wochen nicht zugeordnet`,
      text: `Zusammen ${eur(unklar.reduce((s, t) => s + t.amount, 0))}. Ohne Kategorie fehlen sie in der Steuer- und Kostenrechnung — Kachel „Nicht zugeordnet“ anklicken und einordnen.`,
    });
  }

  // Rot zuerst, dann neueste zuerst
  return out.sort((a, b) => (a.stufe === b.stufe ? (b.datum ?? "9").localeCompare(a.datum ?? "9") : a.stufe === "rot" ? -1 : 1));
}

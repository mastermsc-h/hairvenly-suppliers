import { createServiceClient } from "@/lib/supabase/server";
import { EUST_NACHHOLUNG_ZEITRAUM, ladeUstMonate, SALON_NICHT_GEMELDET, ustFaelligkeit } from "@/lib/steuer/ust-monate";

type Sb = ReturnType<typeof createServiceClient>;

/**
 * USt-Wächter: Fehler in den Umsatzsteuer-Voranmeldungen, die Geld kosten oder bringen.
 *  - salon_fehlt  — Salon-Umsätze nicht gemeldet → Nachzahlung (Ledger-Posten oder SALON_NICHT_GEMELDET)
 *  - eust_fehlt   — EUSt aus Zollrechnungen nicht abgezogen → Erstattung (Ledger-Posten)
 *  - nachmeldung  — sonstige offene USt-Nachmeldung aus dem Ledger
 *  - naechste_va  — abgeschlossener Monat, noch nicht gemeldet: Steuerberater muss Salon + EUSt mitnehmen
 * Erledigt sich selbst: Ledger-Posten mit Ist → weg; Monat gemeldet/bezahlt → weg.
 * naechste_va kann zusätzlich abgehakt werden („Steuerberater informiert"), Schlüssel "ust:va:YYYY-MM".
 */
export type UstWarnArt = "salon_fehlt" | "eust_fehlt" | "nachmeldung" | "naechste_va";

export interface UstWarnung {
  schluessel: string;
  art: UstWarnArt;
  titel: string;
  text: string;
  /** + Nachzahlung, − Erstattung, 0 = nur Hinweis. */
  betrag: number;
  faellig: string | null;
  /** Betrag nur geschätzt (Ledger soll_schaetzung bzw. berechnet). */
  schaetzung: boolean;
  details: string[];
  schritte: string[];
  /** Fertiger Text für den Steuerberater (zum Kopieren, wird nie automatisch verschickt). */
  nachricht: string;
  /** Kann von Hand abgehakt werden (sonst erledigt es sich über den Ledger). */
  abhakbar: boolean;
}

export interface UstWarnStand {
  offen: UstWarnung[];
  nachzahlung: number;
  erstattung: number;
  /** nachzahlung − erstattung (+ = unterm Strich zu zahlen). */
  netto: number;
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const eur = (n: number) => `${n.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
const MON = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];
const monatLang = (m: string) => `${MON[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
const monatKurz = (m: string) => MON[Number(m.slice(5, 7)) - 1].slice(0, 3);

export async function ladeUstWarnungen(sb: Sb = createServiceClient()): Promise<UstWarnStand> {
  const heute = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" });
  const jahr = Number(heute.slice(0, 4));
  // Im Januar/Februar hängen die Voranmeldungen des Vorjahres noch offen
  const jahre = Number(heute.slice(5, 7)) <= 2 ? [jahr - 1, jahr] : [jahr];

  const [posten, quittiert, ...monateJe] = await Promise.all([
    sb.from("steuer_posten").select("id, zeitraum, jahr, richtung, soll_betrag, soll_schaetzung, ist_betrag, faellig_am, notiz")
      .eq("art", "ust_nachzahlung").in("jahr", jahre)
      .then((r) => {
        if (r.error) throw new Error(r.error.message);
        return (r.data ?? []) as Array<{ id: string; zeitraum: string; jahr: number; richtung: string; soll_betrag: number; soll_schaetzung: boolean | null; ist_betrag: number; faellig_am: string | null; notiz: string | null }>;
      }),
    sb.from("zahlungs_warnungen_quittiert").select("schluessel").like("schluessel", "ust:%")
      .then((r) => new Set(((r.data ?? []) as Array<{ schluessel: string }>).map((x) => x.schluessel))),
    ...jahre.map((j) => ladeUstMonate(j, sb)),
  ]);
  const monate = monateJe.flat();
  const offen: UstWarnung[] = [];

  // 1) Offene Nachmeldungen / Erstattungen aus dem Steuer-Ledger
  let salonImLedger = false;
  for (const p of posten) {
    if (Number(p.ist_betrag) !== 0 || !Number(p.soll_betrag)) continue;
    const betrag = (p.richtung === "erstattung" ? -1 : 1) * Number(p.soll_betrag);
    const faellig = p.faellig_am?.slice(0, 10) ?? null;
    const schaetzung = !!p.soll_schaetzung;
    if (p.zeitraum.startsWith("Salon")) {
      salonImLedger = true;
      const lueckeMonate = monate.filter((m) => m.salonFehlt && !m.salonNachgemeldet);
      const details = lueckeMonate.map((m) => `${monatLang(m.monat)}: Salon ${eur(m.salon)} brutto → ${eur(m.salonUst)} USt`);
      offen.push({
        schluessel: `ust:posten:${p.id}`,
        art: "salon_fehlt",
        titel: `Salon-Umsätze nicht gemeldet (${p.zeitraum.replace(/^Salon\s*/, "")})`,
        text: "In den Voranmeldungen steht nur der Shop-Umsatz Deutschland — die Salon-Dienstleistungen fehlen. Die USt darauf muss nachgezahlt werden — je früher berichtigt, desto besser.",
        betrag: r2(betrag),
        faellig,
        schaetzung,
        details: details.length ? details : p.notiz ? [p.notiz] : [],
        schritte: [
          "Steuerberater bitten, die Voranmeldungen der betroffenen Monate zu berichtigen (Salon-Umsätze in Kz. 81).",
          "Geld für die Nachzahlung zurücklegen — sie kommt als Bescheid, meist wenige Wochen nach der Berichtigung.",
          "Nach der Zahlung den Betrag bei den Vorauszahlungen als Ist eintragen — dann verschwindet diese Warnung.",
        ],
        nachricht:
          `Hallo, beim Abgleich unserer Umsatzsteuer-Voranmeldungen ist uns aufgefallen, dass die Salon-Umsätze (Dienstleistungen, Eingänge auf dem Treatwell-Konto) für ${p.zeitraum.replace(/^Salon\s*/, "")} nicht enthalten sind — in Kz. 81 steht jeweils nur der Shopify-Umsatz Deutschland. ` +
          `Nach unserer Rechnung fehlen rund ${eur(Math.abs(betrag))} Umsatzsteuer.${details.length ? `\n\n${details.join("\n")}` : ""}\n\nBitte die betroffenen Voranmeldungen berichtigen und die Salon-Umsätze ab sofort in jeder Voranmeldung mit aufnehmen. Danke!`,
        abhakbar: false,
      });
    } else if (p.zeitraum === EUST_NACHHOLUNG_ZEITRAUM || /eust/i.test(p.zeitraum)) {
      offen.push({
        schluessel: `ust:posten:${p.id}`,
        art: "eust_fehlt",
        titel: "Einfuhrumsatzsteuer nicht abgezogen",
        text: "Für diese Zollrechnungen wurde die EUSt bezahlt, steht aber in keiner Voranmeldung als Vorsteuer (Kz. 62). Das Geld bekommt ihr zurück — aber nur, wenn es nachgemeldet wird.",
        betrag: r2(betrag),
        faellig,
        schaetzung,
        details: p.notiz ? [p.notiz] : [],
        schritte: [
          "Zollrechnungen (DHL Express ZIT…, Carl Ungewitter) an den Steuerberater schicken.",
          "Steuerberater nimmt die EUSt in die berichtigten Voranmeldungen bzw. die Jahreserklärung auf.",
          "Wenn die Erstattung auf dem Konto ist, bei den Vorauszahlungen als Ist eintragen.",
        ],
        nachricht:
          `Hallo, die Einfuhrumsatzsteuer folgender Zollrechnungen haben wir bezahlt, sie ist aber in keiner Voranmeldung als Vorsteuer (Kz. 62) enthalten:\n\n${p.notiz ?? ""}\n\nInsgesamt rund ${eur(Math.abs(betrag))} EUSt. Bitte nachholen (Berichtigung bzw. Jahreserklärung). Die Rechnungen schicken wir mit. Danke!`,
        abhakbar: false,
      });
    } else {
      offen.push({
        schluessel: `ust:posten:${p.id}`,
        art: "nachmeldung",
        titel: `USt-Nachmeldung ${p.zeitraum}`,
        text: betrag >= 0 ? "Offene Umsatzsteuer-Nachzahlung laut Vorauszahlungen." : "Erwartete Umsatzsteuer-Erstattung laut Vorauszahlungen.",
        betrag: r2(betrag),
        faellig,
        schaetzung,
        details: p.notiz ? [p.notiz] : [],
        schritte: ["Mit dem Steuerberater klären.", "Nach Zahlung/Eingang bei den Vorauszahlungen als Ist eintragen."],
        nachricht: `Hallo, zur USt-Nachmeldung „${p.zeitraum}" (${eur(Math.abs(betrag))}): wie ist der Stand? Danke!`,
        abhakbar: false,
      });
    }
  }

  // 1b) Salon-Lücke ohne Ledger-Posten (Sicherheitsnetz): direkt aus den Monaten
  if (!salonImLedger) {
    const luecke = monate.filter((m) => m.salonFehlt && !m.salonNachgemeldet);
    if (luecke.length) {
      const summe = luecke.reduce((s, m) => s + m.salonUst, 0);
      const von = monatKurz(luecke[0].monat), bis = monatKurz(luecke[luecke.length - 1].monat);
      const details = luecke.map((m) => `${monatLang(m.monat)}: Salon ${eur(m.salon)} brutto → ${eur(m.salonUst)} USt`);
      offen.push({
        schluessel: `ust:salon:${luecke[0].monat}`,
        art: "salon_fehlt",
        titel: `Salon-Umsätze nicht gemeldet (${von}–${bis})`,
        text: "In den Voranmeldungen fehlen die Salon-Dienstleistungen — die USt darauf muss nachgezahlt werden.",
        betrag: r2(summe),
        faellig: null,
        schaetzung: true,
        details,
        schritte: ["Steuerberater bitten, die Voranmeldungen zu berichtigen.", "Nachzahlung bei den Vorauszahlungen als Posten eintragen."],
        nachricht: `Hallo, in den Voranmeldungen ${von}–${bis} fehlen die Salon-Umsätze (rund ${eur(summe)} USt).\n\n${details.join("\n")}\n\nBitte berichtigen. Danke!`,
        abhakbar: false,
      });
    }
  }

  // 2) Nächste Voranmeldung(en): abgeschlossen, noch nicht gemeldet → Salon + EUSt sicherstellen
  const salonWarFalsch = SALON_NICHT_GEMELDET.length > 0;
  for (const m of monate) {
    if (m.stand.status !== "berechnet") continue;
    const schluessel = `ust:va:${m.monat}`;
    if (quittiert.has(schluessel)) continue;
    const faellig = m.stand.faellig ?? ustFaelligkeit(m.monat);
    offen.push({
      schluessel,
      art: "naechste_va",
      titel: `Voranmeldung ${monatLang(m.monat)} — Salon und EUSt mitgeben`,
      text: salonWarFalsch
        ? "Diese Voranmeldung ist noch nicht abgegeben. Damit sich der Fehler nicht wiederholt: Salon-Umsatz und Zollrechnungen ausdrücklich an den Steuerberater geben."
        : "Diese Voranmeldung ist noch nicht abgegeben — Salon-Umsatz und Zollrechnungen an den Steuerberater geben.",
      betrag: 0,
      faellig,
      schaetzung: true,
      details: [
        `Salon-Umsatz: ${eur(m.salon)} brutto → ${eur(m.salonUst)} USt (gehört in Kz. 81)`,
        `EUSt laut Zollrechnungen: ${eur(m.eust)} (gehört in Kz. 62)`,
        `Unsere Rechnung für den Monat: ${m.stand.betrag >= 0 ? `${eur(m.stand.betrag)} Zahllast` : `${eur(-m.stand.betrag)} Erstattung`}`,
      ],
      schritte: [
        "Text unten kopieren und an den Steuerberater schicken (mit den Zollrechnungen des Monats).",
        "Danach hier „Steuerberater informiert“ abhaken.",
        "Sobald der Steuerberater meldet: Betrag bei den Vorauszahlungen eintragen und mit unserer Rechnung vergleichen.",
      ],
      nachricht:
        `Hallo, für die Umsatzsteuer-Voranmeldung ${monatLang(m.monat)} bitte unbedingt mitnehmen:\n\n` +
        `• Salon-Umsätze (Dienstleistungen): ${eur(m.salon)} brutto → ${eur(m.salonUst)} USt (Kz. 81)\n` +
        `• Einfuhrumsatzsteuer laut Zollrechnungen: ${eur(m.eust)} (Kz. 62)\n\n` +
        `Nach unserer Rechnung ergibt sich ${m.stand.betrag >= 0 ? `eine Zahllast von rund ${eur(m.stand.betrag)}` : `eine Erstattung von rund ${eur(-m.stand.betrag)}`}. Danke!`,
      abhakbar: true,
    });
  }

  // Wichtigste zuerst: Geldbeträge (größte zuerst), dann Hinweise
  offen.sort((a, b) => (b.betrag !== 0 ? 1 : 0) - (a.betrag !== 0 ? 1 : 0) || Math.abs(b.betrag) - Math.abs(a.betrag));
  const nachzahlung = r2(offen.filter((w) => w.betrag > 0).reduce((s, w) => s + w.betrag, 0));
  const erstattung = r2(-offen.filter((w) => w.betrag < 0).reduce((s, w) => s + w.betrag, 0));
  return { offen, nachzahlung, erstattung, netto: r2(nachzahlung - erstattung) };
}

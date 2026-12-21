/**
 * DATEV-Lohnabrechnung (PDF) importieren → Tabelle lohnabrechnungen (ein Eintrag je Monat, überschreibt).
 * Run:  node scripts/lohn-import.mjs "/Pfad/Hairvenly Lohn 12 2026 AG.pdf"
 * Braucht pdftotext (poppler) und NEXT_PUBLIC_SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY in .env.local.
 */
import { readFileSync } from "fs";
import { execFileSync } from "child_process";
import ts from "typescript";
import { createClient } from "@supabase/supabase-js";

const pdf = process.argv[2];
if (!pdf) { console.error("PDF-Pfad fehlt"); process.exit(1); }
const text = execFileSync("pdftotext", ["-layout", pdf, "-"], { encoding: "utf8", maxBuffer: 50e6 });
const src = ts.transpileModule(readFileSync(new URL("../src/lib/lohn/datev.ts", import.meta.url), "utf8"), { compilerOptions: { module: "ESNext", target: "ES2022" } }).outputText;
const L = await import("data:text/javascript;base64," + Buffer.from(src).toString("base64"));
const r = L.parseDatevLohn(text);

const env = readFileSync(new URL("../.env.local", import.meta.url), "utf8");
const wert = (k) => new RegExp(`^${k}=(.*)$`, "m").exec(env)?.[1]?.trim().replace(/^"|"$/g, "");
const sb = createClient(wert("NEXT_PUBLIC_SUPABASE_URL"), wert("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
const { error } = await sb.from("lohnabrechnungen").upsert({
  monat: r.monat, personen: r.personen, kassen: r.kassen, lohnsteuer: r.lohnsteuer,
  netto_summe: r.netto_summe, kk_summe: r.kk_summe, quelle: pdf.split("/").pop(), importiert_am: new Date().toISOString(),
});
if (error) { console.error(error.message); process.exit(1); }
// Lohnsteuer-Anmeldung → Soll im Steuer-Ledger (Vorauszahlungen), damit Liquidität, Steuerkasse und
// Einnahmen & Ausgaben denselben Betrag nutzen. Ein schon eingetragenes Ist bleibt unangetastet.
if (r.lohnsteuer) {
  const { data: lst } = await sb.from("steuer_posten").select("id, ist_betrag").eq("art", "lst_anmeldung").eq("zeitraum", r.monat).maybeSingle();
  if (lst) {
    const { error: e2 } = await sb.from("steuer_posten").update({ soll_betrag: r.lohnsteuer, soll_schaetzung: false }).eq("id", lst.id);
    console.log(e2 ? `Lohnsteuer-Soll nicht gesetzt: ${e2.message}` : `Lohnsteuer ${r.monat}: Soll ${r.lohnsteuer} € im Steuer-Ledger`);
  } else console.log(`Kein Lohnsteuer-Posten ${r.monat} im Steuer-Ledger — Soll bitte dort eintragen: ${r.lohnsteuer} €`);
}
console.log(`${r.monat}: ${r.personen.length} Personen, Netto ${r.netto_summe} €, Krankenkassen ${r.kk_summe} €, Lohnsteuer ${r.lohnsteuer} € → importiert`);

"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState, useTransition, type KeyboardEvent } from "react";
import { Search, Package2, ArrowRight, RefreshCw, ArrowDown, ArrowUp, Printer, X } from "lucide-react";
import { t, type Locale } from "@/lib/i18n";
import type { PackOrderWithStatus } from "./page";
import { extractOrderNumberFromScan } from "./scan-order";
import { isAccessoryCode } from "./accessory-code";
import OrderNoteCell, { type OrderNote } from "./order-note-cell";
import { useRouter } from "next/navigation";
import { resetSlipPrint, resetSlipPrintBulk } from "@/lib/actions/pack";

const SHOPIFY_STORE_HANDLE = "339520-3";

const statusBadge: Record<PackOrderWithStatus["packStatus"], string> = {
  open: "bg-neutral-100 text-neutral-700 border-neutral-300",
  in_progress: "bg-amber-50 text-amber-800 border-amber-300",
  verified: "bg-emerald-50 text-emerald-800 border-emerald-300",
  shipped: "bg-blue-50 text-blue-800 border-blue-300",
};

export default function PackList({
  orders,
  partialOrders = [],
  locale,
  notes,
}: {
  orders: PackOrderWithStatus[];
  partialOrders?: PackOrderWithStatus[];
  locale: Locale;
  notes: Record<string, OrderNote>;
}) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  // Standard: neueste oben (descending). Klick auf Datum-Header toggelt.
  const [sortDesc, setSortDesc] = useState(true);
  // Notizen: lokaler Stand (sofort sichtbar nach Speichern), bei Server-Refresh
  // (Aktualisieren / Polling anderer Geräte) wieder mit den Serverdaten abgeglichen.
  const [noteMap, setNoteMap] = useState<Record<string, OrderNote>>(notes);
  useEffect(() => setNoteMap(notes), [notes]);
  // Schnellfilter: "gedruckt" = Lieferschein gedruckt, aber nicht versendet
  const [filter, setFilter] = useState<"all" | "printed" | "noted">("all");
  const [isPending, startTransition] = useTransition();
  const [isRefreshing, startRefresh] = useTransition();

  function handleRefresh() {
    startRefresh(() => {
      router.refresh();
    });
  }

  function handleResetPrint(orderNumberClean: string) {
    startTransition(async () => {
      const res = await resetSlipPrint(orderNumberClean);
      if (res.success) router.refresh();
      else alert(`Fehler: ${res.error ?? "unbekannt"}`);
    });
  }

  // Wie viele der aktuellen Bestellungen haben einen Druck-Status?
  const printedNames = orders.filter((o) => o.slipPrintedAt).map((o) => o.name);

  function handleResetAllPrints() {
    if (printedNames.length === 0) return;
    if (!confirm(`Druck-Status von ${printedNames.length} Bestellung(en) zurücksetzen?`)) return;
    startTransition(async () => {
      const res = await resetSlipPrintBulk(printedNames);
      if (res.success) router.refresh();
      else alert(`Fehler: ${res.error ?? "unbekannt"}`);
    });
  }

  // Freigegebene Problemfälle (Flag "ready") wandern aus der Hauptliste in die
  // Nachsende-Gruppe ganz oben — sonst stünden sie doppelt.
  const readyNames = useMemo(
    () => new Set(orders.filter((o) => noteMap[o.name]?.flag === "ready").map((o) => o.name)),
    [orders, noteMap],
  );

  // Nachsende-Gruppe: teilweise ausgeführte Bestellungen (offene Artikel) +
  // als "erneut drucken" freigegebene Problemfälle. Dedupe nach Bestellnummer;
  // neueste zuerst.
  const nachsende = useMemo(() => {
    const map = new Map<string, { order: PackOrderWithStatus; partial: boolean; ready: boolean }>();
    for (const o of partialOrders) {
      map.set(o.name, { order: o, partial: true, ready: noteMap[o.name]?.flag === "ready" });
    }
    for (const o of orders) {
      if (noteMap[o.name]?.flag !== "ready") continue;
      const ex = map.get(o.name);
      if (ex) ex.ready = true;
      else map.set(o.name, { order: o, partial: false, ready: true });
    }
    return [...map.values()].sort(
      (a, b) => new Date(b.order.createdAt).getTime() - new Date(a.order.createdAt).getTime(),
    );
  }, [partialOrders, orders, noteMap]);

  const filtered = useMemo(() => {
    const base = orders.filter(
      (o) =>
        !readyNames.has(o.name) &&
        (filter === "printed" ? !!o.slipPrintedAt : filter === "noted" ? !!noteMap[o.name] : true),
    );
    const sorted = [...base].sort((a, b) => {
      const diff = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      return sortDesc ? -diff : diff;
    });
    const q = query.trim().toLowerCase();
    if (!q) return sorted;
    return sorted.filter((o) => {
      const haystack = [
        o.name,
        o.numberClean,
        o.customerName ?? "",
        o.customerEmail ?? "",
        o.shippingAddress?.city ?? "",
        noteMap[o.name]?.note ?? "",
      ].join(" ").toLowerCase();
      return haystack.includes(q);
    });
  }, [orders, query, sortDesc, filter, noteMap, readyNames]);

  const localeStr = locale === "de" ? "de-DE" : locale === "tr" ? "tr-TR" : "en-US";

  // Gemeinsamer Notiz-/Flag-Änderungs-Handler (optimistisch im lokalen noteMap)
  const handleNoteChange = (name: string) => (v: OrderNote | null) =>
    setNoteMap((m) => {
      const next = { ...m };
      if (v) next[name] = v;
      else delete next[name];
      return next;
    });

  // Scanner-Einstieg am iMac: Der Handscanner tippt den Lieferschein-QR ins
  // Suchfeld — auf deutscher Tastatur VERWÜRFELT ("httpsÖ--…-pack-27449",
  // siehe scan-order.ts). Erkennung daher layout-unabhängig. Navigiert wird
  // NIE mitten im Tippen (sonst "/pack/274" statt 27449), sondern bei Enter
  // (Scanner sendet das meist) oder nach 400ms Ruhe.
  const SCAN_IDLE_MS = 400;
  const searchIdleRef = useRef<number | null>(null);
  function resolveScan(raw: string): string | null {
    const fromUrl = extractOrderNumberFromScan(raw);
    if (fromUrl) return fromUrl;
    const num = raw.trim().replace(/^#/, "");
    return /^\d{3,}$/.test(num) ? num : null;
  }
  // Sichtbares Feedback unter dem Suchfeld: Was kam an, was wurde daraus?
  // Hilft im Betrieb sofort zu sehen, ob der Scanner verwürfelt tippt.
  const [scanInfo, setScanInfo] = useState<{ ok: boolean; text: string; hint?: boolean } | null>(null);
  function openOrder(num: string) {
    setQuery("");
    setScanInfo({ ok: true, text: `#${num}` });
    router.push(`/pack/${num}`);
  }
  function handleSearchChange(value: string) {
    setQuery(value);
    if (searchIdleRef.current) window.clearTimeout(searchIdleRef.current);
    // Nur URL-artige Scans per Idle öffnen — eine nackte Nummer könnte auch
    // eine Suche nach Bestellnummer sein; die öffnet erst bei Enter.
    if (extractOrderNumberFromScan(value)) {
      searchIdleRef.current = window.setTimeout(() => {
        const n = extractOrderNumberFromScan(value);
        if (n) openOrder(n);
      }, SCAN_IDLE_MS);
    }
  }
  function handleSearchKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key !== "Enter") return;
    if (searchIdleRef.current) window.clearTimeout(searchIdleRef.current);
    // DOM-Wert, NICHT `query` aus dem Closure: Ein Handscanner tippt die URL in
    // Millisekunden und schickt sofort Enter — der React-State hinkt dann noch
    // hinterher und enthielte z.B. "…pack-2744" → falsche/404-Bestellung.
    const raw = e.currentTarget.value;
    // Zubehör-Code gehört IN eine Bestellung — hier würde er sonst als
    // Bestellnummer 9900000000 geöffnet (404).
    if (isAccessoryCode(raw)) {
      e.preventDefault();
      setQuery("");
      setScanInfo({ ok: false, hint: true, text: "Zubehör-Code erkannt — bitte zuerst den Lieferschein scannen, dann in der Bestellung den Zubehör-Code." });
      return;
    }
    const n = resolveScan(raw);
    if (n) {
      e.preventDefault();
      openOrder(n);
    } else if (raw.trim()) {
      setScanInfo({ ok: false, text: raw.trim() });
    }
  }

  // "Einfach scannen" ohne vorher irgendwo reinzuklicken: Tastatur-Scanner
  // tippen nur in ein fokussiertes Feld. Liegt der Fokus auf keinem Eingabe-
  // element (z.B. nach Klick ins Leere), fängt dieser globale Listener die
  // Zeichen ab, puffert sie und öffnet bei Enter oder nach 400ms Ruhe.
  // Scanner tippen schnell; menschliches Tippen leert den Puffer ebenfalls
  // nach 400ms (und matcht ohnehin kein URL-Muster).
  const scanBufRef = useRef("");
  const scanTimerRef = useRef<number | null>(null);
  // Suchfeld nur am Desktop (md+) automatisch fokussieren — am iPhone würde
  // das beim Öffnen die Tastatur hochklappen und die Liste verdecken.
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (window.matchMedia("(min-width: 768px)").matches) searchRef.current?.focus();
  }, []);
  useEffect(() => {
    function isEditable(el: Element | null): boolean {
      if (!el) return false;
      return !!el.closest("input, textarea, select, [contenteditable]");
    }
    function finish(raw: string) {
      scanBufRef.current = "";
      if (isAccessoryCode(raw)) {
        setScanInfo({ ok: false, hint: true, text: "Zubehör-Code erkannt — bitte zuerst den Lieferschein scannen, dann in der Bestellung den Zubehör-Code." });
        return;
      }
      const n = extractOrderNumberFromScan(raw);
      if (n) {
        router.push(`/pack/${n}`);
        return;
      }
      const num = raw.trim().replace(/^#/, "");
      if (/^\d{3,}$/.test(num)) {
        router.push(`/pack/${num}`);
        return;
      }
      if (raw.trim().length >= 6) setScanInfo({ ok: false, text: raw.trim() });
    }
    function onKey(e: globalThis.KeyboardEvent) {
      if (isEditable(document.activeElement)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (scanTimerRef.current) window.clearTimeout(scanTimerRef.current);
      if (e.key === "Enter") {
        finish(scanBufRef.current);
        return;
      }
      if (e.key.length !== 1) return;
      scanBufRef.current += e.key;
      scanTimerRef.current = window.setTimeout(() => {
        // Idle: nur URL-artige Scans öffnen (nackte Nummern brauchen Enter,
        // sonst würde zufälliges Tippen von Ziffern navigieren)
        const raw = scanBufRef.current;
        scanBufRef.current = "";
        const n = extractOrderNumberFromScan(raw);
        if (n) router.push(`/pack/${n}`);
      }, SCAN_IDLE_MS);
    }
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      if (scanTimerRef.current) window.clearTimeout(scanTimerRef.current);
    };
  }, [router]);

  return (
    <div className="space-y-4">
      <div className="flex flex-col md:flex-row md:items-center gap-3">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400" size={16} />
          <input
            type="text"
            value={query}
            onChange={(e) => handleSearchChange(e.target.value)}
            onKeyDown={handleSearchKeyDown}
            autoComplete="off"
            ref={searchRef}
            placeholder={`${t(locale, "shipping.col_order")}, ${t(locale, "shipping.col_customer")} — oder Lieferschein-QR scannen`}
            className="w-full pl-9 pr-3 py-2 rounded-lg border border-neutral-300 text-sm focus:outline-none focus:ring-2 focus:ring-neutral-900"
          />
          {scanInfo && (
            <div className={`mt-1 text-xs ${scanInfo.ok ? "text-emerald-700" : "text-red-700"}`}>
              {scanInfo.ok
                ? `Lieferschein erkannt → öffne ${scanInfo.text} …`
                : scanInfo.hint
                ? scanInfo.text
                : `Scan nicht erkannt: „${scanInfo.text}" — bitte so an den Admin melden.`}
            </div>
          )}
        </div>
        <button
          onClick={handleRefresh}
          disabled={isRefreshing}
          className="flex items-center gap-2 px-4 py-2 rounded-lg border border-neutral-300 text-sm hover:bg-neutral-50 disabled:opacity-60"
        >
          <RefreshCw size={14} className={isRefreshing ? "animate-spin" : ""} />
          {isRefreshing ? "Lädt…" : t(locale, "shipping.refresh")}
        </button>
        <div className="text-sm text-neutral-500 whitespace-nowrap">
          {filtered.length} {t(locale, "shipping.col_order").toLowerCase()}
        </div>
      </div>

      {/* Schnellfilter — v.a. "Gedruckt": Lieferschein liegt vor, Bestellung ist
          aber nicht raus → genau die, bei denen eine Notiz fehlt/wichtig ist */}
      <div className="flex flex-wrap items-center gap-2 -mt-1">
        {([
          ["all", "Alle", orders.filter((o) => !readyNames.has(o.name)).length],
          ["printed", "Gedruckt, nicht versendet", orders.filter((o) => !readyNames.has(o.name) && o.slipPrintedAt).length],
          ["noted", "Mit Notiz", orders.filter((o) => !readyNames.has(o.name) && noteMap[o.name]).length],
        ] as const).map(([key, label, count]) => (
          <button
            key={key}
            type="button"
            onClick={() => setFilter(key)}
            className={`px-3 py-1 rounded-full border text-xs font-medium transition ${
              filter === key
                ? "bg-neutral-900 text-white border-neutral-900"
                : "bg-white text-neutral-700 border-neutral-300 hover:bg-neutral-50"
            }`}
          >
            {label} <span className={filter === key ? "text-neutral-300" : "text-neutral-400"}>{count}</span>
          </button>
        ))}
      </div>

      {/* NACHSENDEN / ERNEUT DRUCKEN — Gruppe ganz oben:
          teilweise ausgeführte Bestellungen (nur offene Artikel) + als "erneut
          drucken" freigegebene Problemfälle. */}
      {nachsende.length > 0 && (
        <section className="space-y-2 rounded-2xl border-2 border-purple-200 bg-purple-50/40 p-3 md:p-4">
          <div className="flex items-center gap-2">
            <Printer size={16} className="text-purple-700" />
            <h3 className="text-sm font-bold text-neutral-900 uppercase tracking-wide">
              Nachsenden / Erneut drucken
            </h3>
            <span className="text-xs font-semibold text-white bg-purple-600 rounded-full px-2 py-0.5">
              {nachsende.length}
            </span>
          </div>
          <p className="text-xs text-neutral-500">
            Teilweise ausgeführte Bestellungen (nur noch <strong>offene</strong> Artikel) und als
            „erneut drucken" freigegebene Problemfälle. Der Lieferschein enthält nur die noch zu
            versendenden Artikel.
          </p>
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {nachsende.map(({ order: o, partial, ready }) => (
              <div
                key={`ns-${o.id}`}
                className="flex flex-col gap-2 rounded-xl border border-purple-200 bg-white p-3 shadow-sm"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <a
                      href={`https://admin.shopify.com/store/${SHOPIFY_STORE_HANDLE}/orders/${o.numericId}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-base font-bold text-neutral-900 hover:text-blue-700 hover:underline"
                      title="In Shopify öffnen"
                    >
                      {o.name}
                    </a>
                    <div className="text-xs text-neutral-700 truncate">
                      {o.customerName ?? "—"}
                      {o.shippingAddress?.city ? ` · ${o.shippingAddress.city}` : ""}
                    </div>
                    <div className="text-[11px] text-neutral-400">
                      {new Date(o.createdAt).toLocaleDateString(localeStr, { day: "2-digit", month: "2-digit" })}{" "}
                      {new Date(o.createdAt).toLocaleTimeString(localeStr, { hour: "2-digit", minute: "2-digit" })}
                    </div>
                  </div>
                  <div className="flex flex-col items-end gap-1 shrink-0">
                    {partial && (
                      <span className="inline-block px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wide bg-blue-600 text-white">
                        Teilweise ausgeführt
                      </span>
                    )}
                    {ready && (
                      <span className="inline-block px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wide bg-emerald-600 text-white">
                        Freigegeben
                      </span>
                    )}
                  </div>
                </div>

                <div className="text-xs text-neutral-800">
                  <span className="font-semibold">{o.totalQuantity} ×</span>{" "}
                  <span className="text-neutral-600">
                    {o.lineItems.slice(0, 3).map((li) => li.title).join(", ")}
                    {o.lineItems.length > 3 ? "…" : ""}
                  </span>
                </div>
                {partial && (
                  <div className="text-[11px] text-blue-700">
                    Nur diese {o.totalQuantity} Artikel sind noch offen — der Rest ist bereits versandt.
                  </div>
                )}

                <OrderNoteCell orderName={o.name} value={noteMap[o.name] ?? null} onChange={handleNoteChange(o.name)} />

                {o.slipPrintedAt && (
                  <div className="inline-flex items-center gap-1 text-[11px] text-emerald-700">
                    <Printer size={11} /> zuletzt gedruckt{" "}
                    {new Date(o.slipPrintedAt).toLocaleString(localeStr, {
                      day: "2-digit",
                      month: "2-digit",
                      hour: "2-digit",
                      minute: "2-digit",
                      timeZone: "Europe/Berlin",
                    })}{" "}
                    Uhr
                    <button
                      type="button"
                      onClick={() => handleResetPrint(o.numberClean)}
                      disabled={isPending}
                      title="Druck-Status zurücksetzen"
                      className="ml-0.5 text-neutral-400 hover:text-red-600 disabled:opacity-40"
                    >
                      <X size={12} />
                    </button>
                  </div>
                )}

                <div className="mt-auto flex items-center gap-2 pt-1">
                  <a
                    href={`/pack/print-all?order=${o.numberClean}`}
                    target="_blank"
                    rel="noopener"
                    className="flex-1 inline-flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-purple-600 text-white text-sm font-semibold hover:bg-purple-700 transition"
                  >
                    <Printer size={15} /> Lieferschein drucken
                  </a>
                  <Link
                    href={`/pack/${o.numberClean}`}
                    className="inline-flex items-center justify-center gap-1 px-3 py-2 rounded-lg border border-neutral-300 text-sm text-neutral-700 hover:bg-neutral-50 transition"
                    title="Bestellung packen"
                  >
                    Packen <ArrowRight size={14} />
                  </Link>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {filtered.length === 0 ? (
        nachsende.length === 0 ? (
          <div className="bg-white rounded-2xl border border-neutral-200 p-10 text-center text-neutral-500 shadow-sm">
            <Package2 className="mx-auto mb-3 text-neutral-300" size={40} />
            <div>{t(locale, "shipping.empty")}</div>
          </div>
        ) : null
      ) : (
        <>
        {/* MOBIL (iPhone/iPad hochkant): Karten statt Tabelle. Die Tabelle war
            breiter als der Bildschirm — "Pack starten" lag rechts außerhalb
            und niemand sah, dass man scrollen kann. Jetzt: Button in voller
            Breite, alles Wichtige auf einen Blick. */}
        <div className="md:hidden space-y-3">
          {filtered.map((o) => {
            const stockMissing = o.tags?.includes("Ware nicht vorhanden");
            return (
              <div
                key={o.id}
                className={`rounded-2xl border-2 p-4 shadow-sm ${
                  stockMissing ? "bg-red-50 border-red-300" : "bg-white border-neutral-200"
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-lg font-bold text-neutral-900 leading-tight">{o.name}</div>
                    <div className="text-sm text-neutral-700 truncate">
                      {o.customerName ?? "—"}
                      {o.shippingAddress?.city ? ` · ${o.shippingAddress.city}` : ""}
                    </div>
                    <div className="text-xs text-neutral-500 mt-0.5">
                      {new Date(o.createdAt).toLocaleDateString(localeStr, { day: "2-digit", month: "2-digit" })}
                      {" "}
                      {new Date(o.createdAt).toLocaleTimeString(localeStr, { hour: "2-digit", minute: "2-digit" })}
                    </div>
                  </div>
                  <span
                    className={`shrink-0 inline-block px-2 py-1 text-xs font-medium rounded border ${statusBadge[o.packStatus]}`}
                  >
                    {t(locale, `shipping.status_${o.packStatus}`)}
                  </span>
                </div>
                {stockMissing && (
                  <div className="mt-2 inline-block px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wide bg-red-600 text-white">
                    ⚠ Ware fehlt
                  </div>
                )}
                <div className="mt-2 text-sm text-neutral-800">
                  <span className="font-semibold">{o.totalQuantity} ×</span>{" "}
                  <span className="text-neutral-600">
                    {o.lineItems.slice(0, 2).map((li) => li.title).join(", ")}
                    {o.lineItems.length > 2 ? "…" : ""}
                  </span>
                </div>
                {(o.packedBy || o.slipPrintedAt) && (
                  <div className="mt-1 text-xs text-neutral-500 flex flex-wrap gap-x-3">
                    {o.packedBy && <span>{o.packedBy}</span>}
                    {o.slipPrintedAt && (
                      <span className="inline-flex items-center gap-1 text-emerald-700">
                        <Printer size={11} /> gedruckt{" "}
                        {new Date(o.slipPrintedAt).toLocaleString(localeStr, {
                          day: "2-digit",
                          month: "2-digit",
                          hour: "2-digit",
                          minute: "2-digit",
                          timeZone: "Europe/Berlin",
                        })}{" "}
                        Uhr
                        {o.slipPrintedBy ? ` · ${o.slipPrintedBy}` : ""}
                      </span>
                    )}
                  </div>
                )}
                <div className="mt-2">
                  <OrderNoteCell
                    orderName={o.name}
                    value={noteMap[o.name] ?? null}
                    onChange={(v) =>
                      setNoteMap((m) => {
                        const next = { ...m };
                        if (v) next[o.name] = v;
                        else delete next[o.name];
                        return next;
                      })
                    }
                  />
                </div>
                <div className="mt-3 flex items-center gap-2">
                  <Link
                    href={`/pack/${o.numberClean}`}
                    className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-neutral-900 text-white text-base font-semibold active:scale-[0.98] transition"
                  >
                    {o.packStatus === "in_progress"
                      ? t(locale, "shipping.continue_pack")
                      : t(locale, "shipping.start_pack")}
                    <ArrowRight size={18} />
                  </Link>
                  <a
                    href={`/pack/print-all?order=${o.numberClean}`}
                    target="_blank"
                    rel="noopener"
                    className="inline-flex items-center justify-center w-12 h-12 rounded-xl border border-neutral-300 text-neutral-700"
                    title="Lieferschein einzeln drucken"
                    aria-label="Lieferschein drucken"
                  >
                    <Printer size={18} />
                  </a>
                </div>
              </div>
            );
          })}
        </div>

        {/* DESKTOP: Tabelle */}
        <div className="hidden md:block bg-white rounded-2xl border border-neutral-200 shadow-sm overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-neutral-50 text-neutral-600 text-xs uppercase tracking-wide">
                  <th className="text-left px-4 py-3 font-medium">{t(locale, "shipping.col_order")}</th>
                  <th className="text-left px-4 py-3 font-medium">
                    <button
                      onClick={() => setSortDesc((d) => !d)}
                      className="flex items-center gap-1 hover:text-neutral-900 transition uppercase tracking-wide"
                    >
                      {t(locale, "shipping.col_date")}
                      {sortDesc ? <ArrowDown size={12} /> : <ArrowUp size={12} />}
                    </button>
                  </th>
                  <th className="text-left px-4 py-3 font-medium">{t(locale, "shipping.col_customer")}</th>
                  <th className="text-left px-4 py-3 font-medium">{t(locale, "shipping.col_items")}</th>
                  <th className="text-left px-4 py-3 font-medium">
                    <div className="flex items-center gap-2">
                      <span>{t(locale, "shipping.col_status")}</span>
                      {printedNames.length > 0 && (
                        <button
                          type="button"
                          onClick={handleResetAllPrints}
                          disabled={isPending}
                          title="Druck-Status aller Bestellungen zurücksetzen"
                          className="normal-case tracking-normal font-normal text-[11px] text-neutral-400 hover:text-red-600 disabled:opacity-40"
                        >
                          Druck reset
                        </button>
                      )}
                    </div>
                  </th>
                  <th className="text-left px-4 py-3 font-medium">Notiz</th>
                  <th className="text-right px-4 py-3 font-medium">{t(locale, "shipping.col_action")}</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((o, idx) => {
                  const stockMissing = o.tags?.includes("Ware nicht vorhanden");
                  return (
                  <tr
                    key={o.id}
                    className={`border-t border-neutral-100 transition hover:bg-amber-50 ${
                      stockMissing
                        ? "bg-red-50 hover:bg-red-100"
                        : idx % 2 === 1
                        ? "bg-neutral-50/60"
                        : "bg-white"
                    }`}
                  >
                    <td className="px-4 py-3 font-medium">
                      <div className="flex items-center gap-2 flex-wrap">
                        <a
                          href={`https://admin.shopify.com/store/${SHOPIFY_STORE_HANDLE}/orders/${o.numericId}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-neutral-900 hover:text-blue-700 hover:underline transition"
                          title="In Shopify öffnen"
                        >
                          {o.name}
                        </a>
                        {stockMissing && (
                          <span
                            className="inline-block px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wide bg-red-600 text-white"
                            title="Ware ist im Lager nicht vorhanden — sobald da, neu packen"
                          >
                            ⚠ Ware fehlt
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-neutral-700">
                      <div>
                        {new Date(o.createdAt).toLocaleDateString(localeStr, {
                          day: "2-digit",
                          month: "2-digit",
                          year: "numeric",
                        })}
                      </div>
                      <div className="text-xs text-neutral-500">
                        {new Date(o.createdAt).toLocaleTimeString(localeStr, {
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-neutral-700">
                      <div>{o.customerName ?? "—"}</div>
                      {o.shippingAddress?.city && (
                        <div className="text-xs text-neutral-500">{o.shippingAddress.city}</div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-neutral-700">
                      <div>{o.totalQuantity} ×</div>
                      <div className="text-xs text-neutral-500 truncate max-w-xs">
                        {o.lineItems.slice(0, 2).map((li) => li.title).join(", ")}
                        {o.lineItems.length > 2 ? "…" : ""}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-block px-2 py-1 text-xs font-medium rounded border ${statusBadge[o.packStatus]}`}
                      >
                        {t(locale, `shipping.status_${o.packStatus}`)}
                      </span>
                      {o.packedBy && (
                        <div className="text-xs text-neutral-500 mt-1">{o.packedBy}</div>
                      )}
                      {o.slipPrintedAt && (
                        <div className="mt-1.5 inline-flex items-center gap-1 text-[11px] text-emerald-700">
                          <Printer size={11} />
                          <span>
                            {new Date(o.slipPrintedAt).toLocaleString(localeStr, {
                              day: "2-digit",
                              month: "2-digit",
                              hour: "2-digit",
                              minute: "2-digit",
                              timeZone: "Europe/Berlin",
                            })}{" "}
                            Uhr
                            {o.slipPrintedBy ? ` · ${o.slipPrintedBy}` : ""}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleResetPrint(o.numberClean)}
                            disabled={isPending}
                            title="Druck-Status zurücksetzen"
                            className="ml-0.5 text-neutral-400 hover:text-red-600 disabled:opacity-40"
                          >
                            <X size={12} />
                          </button>
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 align-top min-w-[220px] max-w-[320px]">
                      <OrderNoteCell
                        orderName={o.name}
                        value={noteMap[o.name] ?? null}
                        onChange={(v) =>
                          setNoteMap((m) => {
                            const next = { ...m };
                            if (v) next[o.name] = v;
                            else delete next[o.name];
                            return next;
                          })
                        }
                      />
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-2">
                        <a
                          href={`/pack/print-all?order=${o.numberClean}`}
                          target="_blank"
                          rel="noopener"
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-neutral-300 text-neutral-700 text-xs font-medium hover:bg-neutral-50 transition"
                          title="Lieferschein einzeln drucken"
                        >
                          <Printer size={14} />
                        </a>
                        <Link
                          href={`/pack/${o.numberClean}`}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-neutral-900 text-white text-xs font-medium hover:bg-neutral-700 transition"
                        >
                          {o.packStatus === "in_progress"
                            ? t(locale, "shipping.continue_pack")
                            : t(locale, "shipping.start_pack")}
                          <ArrowRight size={14} />
                        </Link>
                      </div>
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
        </>
      )}
    </div>
  );
}

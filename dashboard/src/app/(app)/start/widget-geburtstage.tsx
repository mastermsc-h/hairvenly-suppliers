"use client";

// Geburtstage als Mini-Widget: nur ein Symbol, ohne Box. Heute Geburtstag → Torte mit Kerzen-
// Flackern + Konfetti und der Name darunter. Sonst ein Geschenk mit „in N T.“. Beim Darüberfahren
// (oder Antippen) klappt eine kleine Liste der nächsten Geburtstage auf.
import { useState } from "react";
import { Cake, Gift } from "lucide-react";
import type { GeburtstageDaten } from "@/lib/cockpit/typen";

const wann = (t: number) => (t === 0 ? "heute" : t === 1 ? "morgen" : `in ${t} Tagen`);
const tagMonat = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.`;

export default function GeburtstageWidget({ d }: { d: GeburtstageDaten }) {
  const [offen, setOffen] = useState(false);
  // Liste zur Seite mit Platz aufklappen (Widget steht oft am Rand)
  const [seite, setSeite] = useState<"mitte" | "links" | "rechts">("mitte");
  const oeffne = (el: HTMLElement, umschalten: boolean) => {
    const r = el.getBoundingClientRect();
    const mitte = r.left + r.width / 2;
    setSeite(mitte < 130 ? "links" : window.innerWidth - mitte < 130 ? "rechts" : "mitte");
    setOffen((o) => (umschalten ? !o : true));
  };
  const heute = d.filter((g) => g.inTagen === 0);
  const naechster = d[0];
  const feier = heute.length > 0;

  return (
    <div className="gb" data-feier={feier} data-offen={offen} onMouseLeave={() => setOffen(false)}>
      <button type="button" className="gb-knopf" onClick={(e) => oeffne(e.currentTarget, true)} onMouseEnter={(e) => oeffne(e.currentTarget, false)}
        aria-label={feier ? `Heute Geburtstag: ${heute.map((g) => g.name).join(", ")}` : "Nächste Geburtstage"}>
        {feier && <span className="gb-konfetti" aria-hidden>{Array.from({ length: 8 }, (_, i) => <i key={i} />)}</span>}
        {feier ? <Cake className="gb-icon" strokeWidth={1.6} /> : <Gift className="gb-icon" strokeWidth={1.6} />}
        {naechster && !feier && <span className="gb-marke">{naechster.inTagen === 1 ? "1" : naechster.inTagen}</span>}
      </button>
      <div className="gb-unter">
        {feier ? heute.map((g) => g.name).join(" & ") : naechster ? `${naechster.name} · ${naechster.inTagen === 1 ? "morgen" : `${naechster.inTagen} T.`}` : "keine bald"}
      </div>

      {offen && (
        <div className="gb-liste" data-seite={seite} role="dialog" aria-label="Nächste Geburtstage">
          <div className="gb-titel">Geburtstage</div>
          {d.length === 0 ? (
            <div className="gb-leer">In den nächsten 6 Wochen keiner.</div>
          ) : (
            <ul>
              {d.slice(0, 6).map((g) => (
                <li key={`${g.name}-${g.datum}`} data-heute={g.inTagen === 0}>
                  <span className="gb-n">{g.inTagen === 0 ? "🎉 " : ""}{g.name}{g.alter ? <em> wird {g.alter}</em> : null}</span>
                  <span className="gb-w">{wann(g.inTagen)} · {tagMonat(g.datum)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

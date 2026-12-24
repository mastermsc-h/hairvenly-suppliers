"use client";

// Geburtstage als große, bunte Karte. Heute Geburtstag → Party-Modus: Torte mit flackernden Kerzen,
// Konfetti-Regen, Name riesig. Sonst Countdown zum nächsten Geburtstag (große Zahl) mit hüpfendem
// Geschenk. Darunter die nächsten Geburtstage. Die Karte passt sich der Fenstergröße an
// (Container-Queries in cockpit.css): klein → nur Countdown, groß → mit Liste.
import { Cake, Gift, PartyPopper } from "lucide-react";
import type { GeburtstageDaten } from "@/lib/cockpit/typen";

const tagMonat = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.`;
const WOCHENTAG = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];
const wochentag = (iso: string) => WOCHENTAG[new Date(`${iso}T12:00:00Z`).getUTCDay()];
const wann = (t: number) => (t === 0 ? "heute" : t === 1 ? "morgen" : `in ${t} Tagen`);

export default function GeburtstageWidget({ d }: { d: GeburtstageDaten }) {
  const heute = d.filter((g) => g.inTagen === 0);
  const feier = heute.length > 0;
  const naechster = feier ? null : d[0] ?? null;
  const rest = d.filter((g) => g.inTagen > 0 && g !== naechster).slice(0, 4);

  return (
    <div className="gb" data-feier={feier} data-bald={!!naechster && naechster.inTagen <= 3}>
      <span className="gb-glanz" aria-hidden />
      {feier && <span className="gb-regen" aria-hidden>{Array.from({ length: 18 }, (_, i) => <i key={i} />)}</span>}
      <span className="gb-ballons" aria-hidden><i /><i /><i /></span>

      <div className="gb-haupt">
        <div className="gb-symbol" aria-hidden>
          {feier ? (
            <>
              <span className="gb-flammen"><i /><i /><i /></span>
              <Cake strokeWidth={1.5} />
            </>
          ) : (
            <Gift strokeWidth={1.5} />
          )}
        </div>

        <div className="gb-text">
          {feier ? (
            <>
              <div className="gb-label"><PartyPopper className="gb-label-i" strokeWidth={2} /> Heute Geburtstag</div>
              <div className="gb-name">{heute.map((g) => g.name).join(" & ")}</div>
              <div className="gb-info">
                {heute.length === 1 && heute[0].alter ? `wird heute ${heute[0].alter} 🎉` : "Alles Gute! 🎉"}
              </div>
            </>
          ) : naechster ? (
            <>
              <div className="gb-label">Nächster Geburtstag</div>
              <div className="gb-name">{naechster.name}</div>
              <div className="gb-info">
                {wochentag(naechster.datum)}, {tagMonat(naechster.datum)}
                {naechster.alter ? ` · wird ${naechster.alter}` : ""}
              </div>
            </>
          ) : (
            <>
              <div className="gb-label">Geburtstage</div>
              <div className="gb-name gb-name-leer">Keiner in Sicht</div>
              <div className="gb-info">in den nächsten 6 Wochen</div>
            </>
          )}
        </div>

        {naechster && (
          <div className="gb-countdown" aria-label={wann(naechster.inTagen)}>
            <span className="gb-zahl">{naechster.inTagen}</span>
            <span className="gb-einheit">{naechster.inTagen === 1 ? "Tag" : "Tage"}</span>
          </div>
        )}
      </div>

      {rest.length > 0 && (
        <ul className="gb-liste" aria-label="Weitere Geburtstage">
          {rest.map((g) => (
            <li key={`${g.name}-${g.datum}`}>
              <span className="gb-l-name">{g.name}{g.alter ? <em> · {g.alter}</em> : null}</span>
              <span className="gb-l-wann">{g.inTagen === 1 ? "morgen" : `${tagMonat(g.datum)} · ${g.inTagen} T.`}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

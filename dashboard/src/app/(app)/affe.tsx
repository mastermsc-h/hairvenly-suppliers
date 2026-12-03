// Kleiner animierter Affe für die Zahlungs-Warnungen:
// „schreck“ = schlägt die Hände vors Gesicht, spreizt dann die Finger und linst mit einem Auge
// hindurch (Endlosschleife, ~7 s). „froh“ = Hände unten, lächelt (alles in Ordnung).
// „schock“ = Hände an die Wangen, Augen weit auf, Mund aufgerissen, Schweißtropfen, Euro-Münzen
// fliegen davon (USt-Wächter, ~4 s Schleife).
// Reines SVG + CSS (affe.css), keine Abhängigkeiten.
import "./affe.css";

const FELL = "#8b5a2b";
const FELL_DUNKEL = "#6e4420";
const HAUT = "#f1c9a0";
const HAND = "#e2ad78";
const HAND_RAND = "#9a6232";

function Hand({ seite }: { seite: "links" | "rechts" }) {
  const x = seite === "links" ? 38 : 62;
  // Finger zeigen nach oben und liegen über dem Auge, die Handfläche über der Wange.
  const finger = (dx: number) => (
    <rect key={dx} x={x + dx - 2.7} y={33} width={5.4} height={18} rx={2.7} fill={HAND} stroke={HAND_RAND} strokeWidth={1.1} />
  );
  const daumenX = seite === "links" ? x + 11 : x - 11;
  return (
    <g className={`zw-affe-hand zw-affe-hand-${seite}`}>
      <ellipse cx={x} cy={57} rx={12.5} ry={8.5} fill={HAND} stroke={HAND_RAND} strokeWidth={1.1} />
      {seite === "rechts" ? (
        <>
          {/* rechte Hand: Finger gehen auseinander → Spalt, durch den das Auge linst */}
          <g className="zw-affe-spalt-l">{[-9, -3].map(finger)}</g>
          <g className="zw-affe-spalt-r">{[3, 9].map(finger)}</g>
        </>
      ) : (
        [-9, -3, 3, 9].map(finger)
      )}
      <ellipse cx={daumenX} cy={58} rx={4.2} ry={2.6} fill={HAND} stroke={HAND_RAND} strokeWidth={1.1} transform={`rotate(${seite === "links" ? -35 : 35} ${daumenX} 58)`} />
    </g>
  );
}

/** Hand an der Wange (Schock): Handfläche seitlich am Gesicht, Finger nach oben. */
function WangenHand({ seite }: { seite: "links" | "rechts" }) {
  const x = seite === "links" ? 22 : 78;
  const kipp = seite === "links" ? -14 : 14;
  return (
    <g className={`zw-schock-hand zw-schock-hand-${seite}`}>
      <g transform={`rotate(${kipp} ${x} 62)`}>
        {[-6, -2, 2, 6].map((dx) => (
          <rect key={dx} x={x + dx - 2.2} y={44} width={4.4} height={15} rx={2.2} fill={HAND} stroke={HAND_RAND} strokeWidth={1} />
        ))}
        <ellipse cx={x} cy={63} rx={9.5} ry={9} fill={HAND} stroke={HAND_RAND} strokeWidth={1.1} />
      </g>
    </g>
  );
}

export default function Affe({ groesse = 56, stimmung = "schreck", className = "" }: { groesse?: number; stimmung?: "schreck" | "froh" | "schock"; className?: string }) {
  const froh = stimmung === "froh";
  if (stimmung === "schock") return <SchockAffe groesse={groesse} className={className} />;
  return (
    <svg
      className={`zw-affe ${froh ? "zw-affe-froh" : "zw-affe-schreck"} ${className}`}
      viewBox="0 0 100 100"
      width={groesse}
      height={groesse}
      role="img"
      aria-label={froh ? "Zufriedener Affe" : "Affe hält sich die Augen zu"}
    >
      {/* Ohren */}
      <circle cx="16" cy="48" r="12" fill={FELL} />
      <circle cx="16" cy="48" r="7" fill={HAUT} />
      <circle cx="84" cy="48" r="12" fill={FELL} />
      <circle cx="84" cy="48" r="7" fill={HAUT} />
      {/* Kopf */}
      <circle cx="50" cy="50" r="33" fill={FELL} />
      <path d="M38 20 q6 -8 12 -2 q6 -7 12 1" fill="none" stroke={FELL_DUNKEL} strokeWidth="2.2" strokeLinecap="round" />
      {/* Gesicht */}
      <ellipse cx="40" cy="46" rx="11" ry="12" fill={HAUT} />
      <ellipse cx="60" cy="46" rx="11" ry="12" fill={HAUT} />
      <ellipse cx="50" cy="63" rx="20" ry="14" fill={HAUT} />
      {/* Augen (rechtes linst durch den Spalt) */}
      <g className="zw-affe-augen">
        <ellipse className="zw-affe-auge" cx="40" cy="46" rx="3.6" ry="4.2" fill="#2b1a0e" />
        <ellipse className="zw-affe-auge zw-affe-auge-r" cx="60" cy="46" rx="3.6" ry="4.2" fill="#2b1a0e" />
        <circle cx="41.2" cy="44.6" r="1.1" fill="#fff" />
        <circle className="zw-affe-glanz-r" cx="61.2" cy="44.6" r="1.1" fill="#fff" />
      </g>
      {/* Nase + Mund */}
      <ellipse cx="46.5" cy="58" rx="1.6" ry="1.2" fill={FELL_DUNKEL} />
      <ellipse cx="53.5" cy="58" rx="1.6" ry="1.2" fill={FELL_DUNKEL} />
      {froh ? (
        <path d="M41 66 q9 8 18 0" fill="none" stroke={FELL_DUNKEL} strokeWidth="2.4" strokeLinecap="round" />
      ) : (
        <ellipse className="zw-affe-mund" cx="50" cy="68" rx="4" ry="5" fill="#6b2f1a" />
      )}
      {/* Wangenröte */}
      <circle cx="31" cy="60" r="3.5" fill="#f19a8b" opacity="0.5" />
      <circle cx="69" cy="60" r="3.5" fill="#f19a8b" opacity="0.5" />
      {/* Hände */}
      {!froh && (
        <>
          <Hand seite="links" />
          <Hand seite="rechts" />
        </>
      )}
    </svg>
  );
}

/** Schockierter Affe (USt-Wächter): Hände an den Wangen, Augen weit, Mund auf, Schweiß + fliegende Euros. */
function SchockAffe({ groesse, className }: { groesse: number; className: string }) {
  return (
    <svg className={`zw-affe zw-schock ${className}`} viewBox="0 0 100 100" width={groesse} height={groesse} role="img" aria-label="Schockierter Affe">
      {/* Euro-Münzen fliegen nach oben weg */}
      {[{ x: 14, d: "0s" }, { x: 84, d: "1.3s" }, { x: 50, d: "2.6s" }].map((m) => (
        <g key={m.x} className="zw-schock-muenze" style={{ animationDelay: m.d }}>
          <circle cx={m.x} cy="16" r="6.5" fill="#fbbf24" stroke="#b45309" strokeWidth="1.2" />
          <text x={m.x} y="19.2" textAnchor="middle" fontSize="9" fontWeight="700" fill="#92400e">€</text>
        </g>
      ))}
      <g className="zw-schock-kopf">
        {/* Ohren */}
        <circle cx="16" cy="50" r="12" fill={FELL} />
        <circle cx="16" cy="50" r="7" fill={HAUT} />
        <circle cx="84" cy="50" r="12" fill={FELL} />
        <circle cx="84" cy="50" r="7" fill={HAUT} />
        {/* Kopf + Haarbüschel steht ab */}
        <circle cx="50" cy="52" r="33" fill={FELL} />
        <path className="zw-schock-haar" d="M40 22 l-3 -9 M50 19 l0 -10 M60 22 l3 -9" stroke={FELL_DUNKEL} strokeWidth="2.6" strokeLinecap="round" />
        {/* Gesicht */}
        <ellipse cx="40" cy="47" rx="11.5" ry="12.5" fill={HAUT} />
        <ellipse cx="60" cy="47" rx="11.5" ry="12.5" fill={HAUT} />
        <ellipse cx="50" cy="66" rx="20" ry="15" fill={HAUT} />
        {/* Augen weit aufgerissen, Pupillen klein + zuckend */}
        <circle cx="40" cy="46" r="7" fill="#fff" stroke={FELL_DUNKEL} strokeWidth="1" />
        <circle cx="60" cy="46" r="7" fill="#fff" stroke={FELL_DUNKEL} strokeWidth="1" />
        <g className="zw-schock-pupillen">
          <circle cx="40" cy="46" r="2.4" fill="#2b1a0e" />
          <circle cx="60" cy="46" r="2.4" fill="#2b1a0e" />
        </g>
        {/* Augenbrauen hoch */}
        <path className="zw-schock-brauen" d="M32 35 q8 -6 15 -1 M53 34 q7 -5 15 1" fill="none" stroke={FELL_DUNKEL} strokeWidth="2.2" strokeLinecap="round" />
        {/* Nase */}
        <ellipse cx="46.5" cy="60" rx="1.6" ry="1.2" fill={FELL_DUNKEL} />
        <ellipse cx="53.5" cy="60" rx="1.6" ry="1.2" fill={FELL_DUNKEL} />
        {/* Mund: großes O */}
        <ellipse className="zw-schock-mund" cx="50" cy="71" rx="5.5" ry="7.5" fill="#6b2f1a" />
        <ellipse className="zw-schock-mund" cx="50" cy="74.5" rx="3.2" ry="2.4" fill="#e2735f" />
        {/* Schweißtropfen */}
        <path className="zw-schock-schweiss" d="M75 30 q-3.5 5 0 7 q3.5 -2 0 -7z" fill="#7dd3fc" stroke="#0ea5e9" strokeWidth="0.8" />
        <WangenHand seite="links" />
        <WangenHand seite="rechts" />
      </g>
    </svg>
  );
}

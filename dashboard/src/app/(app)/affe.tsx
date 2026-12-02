// Kleiner animierter Affe für die Zahlungs-Warnungen:
// „schreck“ = schlägt die Hände vors Gesicht, spreizt dann die Finger und linst mit einem Auge
// hindurch (Endlosschleife, ~7 s). „froh“ = Hände unten, lächelt (alles in Ordnung).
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

export default function Affe({ groesse = 56, stimmung = "schreck", className = "" }: { groesse?: number; stimmung?: "schreck" | "froh"; className?: string }) {
  const froh = stimmung === "froh";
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

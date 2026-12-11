// Kleiner Hinweis, wer das Dashboard gebaut hat — Direktlink zur Firma.
export default function MadeBy({ label = "Umgesetzt von", className = "" }: { label?: string; className?: string }) {
  return (
    <div className={`text-[11px] text-neutral-400 ${className}`}>
      {label}{" "}
      <a
        href="https://qontex.de"
        target="_blank"
        rel="noopener noreferrer"
        title="QonteX IT – qontex.de"
        className="font-medium text-neutral-500 hover:text-neutral-900 underline-offset-2 hover:underline"
      >
        QonteX IT
      </a>
    </div>
  );
}

/**
 * The 5-letter check-in code as big maize tiles (the Present page and the live
 * presenter). `tileClassName` sets the size; read aloud letter by letter.
 */
export function CodeTiles({ code, className = "", tileClassName = "" }: { code: string; className?: string; tileClassName?: string }) {
  return (
    <div className={`flex ${className}`} aria-label={`Code ${code.split("").join(" ")}`}>
      {code.split("").map((ch, i) => (
        <span key={i} className={`grid place-items-center bg-maize font-display font-extrabold text-navy ${tileClassName}`}>
          {ch}
        </span>
      ))}
    </div>
  );
}

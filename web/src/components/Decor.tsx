/** Decorative drawings of the UI design: corner ornaments, backdrop rings and the halo arrow icon. */

export function Filigree({ stroke }: { stroke: string }) {
  return (
    <>
      {['filigree-tl', 'filigree-br'].map((corner) => (
        <svg key={corner} aria-hidden="true" className={corner} viewBox="0 0 24 24" fill="none">
          <path d="M2 14V4C2 2.895 2.895 2 4 2H14" stroke={stroke} strokeWidth="1.25" />
          <path d="M6 10V6H10" stroke={stroke} strokeWidth="1" />
        </svg>
      ))}
    </>
  );
}

export function MobileRings({ cx = 160, cy = 620 }: { cx?: number; cy?: number }) {
  return (
    <svg aria-hidden="true" className="bg-rings" viewBox="0 36 412 879" fill="none">
      <circle cx={cx} cy={cy} r="145" stroke="rgba(212,165,74,0.16)" strokeWidth="1.2" />
      <circle cx={cx} cy={cy} r="228" stroke="rgba(212,165,74,0.11)" strokeWidth="1" />
      <circle cx={cx} cy={cy} r="315" stroke="rgba(212,165,74,0.06)" strokeWidth="1" />
      <circle cx="380" cy="70" r="105" stroke="rgba(212,165,74,0.13)" strokeWidth="1" />
    </svg>
  );
}

export function PcRings() {
  return (
    <svg
      aria-hidden="true"
      className="bg-rings"
      viewBox="0 0 1920 1080"
      preserveAspectRatio="xMidYMid slice"
      fill="none"
    >
      <circle cx="420" cy="680" r="280" stroke="rgba(212,165,74,0.17)" strokeWidth="1.4" />
      <circle cx="420" cy="680" r="420" stroke="rgba(212,165,74,0.11)" strokeWidth="1.1" />
      <circle cx="420" cy="680" r="560" stroke="rgba(212,165,74,0.06)" strokeWidth="1" />
      <circle cx="1710" cy="140" r="220" stroke="rgba(212,165,74,0.12)" strokeWidth="1.1" />
    </svg>
  );
}

export function TransferIcon({ upward, className }: { upward: boolean; className: string }) {
  const color = upward ? '#fffdf8' : '#9e6d17';
  return (
    <svg aria-hidden="true" className={className} viewBox="0 0 34 34" fill="none" overflow="visible">
      <ellipse
        cx="17"
        cy="1.8"
        rx="8.8"
        ry="3"
        stroke={color}
        strokeOpacity="0.65"
        strokeWidth="1.4"
      />
      <path
        d={
          upward
            ? 'M17 25.8V6.8M9.2 14.6L17 6.8L24.8 14.6M3.4 26.5V32.6H30.6V26.5'
            : 'M17 6.8V25.8M9.2 18L17 25.8L24.8 18M3.4 26.5V32.6H30.6V26.5'
        }
        stroke={color}
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

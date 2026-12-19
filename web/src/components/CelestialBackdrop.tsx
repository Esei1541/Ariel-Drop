export function CelestialBackdrop() {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 overflow-hidden select-none z-0"
    >
      <svg
        className="absolute -left-24 top-1/4 h-[520px] w-[520px] opacity-40 md:opacity-65"
        viewBox="0 0 400 400"
        fill="none"
      >
        <circle
          cx="200"
          cy="200"
          r="176"
          stroke="rgba(206, 162, 78, 0.22)"
          strokeWidth="1"
          strokeDasharray="4 6"
        />
        <circle
          cx="200"
          cy="200"
          r="134"
          stroke="rgba(206, 162, 78, 0.16)"
          strokeWidth="1"
        />
      </svg>

      <svg
        className="absolute -right-28 -top-20 h-[440px] w-[440px] opacity-35 md:opacity-55"
        viewBox="0 0 400 400"
        fill="none"
      >
        <circle
          cx="200"
          cy="200"
          r="168"
          stroke="rgba(206, 162, 78, 0.2)"
          strokeWidth="1"
        />
        <circle
          cx="200"
          cy="200"
          r="118"
          stroke="rgba(206, 162, 78, 0.16)"
          strokeWidth="1"
          strokeDasharray="3 5"
        />
      </svg>
    </div>
  );
}

export function FiligreeCorner({
  position,
  tone = 'gold',
}: {
  position: 'top-left' | 'bottom-right';
  tone?: 'light' | 'gold';
}) {
  const stroke = tone === 'light' ? 'rgba(255, 248, 224, 0.5)' : 'rgba(206, 162, 78, 0.42)';
  const transformClass =
    position === 'top-left'
      ? 'top-2.5 left-2.5'
      : 'bottom-2.5 right-2.5 rotate-180';

  return (
    <svg
      aria-hidden="true"
      className={`pointer-events-none absolute h-5 w-5 ${transformClass}`}
      viewBox="0 0 24 24"
      fill="none"
    >
      <path d="M2 14V4C2 2.895 2.895 2 4 2H14" stroke={stroke} strokeWidth="1.25" />
      <path d="M6 10V6H10" stroke={stroke} strokeWidth="1" />
    </svg>
  );
}

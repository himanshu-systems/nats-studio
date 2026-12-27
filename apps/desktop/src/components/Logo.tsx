import { useId, type JSX } from "react";

/**
 * The NATS Studio brand mark: a folded "N" in blue and teal on a deep-navy
 * rounded square. The same artwork as the app icon (without the lettering,
 * which can't be read at these sizes), inline so it is offline, crisp at any
 * size and theme-independent.
 */
export function Logo({ size = 28 }: { size?: number }): JSX.Element {
  const gid = useId();
  const tile = `${gid}tile`;
  const blue = `${gid}blue`;
  const diag = `${gid}diag`;
  const teal = `${gid}teal`;
  const fold = `${gid}fold`;
  const ribbon =
    "M14 14C29 -4 58 -5 74 14L236 189V260H235C222 260 210 255 201 245L14 42C6 33 6 23 14 14Z";
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 512 512"
      role="img"
      aria-label="NATS Studio"
      className="shrink-0"
    >
      <defs>
        <linearGradient id={tile} x1="0" y1="0" x2="0.35" y2="1">
          <stop offset="0" stopColor="#1e2a47" />
          <stop offset="1" stopColor="#0a1020" />
        </linearGradient>
        <linearGradient id={blue} x1="0" y1="1" x2="0.6" y2="0">
          <stop offset="0" stopColor="#22b0ff" />
          <stop offset="1" stopColor="#2f86f3" />
        </linearGradient>
        <linearGradient id={diag} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#3391f7" />
          <stop offset="1" stopColor="#2468e6" />
        </linearGradient>
        <linearGradient id={teal} x1="0" y1="0" x2="0.4" y2="1">
          <stop offset="0" stopColor="#2ee6b8" />
          <stop offset="1" stopColor="#10bcd0" />
        </linearGradient>
        <linearGradient id={fold} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0.55" stopColor="#06122e" stopOpacity="0" />
          <stop offset="1" stopColor="#06122e" stopOpacity="0.38" />
        </linearGradient>
      </defs>
      <rect x="8" y="8" width="496" height="496" rx="112" fill={`url(#${tile})`} />
      <rect
        x="11"
        y="11"
        width="490"
        height="490"
        rx="109"
        fill="none"
        stroke="#ffffff"
        strokeOpacity="0.09"
        strokeWidth="6"
      />
      <g transform="translate(91 113) scale(1.1)">
        <path
          d="M0 42C0 19 19 0 42 0C55 0 66 5 74 14L82 23V212C82 233 70 248 50 256L21 267C11 271 0 264 0 253Z"
          fill={`url(#${blue})`}
        />
        <path d={ribbon} fill={`url(#${diag})`} />
        <path d={ribbon} fill={`url(#${fold})`} />
        <path
          d="M218 92C218 48 247 17 288 2C294 0 300 4 300 11V212C300 239 280 260 253 260H218Z"
          fill={`url(#${teal})`}
        />
      </g>
    </svg>
  );
}

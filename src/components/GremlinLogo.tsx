export interface GremlinLogoProps {
  size?: number;
  className?: string;
}

export function GremlinLogo({ size = 28, className = '' }: GremlinLogoProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      shapeRendering="crispEdges"
      role="img"
      aria-label="Pocket Gremlin bank-robber mascot"
      className={`shrink-0 ${className}`.trim()}
    >
      {/* Knit bandit beanie */}
      <rect x="6" y="0" width="4" height="1" fill="#2d2b26" />
      <rect x="4" y="1" width="8" height="1" fill="#2d2b26" />
      <rect x="5" y="1" width="1" height="1" fill="#444038" />
      <rect x="7" y="1" width="2" height="1" fill="#444038" />
      <rect x="10" y="1" width="1" height="1" fill="#444038" />
      <rect x="3" y="2" width="10" height="1" fill="#1e1d1a" />
      <rect x="4" y="2" width="1" height="1" fill="#3a3730" />
      <rect x="6" y="2" width="1" height="1" fill="#3a3730" />
      <rect x="9" y="2" width="1" height="1" fill="#3a3730" />
      <rect x="11" y="2" width="1" height="1" fill="#3a3730" />

      {/* Forehead */}
      <rect x="4" y="3" width="8" height="1" fill="#4ade80" />
      <rect x="4" y="3" width="1" height="1" fill="#22c55e" />
      <rect x="11" y="3" width="1" height="1" fill="#22c55e" />

      {/* Pointy gremlin ears */}
      <rect x="1" y="4" width="2" height="1" fill="#4ade80" />
      <rect x="3" y="4" width="1" height="1" fill="#22c55e" />
      <rect x="2" y="5" width="2" height="1" fill="#22c55e" />
      <rect x="3" y="6" width="1" height="1" fill="#16a34a" />

      <rect x="13" y="4" width="2" height="1" fill="#4ade80" />
      <rect x="12" y="4" width="1" height="1" fill="#22c55e" />
      <rect x="12" y="5" width="2" height="1" fill="#22c55e" />
      <rect x="12" y="6" width="1" height="1" fill="#16a34a" />

      {/* Face base */}
      <rect x="4" y="4" width="8" height="1" fill="#4ade80" />
      <rect x="4" y="7" width="8" height="2" fill="#4ade80" />
      <rect x="4" y="7" width="1" height="2" fill="#22c55e" />
      <rect x="11" y="7" width="1" height="2" fill="#22c55e" />
      <rect x="5" y="9" width="6" height="1" fill="#22c55e" />
      <rect x="6" y="9" width="4" height="1" fill="#4ade80" />

      {/* Black bandit domino mask */}
      <rect x="4" y="5" width="8" height="2" fill="#0b0b09" />
      {/* Mask nose bridge notch */}
      <rect x="7" y="6" width="2" height="1" fill="#4ade80" />
      {/* Mischievous eyes */}
      <rect x="5" y="5" width="1" height="1" fill="#eae6dc" />
      <rect x="6" y="5" width="1" height="1" fill="#d97706" />
      <rect x="9" y="5" width="1" height="1" fill="#eae6dc" />
      <rect x="10" y="5" width="1" height="1" fill="#d97706" />

      {/* Nose & cheeky fang grin */}
      <rect x="7" y="7" width="2" height="1" fill="#16a34a" />
      <rect x="5" y="8" width="6" height="1" fill="#0b0b09" />
      <rect x="6" y="8" width="1" height="1" fill="#eae6dc" />
      <rect x="9" y="8" width="1" height="1" fill="#eae6dc" />

      {/* Dark coat collar & shoulders */}
      <rect x="4" y="10" width="7" height="5" fill="#23211d" />
      <rect x="5" y="10" width="5" height="1" fill="#322f29" />
      <rect x="3" y="11" width="1" height="4" fill="#1b1a17" />
      <rect x="6" y="12" width="3" height="3" fill="#191815" />

      {/* Slung burlap loot sack */}
      <rect x="12" y="9" width="2" height="1" fill="#d97706" />
      <rect x="11" y="10" width="4" height="5" fill="#92400e" />
      <rect x="12" y="10" width="2" height="4" fill="#b45309" />
      <rect x="12" y="12" width="1" height="1" fill="#f59e0b" />
      <rect x="13" y="13" width="1" height="1" fill="#78350f" />
    </svg>
  );
}

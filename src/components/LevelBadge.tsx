import React from 'react';
import { clampSeasonLevel, getLevelTier, MAX_SEASON_LEVEL } from '../lib/levelEngine';

interface LevelBadgeProps {
  level?: number;
  size?: 'xs' | 'sm' | 'md';
  showTier?: boolean;
  className?: string;
}

export const LevelBadge: React.FC<LevelBadgeProps> = ({
  level = 1,
  size = 'sm',
  showTier = false,
  className = '',
}) => {
  const safeLevel = clampSeasonLevel(level);
  const tier = getLevelTier(safeLevel);
  const isMax = safeLevel >= MAX_SEASON_LEVEL;

  return (
    <span
      className={`season-lv-badge is-tier-${tier.key} is-size-${size} ${className}`.trim()}
      title={`Season 1 · ${tier.name} (Lv. ${safeLevel}/${MAX_SEASON_LEVEL})`}
      data-testid="seasonLevelBadge"
      data-level={safeLevel}
    >
      <span className="slv-icon" aria-hidden="true">
        {tier.icon}
      </span>
      <span className="slv-num">
        Lv.{safeLevel}
        {isMax ? ' MAX' : ''}
      </span>
      {showTier && <span className="slv-tier">{tier.name}</span>}
    </span>
  );
};

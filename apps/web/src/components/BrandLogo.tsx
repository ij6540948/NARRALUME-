import React from 'react';

interface BrandLogoProps {
  compact?: boolean;
  className?: string;
}

/**
 * Original Flowing-N Vector Brand Mark matching spec/验收基线/visual/reference/00_品牌与主题设计.png
 */
export const FlowingNMark: React.FC<{ size?: number; className?: string }> = ({ size = 28, className = '' }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 48 48"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className={className}
    aria-hidden="true"
  >
    <path
      d="M8 38.5V15.8C8 10.6 13.8 7.6 17.9 10.7L30.8 20.6C32.7 22.1 35.4 20.7 35.4 18.3V9.5C38.2 9.5 40.5 11.8 40.5 14.6V32.2C40.5 37.4 34.7 40.4 30.6 37.3L17.7 27.4C15.8 25.9 13.1 27.3 13.1 29.7V38.5C10.3 38.5 8 38.5 8 38.5Z"
      fill="currentColor"
    />
    <path
      d="M8 17.5C13.6 14.4 21.8 20.8 29.5 27.2C33.8 30.8 37.9 31.8 40.5 29.6V34.6C37.1 37.9 32.1 36.8 26.8 32.3L16.3 23.6C13.4 21.2 10.4 20.8 8 22.5V17.5Z"
      fill="var(--bg)"
      fillOpacity="0.92"
    />
  </svg>
);

export const BrandLogo: React.FC<BrandLogoProps> = ({ compact = false, className = '' }) => (
  <div className={`flex shrink-0 items-center gap-2.5 whitespace-nowrap select-none ${className}`}>
    <FlowingNMark size={28} className="text-[var(--text)] shrink-0" />
    {!compact && (
      <div className="flex shrink-0 items-center gap-2 whitespace-nowrap leading-none">
        <span className="h-4 w-px shrink-0 bg-[var(--border)]" aria-hidden="true" />
        <span className="whitespace-nowrap text-[15px] font-semibold tracking-[0.12em] text-[var(--text)]">NARRALUME</span>
        <span className="whitespace-nowrap text-[15px] font-medium tracking-[0.06em] text-[var(--text)] opacity-90">叙光</span>
      </div>
    )}
  </div>
);

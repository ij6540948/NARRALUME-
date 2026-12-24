import React from 'react';

interface BrandLogoProps {
  compact?: boolean;
  inverted?: boolean;
  className?: string;
}

/**
 * Precision Optical-Aperture Monogram for NARRALUME · 叙光
 * Inspired by Leica / ARRI / RED cinema hardware industrial design:
 * crisp matte geometry, razor-clean ribbon N, and calibrated cinema tally dot.
 */
export const FlowingNMark: React.FC<{ size?: number; inverted?: boolean; className?: string }> = ({
  size = 26,
  inverted = false,
  className = '',
}) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 36 36"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className={className}
    aria-hidden="true"
  >
    <rect
      x="1.5"
      y="1.5"
      width="33"
      height="33"
      rx="9"
      fill={inverted ? 'rgba(255,255,255,0.12)' : 'var(--surface-raised)'}
      stroke={inverted ? 'rgba(255,255,255,0.26)' : 'var(--border)'}
      strokeWidth="1.2"
    />
    <path
      d="M11 25.5V11.2C11 10.6 11.7 10.3 12.1 10.7L23.9 24.3C24.3 24.7 25 24.4 25 23.8V10.5"
      stroke="currentColor"
      strokeWidth="2.45"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <circle cx="25.2" cy="10.4" r="2.35" fill="var(--cinema-mark)" />
  </svg>
);

export const BrandLogo: React.FC<BrandLogoProps> = ({ compact = false, inverted = false, className = '' }) => (
  <div translate="no" className={`notranslate flex items-center gap-2 select-none sm:gap-2.5 ${className}`}>
    <FlowingNMark size={27} inverted={inverted} className={`shrink-0 ${inverted ? 'text-white' : 'text-[var(--text)]'}`} />
    {!compact && (
      <div className="flex items-center gap-2 leading-none">
        <span className={`sr-only text-[13.5px] font-semibold tracking-[0.16em] sm:not-sr-only ${inverted ? 'text-white' : 'text-[var(--text)]'}`}>
          NARRALUME
        </span>
        <span className={`hidden h-3.5 w-px sm:inline-block ${inverted ? 'bg-white/25' : 'bg-[var(--border)]'}`} aria-hidden="true" />
        <span className={`text-[13.5px] font-semibold tracking-[0.06em] sm:text-[13px] sm:font-medium ${inverted ? 'text-white sm:text-white/75' : 'text-[var(--text)] sm:text-[var(--muted)]'}`}>
          叙光
        </span>
      </div>
    )}
  </div>
);

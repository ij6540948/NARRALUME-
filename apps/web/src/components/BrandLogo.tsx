import React from 'react';

interface BrandLogoProps {
  compact?: boolean;
  className?: string;
}

/**
 * Precision Architectural Optical-Ribbon Brand Mark for NARRALUME · 叙光
 * Minimal Swiss geometry: deep editorial ink + single calibrated pine-teal optical accent dot.
 */
export const FlowingNMark: React.FC<{ size?: number; className?: string }> = ({ size = 26, className = '' }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 36 36"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className={className}
    aria-hidden="true"
  >
    <rect x="2" y="2" width="32" height="32" rx="8.5" fill="var(--surface-raised)" stroke="var(--border)" strokeWidth="1.25" />
    <path
      d="M11 25.5V11.2C11 10.6 11.7 10.3 12.1 10.7L23.9 24.3C24.3 24.7 25 24.4 25 23.8V10.5"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <circle cx="25" cy="10.5" r="2.3" fill="var(--accent)" />
  </svg>
);

export const BrandLogo: React.FC<BrandLogoProps> = ({ compact = false, className = '' }) => (
  <div className={`flex items-center gap-2.5 select-none ${className}`}>
    <FlowingNMark size={27} className="shrink-0 text-[var(--text)]" />
    {!compact && (
      <div translate="no" className="notranslate flex items-center gap-2 leading-none">
        <span className="text-[14px] font-semibold tracking-[0.14em] text-[var(--text)]">NARRALUME</span>
        <span className="h-3.5 w-px bg-[var(--border)]" aria-hidden="true" />
        <span className="text-[13.5px] font-medium tracking-[0.04em] text-[var(--muted)]">叙光</span>
      </div>
    )}
  </div>
);

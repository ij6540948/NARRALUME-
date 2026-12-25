import React from 'react';
import type { CreationMode } from '@/lib/types';

/**
 * 4 Custom Cold Optical-Glass Mode Assets matching 00_品牌与主题设计.png & 01_创作首页.png
 * Zero decorative gold — cool translucent frosted glass + soft iris blue (#8295E8) highlights.
 */
export const OpticalModeArt: React.FC<{ mode: CreationMode; className?: string }> = ({
  mode,
  className = 'w-32 h-22',
}) => {
  if (mode === 'guided') {
    return (
      <svg viewBox="0 0 140 96" fill="none" className={className} aria-hidden="true">
        <defs>
          <linearGradient id="g-glass-1" x1="20" y1="14" x2="112" y2="86" gradientUnits="userSpaceOnUse">
            <stop offset="0%" style={{ stopColor: 'var(--optical-fill-a)' }} />
            <stop offset="100%" style={{ stopColor: 'var(--optical-fill-b)' }} />
          </linearGradient>
          <linearGradient id="g-edge" x1="0" y1="0" x2="140" y2="96" gradientUnits="userSpaceOnUse">
            <stop offset="0%" style={{ stopColor: 'var(--optical-stroke)' }} />
            <stop offset="100%" style={{ stopColor: 'var(--optical-stroke-soft)' }} />
          </linearGradient>
        </defs>
        <rect x="26" y="64" width="84" height="16" rx="5" fill="url(#g-glass-1)" stroke="url(#g-edge)" strokeWidth="1.2" />
        <rect x="38" y="47" width="72" height="16" rx="5" fill="url(#g-glass-1)" stroke="url(#g-edge)" strokeWidth="1.2" />
        <rect x="50" y="30" width="60" height="16" rx="5" fill="url(#g-glass-1)" stroke="url(#g-edge)" strokeWidth="1.2" />
        <g transform="rotate(-14 50 28)">
          <rect x="50" y="16" width="58" height="12" rx="4" fill="var(--optical-fill-top)" stroke="var(--optical-stroke)" strokeWidth="1.15" />
          <path d="M62 16L58 28M76 16L72 28M90 16L86 28" stroke="var(--optical-highlight)" strokeOpacity="0.62" strokeWidth="1.9" />
        </g>
      </svg>
    );
  }
  if (mode === 'assisted') {
    return (
      <svg viewBox="0 0 140 96" fill="none" className={className} aria-hidden="true">
        <defs>
          <linearGradient id="a-glass" x1="24" y1="16" x2="116" y2="82" gradientUnits="userSpaceOnUse">
            <stop offset="0%" style={{ stopColor: 'var(--optical-fill-a)' }} />
            <stop offset="100%" style={{ stopColor: 'var(--optical-fill-b)' }} />
          </linearGradient>
        </defs>
        <path d="M22 24L74 14L74 62L22 72Z" fill="url(#a-glass)" stroke="var(--optical-stroke-soft)" strokeWidth="1.15" />
        <path d="M44 30L98 20L98 68L44 78Z" fill="url(#a-glass)" stroke="var(--optical-stroke-soft)" strokeWidth="1.15" />
        <path d="M66 36L120 26L120 74L66 84Z" fill="url(#a-glass)" stroke="var(--optical-stroke)" strokeWidth="1.3" />
        <path d="M72 78C80 65 92 61 102 65C108 67 114 60 118 56L118 72L72 80Z" fill="var(--optical-accent-fill)" />
        <path d="M92 43L94.3 50.2L101.5 52.5L94.3 54.8L92 62L89.7 54.8L82.5 52.5L89.7 50.2Z" fill="var(--optical-highlight)" />
      </svg>
    );
  }
  if (mode === 'manual') {
    return (
      <svg viewBox="0 0 140 96" fill="none" className={className} aria-hidden="true">
        <defs>
          <linearGradient id="m-glass" x1="16" y1="20" x2="124" y2="76" gradientUnits="userSpaceOnUse">
            <stop offset="0%" style={{ stopColor: 'var(--optical-fill-a)' }} />
            <stop offset="100%" style={{ stopColor: 'var(--optical-fill-b)' }} />
          </linearGradient>
        </defs>
        <rect x="30" y="24" width="84" height="14" rx="4" fill="url(#m-glass)" stroke="var(--optical-stroke-soft)" strokeWidth="1.15" />
        <rect x="18" y="42" width="104" height="16" rx="4.5" fill="url(#m-glass)" stroke="var(--optical-stroke)" strokeWidth="1.25" />
        <rect x="28" y="62" width="86" height="15" rx="4" fill="url(#m-glass)" stroke="var(--optical-stroke-soft)" strokeWidth="1.15" />
        <path d="M36 69.5H45L47 65L50 74L53 66L56 73L59 68L62 71H74" stroke="var(--optical-highlight)" strokeOpacity="0.82" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M68 12H78L73 20Z" fill="var(--optical-accent-stroke)" stroke="var(--optical-highlight)" strokeWidth="0.9" />
        <line x1="73" y1="20" x2="73" y2="85" stroke="var(--optical-accent-stroke)" strokeWidth="2.2" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 140 96" fill="none" className={className} aria-hidden="true">
      <defs>
        <linearGradient id="au-glass" x1="18" y1="22" x2="120" y2="72" gradientUnits="userSpaceOnUse">
          <stop offset="0%" style={{ stopColor: 'var(--optical-fill-a)' }} />
          <stop offset="100%" style={{ stopColor: 'var(--optical-fill-b)' }} />
        </linearGradient>
      </defs>
      <path d="M18 68C48 80 104 68 124 44" stroke="var(--optical-accent-stroke)" strokeWidth="1.8" strokeOpacity="0.82" />
      <rect x="20" y="42" width="32" height="28" rx="4" fill="url(#au-glass)" stroke="var(--optical-stroke-soft)" strokeWidth="1.15" />
      <rect x="42" y="34" width="34" height="30" rx="4" fill="url(#au-glass)" stroke="var(--optical-stroke-soft)" strokeWidth="1.15" />
      <rect x="64" y="26" width="36" height="32" rx="4" fill="url(#au-glass)" stroke="var(--optical-stroke)" strokeWidth="1.15" />
      <rect x="86" y="18" width="38" height="34" rx="4.5" fill="url(#au-glass)" stroke="var(--optical-stroke)" strokeWidth="1.35" />
      <path d="M90 48C96 42 104 38 112 36L121 38V49H90Z" fill="var(--optical-accent-fill)" />
      <circle cx="111" cy="27" r="2.2" fill="var(--optical-highlight)" />
      <circle cx="96" cy="64" r="2.5" fill="var(--optical-accent-stroke)" />
    </svg>
  );
};

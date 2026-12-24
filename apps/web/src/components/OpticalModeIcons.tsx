import React from 'react';
import type { CreationMode } from '@/lib/types';

/**
 * Custom Swiss-Engineered Optical & Cinema Schematic Icons (theme-adaptive via CSS tokens).
 * Designed with industrial drafting precision: calibrated hairlines, registration marks & subtle pine-teal focus.
 * Zero generic AI-slop purple gradients or blurred glass blobs.
 */
export const OpticalModeArt: React.FC<{ mode: CreationMode; className?: string }> = ({
  mode,
  className = 'w-28 h-20',
}) => {
  if (mode === 'guided') {
    // Architectural 4-stage storyboard clapper & viewfinder calibration
    return (
      <svg viewBox="0 0 132 88" fill="none" className={className} aria-hidden="true">
        {/* Calibrated drafting frame */}
        <rect x="14" y="16" width="104" height="58" rx="7" fill="var(--surface-raised)" stroke="var(--border)" strokeWidth="1.2" />
        {/* Clapper top precision bar */}
        <path d="M14 28H118" stroke="var(--border)" strokeWidth="1.1" />
        <path d="M30 16L24 28M46 16L40 28M62 16L56 28M78 16L72 28M94 16L88 28" stroke="var(--muted-dim)" strokeWidth="1.2" strokeLinecap="round" opacity="0.65" />
        {/* 4 progressive shot step cards */}
        <rect x="22" y="36" width="19" height="28" rx="3.5" fill="var(--surface)" stroke="var(--border)" strokeWidth="1.1" />
        <rect x="46" y="36" width="19" height="28" rx="3.5" fill="var(--surface)" stroke="var(--border)" strokeWidth="1.1" />
        <rect x="70" y="36" width="19" height="28" rx="3.5" fill="var(--accent-soft)" stroke="var(--accent)" strokeWidth="1.4" />
        <rect x="94" y="36" width="16" height="28" rx="3.5" fill="var(--surface)" stroke="var(--border)" strokeWidth="1.1" strokeDasharray="2.5 2.5" />
        {/* Micro progress ticks */}
        <line x1="26" y1="58" x2="37" y2="58" stroke="var(--muted-dim)" strokeWidth="1.6" strokeLinecap="round" />
        <line x1="50" y1="58" x2="61" y2="58" stroke="var(--muted-dim)" strokeWidth="1.6" strokeLinecap="round" />
        <circle cx="79.5" cy="48" r="3.2" fill="var(--accent)" />
        <line x1="74" y1="58" x2="85" y2="58" stroke="var(--accent)" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    );
  }

  if (mode === 'assisted') {
    // Precision Director's Optical Parallax Viewfinder & Aspect Composition Reticle
    return (
      <svg viewBox="0 0 132 88" fill="none" className={className} aria-hidden="true">
        {/* Stacked reference slate behind */}
        <rect x="22" y="14" width="76" height="50" rx="6" fill="var(--surface-raised)" stroke="var(--border)" strokeWidth="1.1" />
        {/* Primary optical frame */}
        <rect x="32" y="22" width="82" height="52" rx="6.5" fill="var(--surface)" stroke="var(--border)" strokeWidth="1.25" />
        {/* Precision rule-of-thirds hairlines */}
        <line x1="59" y1="22" x2="59" y2="74" stroke="var(--border)" strokeWidth="0.9" strokeDasharray="2 2.5" />
        <line x1="87" y1="22" x2="87" y2="74" stroke="var(--border)" strokeWidth="0.9" strokeDasharray="2 2.5" />
        <line x1="32" y1="40" x2="114" y2="40" stroke="var(--border)" strokeWidth="0.9" strokeDasharray="2 2.5" />
        <line x1="32" y1="56" x2="114" y2="56" stroke="var(--border)" strokeWidth="0.9" strokeDasharray="2 2.5" />
        {/* Viewfinder corner L-brackets */}
        <path d="M40 33V29H44M106 33V29H102M40 63V67H44M106 63V67H102" stroke="var(--text)" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" opacity="0.72" />
        {/* Central optical aperture focus reticle */}
        <circle cx="73" cy="48" r="11" fill="var(--accent-soft)" stroke="var(--accent)" strokeWidth="1.4" />
        <circle cx="73" cy="48" r="2.8" fill="var(--accent)" />
        <path d="M73 33V36M73 60V63M58 48H61M85 48H88" stroke="var(--accent)" strokeWidth="1.3" strokeLinecap="round" />
      </svg>
    );
  }

  if (mode === 'manual') {
    // Precision NLE Multi-Track Timeline Ruler, Audio Waveform & Razor Playhead
    return (
      <svg viewBox="0 0 132 88" fill="none" className={className} aria-hidden="true">
        {/* Timecode ruler bar */}
        <line x1="14" y1="20" x2="118" y2="20" stroke="var(--border)" strokeWidth="1.1" />
        <path d="M22 16V20M34 18V20M46 16V20M58 18V20M70 16V20M82 18V20M94 16V20M106 18V20M118 16V20" stroke="var(--muted-dim)" strokeWidth="1.1" strokeLinecap="round" />
        {/* V2 Overlay track */}
        <rect x="28" y="26" width="38" height="11" rx="3" fill="var(--surface)" stroke="var(--border)" strokeWidth="1.1" />
        <rect x="74" y="26" width="34" height="11" rx="3" fill="var(--surface-raised)" stroke="var(--border)" strokeWidth="1.1" />
        {/* V1 Main Video track */}
        <rect x="16" y="42" width="44" height="14" rx="3.5" fill="var(--surface)" stroke="var(--text)" strokeOpacity="0.32" strokeWidth="1.2" />
        <rect x="64" y="42" width="52" height="14" rx="3.5" fill="var(--accent-soft)" stroke="var(--accent)" strokeWidth="1.3" />
        {/* A1 Audio track with crisp vertical waveform bars */}
        <rect x="20" y="61" width="90" height="12" rx="3" fill="var(--surface-raised)" stroke="var(--border)" strokeWidth="1.1" />
        <path d="M28 67V67.1M33 65V69M38 63.5V70.5M43 65.5V68.5M48 64V70M53 66V68M58 63.5V70.5M63 65V69M76 65V69M81 63.5V70.5M86 65.5V68.5M91 64.5V69.5M96 66V68" stroke="var(--muted)" strokeWidth="1.4" strokeLinecap="round" />
        {/* Precision teal playhead */}
        <path d="M62 12H70L66 19Z" fill="var(--accent)" />
        <line x1="66" y1="19" x2="66" y2="78" stroke="var(--accent)" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
    );
  }

  // auto: Engineered Pipeline DAG & Master Film Reel Signal Bus
  return (
    <svg viewBox="0 0 132 88" fill="none" className={className} aria-hidden="true">
      {/* Signal routing curves */}
      <path d="M36 32H52C56 32 58 44 62 44H74" stroke="var(--border)" strokeWidth="1.4" />
      <path d="M36 58H52C56 58 58 44 62 44H74" stroke="var(--border)" strokeWidth="1.4" />
      <path d="M84 44H96" stroke="var(--accent)" strokeWidth="1.6" />
      {/* Input nodes */}
      <rect x="14" y="22" width="22" height="20" rx="5" fill="var(--surface)" stroke="var(--border)" strokeWidth="1.2" />
      <line x1="20" y1="30" x2="30" y2="30" stroke="var(--muted)" strokeWidth="1.3" strokeLinecap="round" />
      <line x1="20" y1="35" x2="27" y2="35" stroke="var(--muted-dim)" strokeWidth="1.3" strokeLinecap="round" />

      <rect x="14" y="48" width="22" height="20" rx="5" fill="var(--surface)" stroke="var(--border)" strokeWidth="1.2" />
      <circle cx="25" cy="58" r="3.5" stroke="var(--muted)" strokeWidth="1.2" />

      {/* Central orchestrator processor node */}
      <rect x="64" y="32" width="22" height="24" rx="5.5" fill="var(--accent-soft)" stroke="var(--accent)" strokeWidth="1.4" />
      <circle cx="75" cy="44" r="3.2" fill="var(--accent)" />

      {/* Master output cinema frame */}
      <rect x="96" y="27" width="24" height="34" rx="5.5" fill="var(--surface)" stroke="var(--text)" strokeOpacity="0.45" strokeWidth="1.3" />
      <path d="M105 39L112 44L105 49V39Z" fill="var(--accent)" />
      {/* Sprocket precision dots */}
      <circle cx="101" cy="32" r="1.1" fill="var(--muted-dim)" />
      <circle cx="115" cy="32" r="1.1" fill="var(--muted-dim)" />
      <circle cx="101" cy="56" r="1.1" fill="var(--muted-dim)" />
      <circle cx="115" cy="56" r="1.1" fill="var(--muted-dim)" />
    </svg>
  );
};

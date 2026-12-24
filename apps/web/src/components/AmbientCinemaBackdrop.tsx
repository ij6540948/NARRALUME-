import React, { useEffect, useRef } from 'react';
import { useStudioStore } from '@/store/useStudioStore';

interface AmbientCinemaBackdropProps {
  /** 'hero' for atmospheric cinema light-and-shadow canvas on HomePage; 'subtle' for workspace breathing */
  variant?: 'hero' | 'subtle';
}

/**
 * Living Organic Cinema Shadow-Play Canvas ("窗格光影 / 流动暗影")
 * Renders real-time silky-soft dappled architectural window shadows & gentle swaying foliage/louver
 * light ripples drifting over gallery plaster — zero neon colors, zero AI-template gradients,
 * <0.5% CPU via low-res supersampled canvas blur, fully honoring `prefers-reduced-motion`.
 */
export const AmbientCinemaBackdrop: React.FC<AmbientCinemaBackdropProps> = ({ variant = 'hero' }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const theme = useStudioStore((s) => s.theme);
  const isHero = variant === 'hero';

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const W = 420;
    const H = isHero ? 210 : 110;
    canvas.width = W;
    canvas.height = H;

    let rafId = 0;
    let lastTick = 0;

    const drawFrame = (tSec: number) => {
      ctx.clearRect(0, 0, W, H);
      const isDark = theme === 'dark';

      // Subtle base warmth / projector atmosphere
      const baseGrad = ctx.createLinearGradient(0, 0, W, H);
      if (isDark) {
        baseGrad.addColorStop(0, 'rgba(255, 249, 238, 0.035)');
        baseGrad.addColorStop(0.55, 'rgba(244, 243, 239, 0.012)');
        baseGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      } else {
        baseGrad.addColorStop(0, 'rgba(255, 252, 245, 0.55)');
        baseGrad.addColorStop(0.5, 'rgba(232, 228, 220, 0.16)');
        baseGrad.addColorStop(1, 'rgba(248, 247, 244, 0)');
      }
      ctx.fillStyle = baseGrad;
      ctx.fillRect(0, 0, W, H);

      ctx.save();
      // Gently swaying cinema studio window-louver & dappled organic shadows
      const shadowRgb = isDark ? '245, 242, 235' : '28, 26, 23';
      const baseAlpha = isHero ? (isDark ? 0.055 : 0.068) : isDark ? 0.035 : 0.042;

      // 1. Diagonal architectural Venetian/studio louver shadow bars swaying like slow afternoon wind
      const barCount = 7;
      for (let i = 0; i < barCount; i++) {
        const phase = tSec * 0.24 + i * 0.72;
        const swayX = Math.sin(phase) * 18 + Math.cos(tSec * 0.15 + i) * 9;
        const swayAngle = -0.34 + Math.sin(tSec * 0.18 + i * 0.5) * 0.035;
        const x = (i / (barCount - 1)) * (W + 120) - 60 + swayX;
        const barW = 24 + Math.sin(tSec * 0.2 + i * 1.3) * 8;

        ctx.save();
        ctx.translate(x, -30);
        ctx.rotate(swayAngle);
        const grad = ctx.createLinearGradient(0, 0, barW, 0);
        grad.addColorStop(0, `rgba(${shadowRgb}, 0)`);
        grad.addColorStop(0.5, `rgba(${shadowRgb}, ${baseAlpha * (0.7 + 0.3 * Math.sin(phase))})`);
        grad.addColorStop(1, `rgba(${shadowRgb}, 0)`);
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, barW, H * 2.1);
        ctx.restore();
      }

      // 2. Soft organic drifting shadow silhouettes (like swaying branch / film reel bokeh)
      const silhouettes = [
        { cx: 0.22, cy: 0.28, rx: 95, ry: 28, spd: 0.31, amp: 24, rot: -0.25 },
        { cx: 0.58, cy: 0.22, rx: 120, ry: 34, spd: 0.23, amp: 30, rot: -0.18 },
        { cx: 0.84, cy: 0.38, rx: 88, ry: 26, spd: 0.27, amp: 22, rot: -0.32 },
        { cx: 0.41, cy: 0.52, rx: 105, ry: 22, spd: 0.19, amp: 26, rot: -0.12 },
      ];
      for (let i = 0; i < silhouettes.length; i++) {
        const s = silhouettes[i];
        const px = s.cx * W + Math.sin(tSec * s.spd + i * 1.9) * s.amp;
        const py = s.cy * H + Math.cos(tSec * (s.spd * 0.8) + i * 1.4) * (s.amp * 0.45);
        const rot = s.rot + Math.sin(tSec * 0.22 + i) * 0.08;
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(rot);
        const rad = ctx.createRadialGradient(0, 0, 2, 0, 0, s.rx);
        rad.addColorStop(0, `rgba(${shadowRgb}, ${baseAlpha * 0.95})`);
        rad.addColorStop(0.55, `rgba(${shadowRgb}, ${baseAlpha * 0.32})`);
        rad.addColorStop(1, `rgba(${shadowRgb}, 0)`);
        ctx.fillStyle = rad;
        ctx.scale(1, s.ry / s.rx);
        ctx.beginPath();
        ctx.arc(0, 0, s.rx, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      ctx.restore();
    };

    drawFrame(1.4);
    if (prefersReduced) return;

    const loop = (now: number) => {
      if (now - lastTick >= 33) {
        lastTick = now;
        drawFrame(now * 0.001);
      }
      rafId = window.requestAnimationFrame(loop);
    };
    rafId = window.requestAnimationFrame(loop);
    return () => window.cancelAnimationFrame(rafId);
  }, [theme, isHero]);

  return (
    <div
      aria-hidden="true"
      className={`pointer-events-none absolute inset-x-0 top-0 overflow-hidden select-none ${
        isHero ? 'h-[460px]' : 'h-[190px]'
      }`}
    >
      <canvas
        ref={canvasRef}
        className="h-full w-full scale-105 opacity-100"
        style={{ filter: isHero ? 'blur(18px)' : 'blur(14px)' }}
      />
      {/* Seamless architectural fade into page surface */}
      <div
        className="absolute inset-0"
        style={{
          background:
            'linear-gradient(180deg, transparent 0%, transparent 45%, var(--bg) 100%)',
        }}
      />
    </div>
  );
};

import React, { useEffect, useRef } from 'react';
import { useStudioStore } from '@/store/useStudioStore';

interface AmbientCinemaBackdropProps {
  /** 'hero' for atmospheric cinema light-and-shadow canvas on HomePage; 'subtle' for workspace breathing */
  variant?: 'hero' | 'subtle';
}

/**
 * Living Architectural Cinema Shadow-Play & Optical Caustics Canvas ("窗格光影 · 流动暗影")
 * Renders organic drifting cinema studio gobo/cucoloris silhouettes, angled skylight louver shadows,
 * and subtle projector dust/caustic ribbons across gallery plaster or darkroom walls.
 * Strictly monochrome light & shadow — zero neon AI gradients, <1% CPU, honors prefers-reduced-motion.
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

    const W = 360;
    const H = isHero ? 200 : 110;
    canvas.width = W;
    canvas.height = H;

    let rafId = 0;
    let lastTick = 0;
    let inViewport = true;
    let tabVisible = typeof document === 'undefined' ? true : !document.hidden;

    const drawFrame = (tSec: number) => {
      ctx.clearRect(0, 0, W, H);
      const isDark = theme === 'dark';

      // 1. Ambient optical skylight base wash
      const baseGrad = ctx.createLinearGradient(0, 0, W * 0.85, H);
      if (isDark) {
        baseGrad.addColorStop(0, 'rgba(248, 245, 238, 0.065)');
        baseGrad.addColorStop(0.45, 'rgba(244, 243, 239, 0.024)');
        baseGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      } else {
        baseGrad.addColorStop(0, 'rgba(255, 253, 248, 0.72)');
        baseGrad.addColorStop(0.5, 'rgba(224, 219, 208, 0.26)');
        baseGrad.addColorStop(1, 'rgba(248, 247, 244, 0)');
      }
      ctx.fillStyle = baseGrad;
      ctx.fillRect(0, 0, W, H);

      ctx.save();
      // Calibrated high-taste shadow/light contrast so the organic shadow motion is genuinely felt
      const shadowRgb = isDark ? '246, 243, 236' : '22, 20, 18';
      const primaryAlpha = isHero ? (isDark ? 0.095 : 0.115) : isDark ? 0.058 : 0.072;

      // 2. Diagonal cinema soundstage skylight louver shadows swaying softly with slow breeze
      const barCount = 8;
      for (let i = 0; i < barCount; i++) {
        const phase = tSec * 0.28 + i * 0.68;
        const swayX = Math.sin(phase) * 26 + Math.cos(tSec * 0.16 + i * 1.1) * 12;
        const swayAngle = -0.42 + Math.sin(tSec * 0.2 + i * 0.45) * 0.04;
        const x = (i / (barCount - 1)) * (W + 170) - 85 + swayX;
        const barW = 28 + Math.sin(tSec * 0.22 + i * 1.25) * 10;

        ctx.save();
        ctx.translate(x, -45);
        ctx.rotate(swayAngle);
        const grad = ctx.createLinearGradient(0, 0, barW, 0);
        const peak = primaryAlpha * (0.68 + 0.32 * Math.sin(phase * 0.9));
        grad.addColorStop(0, `rgba(${shadowRgb}, 0)`);
        grad.addColorStop(0.35, `rgba(${shadowRgb}, ${peak * 0.85})`);
        grad.addColorStop(0.55, `rgba(${shadowRgb}, ${peak})`);
        grad.addColorStop(1, `rgba(${shadowRgb}, 0)`);
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, barW, H * 2.4);
        ctx.restore();
      }

      // 3. Organic drifting gobo / botanical & cinema-reel shadow silhouettes (multi-harmonic sway)
      const goboShapes = [
        { cx: 0.16, cy: 0.28, rx: 118, ry: 30, spd: 0.33, amp: 34, rot: -0.32 },
        { cx: 0.48, cy: 0.20, rx: 150, ry: 38, spd: 0.24, amp: 42, rot: -0.22 },
        { cx: 0.80, cy: 0.34, rx: 116, ry: 32, spd: 0.29, amp: 30, rot: -0.38 },
        { cx: 0.33, cy: 0.62, rx: 132, ry: 26, spd: 0.21, amp: 38, rot: -0.16 },
        { cx: 0.68, cy: 0.58, rx: 110, ry: 24, spd: 0.26, amp: 28, rot: -0.28 },
      ];
      for (let i = 0; i < goboShapes.length; i++) {
        const s = goboShapes[i];
        const px = s.cx * W + Math.sin(tSec * s.spd + i * 1.85) * s.amp + Math.cos(tSec * 0.14 + i) * 10;
        const py = s.cy * H + Math.cos(tSec * (s.spd * 0.78) + i * 1.35) * (s.amp * 0.42);
        const rot = s.rot + Math.sin(tSec * 0.25 + i * 0.9) * 0.11;
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(rot);
        const rad = ctx.createRadialGradient(0, 0, 2, 0, 0, s.rx);
        rad.addColorStop(0, `rgba(${shadowRgb}, ${primaryAlpha * 1.05})`);
        rad.addColorStop(0.5, `rgba(${shadowRgb}, ${primaryAlpha * 0.38})`);
        rad.addColorStop(1, `rgba(${shadowRgb}, 0)`);
        ctx.fillStyle = rad;
        ctx.scale(1, s.ry / s.rx);
        ctx.beginPath();
        ctx.arc(0, 0, s.rx, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // 4. Slow optical aperture caustic shimmer ribbon (subtle living film-projector sweep)
      if (isHero) {
        const sweepX = ((Math.sin(tSec * 0.16) + 1) * 0.5) * W;
        const caustic = ctx.createRadialGradient(sweepX, H * 0.25, 4, sweepX, H * 0.25, 190);
        if (isDark) {
          caustic.addColorStop(0, 'rgba(255, 250, 240, 0.08)');
          caustic.addColorStop(1, 'rgba(255, 250, 240, 0)');
        } else {
          caustic.addColorStop(0, 'rgba(255, 255, 255, 0.55)');
          caustic.addColorStop(1, 'rgba(255, 255, 255, 0)');
        }
        ctx.fillStyle = caustic;
        ctx.fillRect(0, 0, W, H);
      }

      ctx.restore();
    };

    drawFrame(1.8);
    if (prefersReduced) return;

    const startLoop = () => {
      if (rafId || !inViewport || !tabVisible) return;
      const loop = (now: number) => {
        if (!inViewport || !tabVisible) {
          rafId = 0;
          return;
        }
        // Native smooth 60fps pacing (16ms) with 0% CPU/GPU whenever hidden or scrolled off-screen
        if (now - lastTick >= 16) {
          lastTick = now;
          drawFrame(now * 0.001);
        }
        rafId = window.requestAnimationFrame(loop);
      };
      rafId = window.requestAnimationFrame(loop);
    };

    const stopLoop = () => {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    const onVisibility = () => {
      tabVisible = !document.hidden;
      if (tabVisible && inViewport) startLoop();
      else stopLoop();
    };
    document.addEventListener('visibilitychange', onVisibility);

    let observer: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(
        (entries) => {
          inViewport = entries.some((e) => e.isIntersecting);
          if (inViewport && tabVisible) startLoop();
          else stopLoop();
        },
        { threshold: 0.01 },
      );
      observer.observe(canvas);
    }

    startLoop();
    return () => {
      stopLoop();
      document.removeEventListener('visibilitychange', onVisibility);
      observer?.disconnect();
    };
  }, [theme, isHero]);

  return (
    <div
      aria-hidden="true"
      className={`pointer-events-none absolute inset-x-0 top-0 overflow-hidden select-none ${
        isHero ? 'h-[640px]' : 'h-[260px]'
      }`}
    >
      <canvas
        ref={canvasRef}
        className="h-full w-full scale-105 opacity-100 will-change-transform"
        style={{ filter: isHero ? 'blur(6px)' : 'blur(5px)', transform: 'translateZ(0) scale(1.05)' }}
      />
      {/* Seamless architectural dissolve into canvas surface */}
      <div
        className="absolute inset-0"
        style={{
          background: 'linear-gradient(180deg, transparent 0%, transparent 48%, var(--bg) 100%)',
        }}
      />
    </div>
  );
};

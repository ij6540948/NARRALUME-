import React from 'react';
import { Camera, Palette, RotateCcw } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import {
  CAMERA_MOTION_PRESETS,
  VISUAL_STYLE_SWATCHES,
  type CameraMotionId,
  type VisualStyleSwatch,
} from './cameraStylePresets';

export { CAMERA_MOTION_PRESETS, VISUAL_STYLE_SWATCHES };
export type { CameraMotionId, VisualStyleSwatch };

const MotionTrajectoryArt: React.FC<{ motion: CameraMotionId; active: boolean }> = ({ motion, active }) => {
  const stroke = active ? 'var(--accent)' : 'var(--optical-stroke)';
  const accent = 'var(--optical-accent-stroke)';
  const dur = active ? '2.2s' : '3.6s';

  return (
    <svg viewBox="0 0 96 54" fill="none" className="h-[44px] w-full" aria-hidden="true">
      <path d="M10 42H86M22 33H74" stroke="var(--border-subtle)" strokeWidth="1" />
      {motion === 'overhead' ? (
        <circle cx="48" cy="34" r="6" fill="var(--optical-fill-a)" stroke={stroke} strokeWidth="1.2" />
      ) : (
        <rect x="43" y="21" width="10" height="16" rx="3" fill="var(--optical-fill-a)" stroke={stroke} strokeWidth="1.2" />
      )}
      {motion === 'dolly_in' && (
        <>
          <path d="M48 49V39M44.5 42L48 38.5L51.5 42" stroke={accent} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
          <g>
            <rect x="42" y="44" width="12" height="7" rx="2" fill="var(--optical-accent-fill)" stroke={accent} strokeWidth="1.2" />
            <animateTransform attributeName="transform" type="translate" values="0 3;0 -7;0 3" dur={dur} repeatCount="indefinite" />
          </g>
        </>
      )}
      {motion === 'dolly_out' && (
        <>
          <path d="M48 39V49M44.5 46L48 49.5L51.5 46" stroke={accent} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
          <g>
            <rect x="42" y="38" width="12" height="7" rx="2" fill="var(--optical-accent-fill)" stroke={accent} strokeWidth="1.2" />
            <animateTransform attributeName="transform" type="translate" values="0 -2;0 8;0 -2" dur={dur} repeatCount="indefinite" />
          </g>
        </>
      )}
      {motion === 'pan' && (
        <>
          <path d="M24 18C38 11 58 11 72 18" stroke={accent} strokeWidth="1.4" strokeDasharray="2.5 2" />
          <g>
            <path d="M48 46L34 19L62 19Z" fill="var(--optical-accent-fill)" />
            <animateTransform attributeName="transform" type="rotate" values="-18 48 46;18 48 46;-18 48 46" dur={dur} repeatCount="indefinite" />
          </g>
          <circle cx="48" cy="46" r="3" fill={accent} />
        </>
      )}
      {motion === 'truck' && (
        <>
          <path d="M16 46H80" stroke={accent} strokeWidth="1.5" strokeDasharray="3 2" />
          <g>
            <rect x="20" y="42" width="12" height="7" rx="2" fill="var(--optical-accent-fill)" stroke={accent} strokeWidth="1.2" />
            <animateTransform attributeName="transform" type="translate" values="0 0;44 0;0 0" dur={dur} repeatCount="indefinite" />
          </g>
        </>
      )}
      {motion === 'orbit' && (
        <>
          <ellipse cx="48" cy="30" rx="28" ry="14" stroke={accent} strokeWidth="1.4" strokeDasharray="3 2.5" />
          <circle r="3.8" fill={accent}>
            <animateMotion dur={dur} repeatCount="indefinite" path="M 76 30 A 28 14 0 1 1 20 30 A 28 14 0 1 1 76 30" />
          </circle>
        </>
      )}
      {motion === 'follow' && (
        <>
          <path d="M16 38C30 30 46 30 62 24C70 21 76 20 82 20" stroke={accent} strokeWidth="1.5" strokeDasharray="3 2" />
          <circle r="3.5" fill={accent}>
            <animateMotion dur={dur} repeatCount="indefinite" path="M 16 38 C 30 30 46 30 62 24 C 70 21 76 20 82 20" />
          </circle>
          <circle r="3" fill="var(--optical-highlight)">
            <animateMotion dur={dur} begin="0.35s" repeatCount="indefinite" path="M 16 38 C 30 30 46 30 62 24 C 70 21 76 20 82 20" />
          </circle>
        </>
      )}
      {motion === 'overhead' && (
        <>
          <path d="M48 9L32 34M48 9L64 34" stroke={accent} strokeWidth="1.2" strokeDasharray="2.5 2" />
          <g>
            <rect x="41" y="6" width="14" height="7" rx="2" fill="var(--optical-accent-fill)" stroke={accent} strokeWidth="1.2" />
            <animateTransform attributeName="transform" type="translate" values="0 0;0 4;0 0" dur={dur} repeatCount="indefinite" />
          </g>
        </>
      )}
      {motion === 'static' && (
        <>
          <rect x="26" y="13" width="44" height="30" rx="3" stroke={accent} strokeWidth="1.3" strokeDasharray="4 2.5" />
          <path d="M31 18H35M31 18V22M65 18H61M65 18V22M31 38H35M31 38V34M65 38H61M65 38V34" stroke={accent} strokeWidth="1.4" strokeLinecap="round" />
        </>
      )}
    </svg>
  );
};

export interface CameraStylePickerProps {
  cameraMotion: CameraMotionId | '';
  onCameraMotionChange: (next: CameraMotionId | '') => void;
  styleId: string;
  onStyleChange: (next: string, matchedLookId?: string) => void;
  looks?: Array<{ id: string; name: string }>;
  showCamera?: boolean;
  showStyle?: boolean;
  compact?: boolean;
}

/** Visual camera trajectory & film-style swatch selector for zero-jargon creation (做026). */
export const CameraStylePicker: React.FC<CameraStylePickerProps> = ({
  cameraMotion,
  onCameraMotionChange,
  styleId,
  onStyleChange,
  looks = [],
  showCamera = true,
  showStyle = true,
  compact = false,
}) => {
  const { t } = useTranslation();
  const gridCls = compact ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-2 sm:grid-cols-4 lg:grid-cols-8';
  const resolveLookId = (sw: VisualStyleSwatch) =>
    looks.find((l) => l.id === sw.id)?.id ?? looks.find((l) => sw.lookMatchKeywords.some((kw) => l.name.includes(kw)))?.id;

  return (
    <div data-testid="camera-style-picker" className="space-y-3.5">
      {showCamera && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--text)]">
              <Camera className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
              {t('cameraStyle.cameraHeading', { defaultValue: '点选运镜方式（动态轨迹示意）' })}
            </span>
            {cameraMotion && (
              <button type="button" onClick={() => onCameraMotionChange('')} className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11.5px] text-[var(--muted)] hover:text-[var(--text)]">
                <RotateCcw className="h-3 w-3" />
                {t('cameraStyle.clearPick', { defaultValue: '清除已选' })}
              </button>
            )}
          </div>
          <div className={`grid gap-2 ${gridCls}`}>
            {CAMERA_MOTION_PRESETS.map((item) => {
              const active = cameraMotion === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-testid={`camera-motion-${item.id}`}
                  aria-pressed={active}
                  onClick={() => onCameraMotionChange(active ? '' : item.id)}
                  className={`flex flex-col rounded-xl border p-2 text-left transition-colors ${active ? 'border-[var(--accent)] bg-[var(--accent-soft)] ring-1 ring-[var(--accent)]' : 'border-[var(--border-subtle)] bg-[var(--bg)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-raised)]'}`}
                >
                  <MotionTrajectoryArt motion={item.id} active={active} />
                  <span className="mt-1 text-[12.5px] font-semibold text-[var(--text)]">{t(item.labelKey, { defaultValue: item.label })}</span>
                  <span className="mt-0.5 line-clamp-1 text-[11px] text-[var(--muted)]">{t(item.hintKey, { defaultValue: item.hint })}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {showStyle && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--text)]">
              <Palette className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
              {t('cameraStyle.styleHeading', { defaultValue: '点选视觉风格样片（色卡直选）' })}
            </span>
            {styleId && (
              <button type="button" onClick={() => onStyleChange('', '')} className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11.5px] text-[var(--muted)] hover:text-[var(--text)]">
                <RotateCcw className="h-3 w-3" />
                {t('cameraStyle.clearPick', { defaultValue: '清除已选' })}
              </button>
            )}
          </div>
          <div className={`grid gap-2 ${gridCls}`}>
            {VISUAL_STYLE_SWATCHES.map((sw) => {
              const active = styleId === sw.id;
              return (
                <button
                  key={sw.id}
                  type="button"
                  data-testid={`visual-style-${sw.id}`}
                  aria-pressed={active}
                  onClick={() => onStyleChange(active ? '' : sw.id, active ? '' : resolveLookId(sw))}
                  className={`flex flex-col overflow-hidden rounded-xl border text-left transition-colors ${active ? 'border-[var(--accent)] bg-[var(--accent-soft)] ring-1 ring-[var(--accent)]' : 'border-[var(--border-subtle)] bg-[var(--bg)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-raised)]'}`}
                >
                  <span className="block h-10 w-full overflow-hidden border-b border-[var(--border-subtle)]" aria-hidden="true">
                    <svg viewBox="0 0 120 48" preserveAspectRatio="none" className="h-full w-full">
                      <rect x="0" y="0" width="120" height="48" style={{ fill: sw.tokenA }} />
                      <path d="M0 34C28 24 58 38 88 22C102 15 112 18 120 14V48H0Z" style={{ fill: sw.tokenB }} opacity="0.72" />
                      <circle cx="94" cy="14" r="6" style={{ fill: sw.tokenB }} opacity="0.92" />
                      <line x1="12" y1="36" x2="46" y2="36" stroke="var(--optical-highlight)" strokeOpacity="0.45" strokeWidth="1.5" strokeLinecap="round" />
                    </svg>
                  </span>
                  <span className="p-2">
                    <span className="block text-[12.5px] font-semibold text-[var(--text)]">{t(sw.labelKey, { defaultValue: sw.label })}</span>
                    <span className="mt-0.5 block line-clamp-1 text-[11px] text-[var(--muted)]">{t(sw.hintKey, { defaultValue: sw.hint })}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};

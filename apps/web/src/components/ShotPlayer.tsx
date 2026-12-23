import React from 'react';

import { Frame } from './Frame';
import type { ShotItem } from '@/lib/types';

/** 播放镜头的真实画面：视频直接播，图片静态显示，没有就明说。 */
export const ShotPlayer: React.FC<{ shot?: ShotItem; autoPlay?: boolean; onEnded?: () => void; className?: string; empty?: string }> = ({ shot, autoPlay = false, onEnded, className = '', empty }) =>
  shot?.preview_url && shot.preview_mime?.startsWith('video/') ? (
    <video key={shot.preview_url} data-testid="shot-video" src={shot.preview_url} controls autoPlay={autoPlay} onEnded={onEnded} className={`bg-black object-contain ${className}`} />
  ) : (
    <Frame src={shot?.preview_url} alt={shot?.title ?? '画面'} empty={empty} className={`object-contain ${className}`} />
  );

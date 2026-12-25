/**
 * Native BroadcastChannel bridge for read-only multi-window / second-screen preview sync (A01-11).
 * Never duplicates project state; always binds to the single canonical `projectId`.
 */

export type PreviewSyncMessage =
  | {
      type: 'state';
      currentTime?: number;
      playing?: boolean;
      shotId?: string | null;
      assetId?: string | null;
      source?: 'editor' | 'workspace' | 'preview';
      ts?: number;
    }
  | {
      type: 'seek';
      currentTime: number;
      shotId?: string | null;
      source?: 'editor' | 'workspace' | 'preview';
      ts?: number;
    }
  | {
      type: 'play' | 'pause';
      currentTime?: number;
      shotId?: string | null;
      source?: 'editor' | 'workspace' | 'preview';
      ts?: number;
    }
  | {
      type: 'shot';
      shotId: string;
      assetId?: string | null;
      currentTime?: number;
      source?: 'editor' | 'workspace' | 'preview';
      ts?: number;
    }
  | {
      type: 'ping' | 'pong';
      source?: 'editor' | 'workspace' | 'preview';
      ts?: number;
    };

export interface PreviewChannelHandle {
  channelName: string;
  post: (message: PreviewSyncMessage) => void;
  subscribe: (listener: (message: PreviewSyncMessage) => void) => () => void;
  close: () => void;
}

export function previewChannelName(projectId: string): string {
  return `narralume-preview:${projectId}`;
}

export function openPreviewChannel(projectId: string): PreviewChannelHandle {
  const channelName = previewChannelName(projectId);
  const channel =
    typeof BroadcastChannel !== 'undefined' && projectId ? new BroadcastChannel(channelName) : null;
  const listeners = new Set<(message: PreviewSyncMessage) => void>();

  if (channel) {
    channel.onmessage = (event: MessageEvent<PreviewSyncMessage>) => {
      if (!event.data || typeof event.data !== 'object' || !('type' in event.data)) return;
      listeners.forEach((fn) => fn(event.data));
    };
  }

  return {
    channelName,
    post: (message) => {
      if (!channel) return;
      try {
        channel.postMessage({ ...message, ts: message.ts ?? Date.now() });
      } catch {
        // Channel may already be closed during window unload.
      }
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    close: () => {
      listeners.clear();
      if (channel) {
        channel.onmessage = null;
        channel.close();
      }
    },
  };
}

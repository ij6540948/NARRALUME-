import React, { Suspense, lazy, useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { HomePage } from './pages/HomePage';
import { applyThemeToDom, applyUiScaleToDom, useStudioStore } from './store/useStudioStore';

// Route-level code splitting for heavy studio editors (Three.js, Konva, React Flow, WaveSurfer) (A29-14)
const AssistedPage = lazy(() => import('./pages/AssistedPage').then((m) => ({ default: m.AssistedPage })));
const AutoProducePage = lazy(() => import('./pages/AutoProducePage').then((m) => ({ default: m.AutoProducePage })));
const GuidedPage = lazy(() => import('./pages/GuidedPage').then((m) => ({ default: m.GuidedPage })));
const ManualEditorPage = lazy(() => import('./pages/ManualEditorPage').then((m) => ({ default: m.ManualEditorPage })));
const MediaViralPage = lazy(() => import('./pages/MediaViralPage').then((m) => ({ default: m.MediaViralPage })));
const ProjectsPage = lazy(() => import('./pages/ProjectsPage').then((m) => ({ default: m.ProjectsPage })));
const SettingsComputePage = lazy(() => import('./pages/SettingsComputePage').then((m) => ({ default: m.SettingsComputePage })));
const StandalonePreviewPage = lazy(() => import('./pages/StandalonePreviewPage').then((m) => ({ default: m.StandalonePreviewPage })));
const StudioWallPage = lazy(() => import('./pages/StudioWallPage').then((m) => ({ default: m.StudioWallPage })));
const ViralRemakeZonePage = lazy(() => import('./pages/ViralRemakeZonePage').then((m) => ({ default: m.ViralRemakeZonePage })));

const queryClient = new QueryClient();

const RouteFallback: React.FC = () => (
  <div className="flex h-screen w-screen items-center justify-center bg-[var(--bg)] text-[13px] text-[var(--muted)]">
    正在载入叙光创作工作台…
  </div>
);

const AppBootstrap: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const bootstrap = useStudioStore((s) => s.bootstrap);
  const theme = useStudioStore((s) => s.theme);
  const uiScale = useStudioStore((s) => s.uiScale);

  useEffect(() => {
    applyThemeToDom(theme);
  }, [theme]);

  useEffect(() => {
    applyUiScaleToDom(uiScale);
    if (uiScale !== 'auto') return;
    const onResize = () => applyUiScaleToDom('auto');
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [uiScale]);

  useEffect(() => {
    bootstrap();
  }, [bootstrap]);

  useEffect(() => {
    const onPreloadError = () => {
      try {
        const key = 'narralume.chunk_reload_at';
        const prev = Number(window.sessionStorage.getItem(key) || '0');
        const now = Date.now();
        if (now - prev > 15_000) {
          window.sessionStorage.setItem(key, String(now));
          window.location.reload();
        }
      } catch {
        window.location.reload();
      }
    };
    window.addEventListener('vite:preloadError', onPreloadError);
    return () => window.removeEventListener('vite:preloadError', onPreloadError);
  }, []);

  return <>{children}</>;
};

export const App: React.FC = () => (
  <QueryClientProvider client={queryClient}>
    <BrowserRouter>
      <AppBootstrap>
        <Suspense fallback={<RouteFallback />}>
          <Routes>
            <Route path="/" element={<HomePage />} />
            <Route path="/guided" element={<GuidedPage />} />
            <Route path="/assisted" element={<AssistedPage />} />
            <Route path="/manual" element={<ManualEditorPage />} />
            <Route path="/auto" element={<AutoProducePage />} />
            <Route path="/projects" element={<ProjectsPage />} />
            <Route path="/projects/:projectId" element={<GuidedPage />} />
            <Route path="/projects/:projectId/guided" element={<GuidedPage />} />
            <Route path="/projects/:projectId/assisted" element={<AssistedPage />} />
            <Route path="/projects/:projectId/manual" element={<ManualEditorPage />} />
            <Route path="/projects/:projectId/auto" element={<AutoProducePage />} />
            <Route path="/media" element={<MediaViralPage />} />
            <Route path="/viral" element={<ViralRemakeZonePage />} />
            <Route path="/preview/:assetId" element={<StandalonePreviewPage />} />
            <Route path="/wall" element={<StudioWallPage />} />
            <Route path="/settings" element={<SettingsComputePage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </AppBootstrap>
    </BrowserRouter>
  </QueryClientProvider>
);

export default App;

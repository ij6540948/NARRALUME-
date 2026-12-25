import React, { Suspense, lazy, useEffect } from 'react';
import { ErrorBoundary, type FallbackProps } from 'react-error-boundary';
import { HotkeysProvider } from 'react-hotkeys-hook';
import { useTranslation } from 'react-i18next';
import { Toaster } from 'sonner';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';

import { Notice, ProjectRoute } from './components/ProjectRoute';
import { PublishModal } from './components/PublishModal';
import { Touchup } from './components/Touchup';
import { VoiceLayer } from './components/Voice';
import { queryClient } from './lib/queryClient';
import { AssistedPage } from './pages/AssistedPage';
import { AutoProducePage } from './pages/AutoProducePage';
import { GuidedPage } from './pages/GuidedPage';
import { HomePage } from './pages/HomePage';
import { ProjectsPage } from './pages/ProjectsPage';
import { applyThemeToDom, useStudioStore } from './store/useStudioStore';

// Code-split heavyweight pages to keep initial bundle responsive (A29-14).
const ManualEditorPage = lazy(() => import('./pages/ManualEditorPage').then((m) => ({ default: m.ManualEditorPage })));
const BoardPage = lazy(() => import('./pages/BoardPage').then((m) => ({ default: m.BoardPage })));
const MediaPage = lazy(() => import('./pages/MediaPage').then((m) => ({ default: m.MediaPage })));
const ViralStudioPage = lazy(() => import('./pages/ViralStudioPage').then((m) => ({ default: m.ViralStudioPage })));
const SettingsComputePage = lazy(() => import('./pages/SettingsComputePage').then((m) => ({ default: m.SettingsComputePage })));
const StudioPage = lazy(() => import('./pages/StudioPage').then((m) => ({ default: m.StudioPage })));
const FlowsPage = lazy(() => import('./pages/FlowsPage').then((m) => ({ default: m.FlowsPage })));
const FloorPage = lazy(() => import('./pages/FloorPage').then((m) => ({ default: m.FloorPage })));
const SoundPage = lazy(() => import('./pages/SoundPage').then((m) => ({ default: m.SoundPage })));
const PreviewWindowPage = lazy(() => import('./pages/PreviewWindowPage').then((m) => ({ default: m.PreviewWindowPage })));

const RouteFallback: React.FC = () => {
  const { t } = useTranslation();
  return (
    <div className="flex h-screen w-full items-center justify-center bg-[var(--bg)] text-[14px] text-[var(--muted)]">
      {t('common.loading')}
    </div>
  );
};

const AppBootstrap: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const bootstrap = useStudioStore((s) => s.bootstrap);
  const theme = useStudioStore((s) => s.theme);

  useEffect(() => {
    applyThemeToDom(theme);
  }, [theme]);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  return (
    <>
      {children}
      <Touchup />
      <PublishModal />
      <VoiceLayer />
      <Toaster theme={theme} position="bottom-right" offset={{ bottom: 92, right: 20 }} toastOptions={{ style: { background: 'var(--surface-raised)', border: '1px solid var(--border)', color: 'var(--text)', borderRadius: 14, fontSize: 13.5 }, actionButtonStyle: { background: 'var(--accent)', color: 'var(--on-accent)', borderRadius: 999 } }} />
    </>
  );
};

/** Isolate page-level crashes with recovery CTA while keeping controller data intact. */
const Broken: React.FC<FallbackProps> = ({ error, resetErrorBoundary }) => {
  const { t } = useTranslation();
  return (
    <Notice title={t('common.errorTitle')} text={`${t('common.errorBody')}${error instanceof Error ? error.message : ''}`}>
      <button type="button" onClick={resetErrorBoundary} className="btn-iris rounded-full px-5 py-2 text-[13.5px]">
        {t('common.retry')}
      </button>
    </Notice>
  );
};

const Safe: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <ErrorBoundary FallbackComponent={Broken} resetKeys={[useLocation().pathname]}>
    {children}
  </ErrorBoundary>
);

export const App: React.FC = () => (
  <QueryClientProvider client={queryClient}>
    <HotkeysProvider initiallyActiveScopes={['global', 'workspace']}>
      <BrowserRouter>
        <AppBootstrap>
          <Safe>
            <Suspense fallback={<RouteFallback />}>
              <Routes>
                <Route path="/" element={<HomePage />} />
                <Route path="/guided" element={<ProjectRoute mode="guided">{null}</ProjectRoute>} />
                <Route path="/assisted" element={<ProjectRoute mode="assisted">{null}</ProjectRoute>} />
                <Route path="/manual" element={<ProjectRoute mode="manual">{null}</ProjectRoute>} />
                <Route path="/auto" element={<ProjectRoute mode="auto">{null}</ProjectRoute>} />
                <Route path="/projects" element={<ProjectsPage />} />
                <Route path="/projects/:projectId/preview" element={<PreviewWindowPage />} />
                <Route path="/projects/:projectId" element={<ProjectRoute><GuidedPage /></ProjectRoute>} />
                <Route path="/projects/:projectId/guided" element={<ProjectRoute><GuidedPage /></ProjectRoute>} />
                <Route path="/projects/:projectId/assisted" element={<ProjectRoute><AssistedPage /></ProjectRoute>} />
                <Route path="/projects/:projectId/manual" element={<ProjectRoute><ManualEditorPage /></ProjectRoute>} />
                <Route path="/projects/:projectId/canvas" element={<ProjectRoute><BoardPage key="canvas" view="canvas" /></ProjectRoute>} />
                <Route path="/projects/:projectId/stage" element={<ProjectRoute><BoardPage key="stage" view="stage" /></ProjectRoute>} />
                <Route path="/projects/:projectId/sound" element={<ProjectRoute><SoundPage /></ProjectRoute>} />
                <Route path="/projects/:projectId/auto" element={<ProjectRoute><AutoProducePage /></ProjectRoute>} />
                <Route path="/viral" element={<ViralStudioPage />} />
                <Route path="/media" element={<MediaPage />} />
                <Route path="/studio" element={<StudioPage />} />
                <Route path="/floor" element={<FloorPage />} />
                <Route path="/flows" element={<FlowsPage />} />
                <Route path="/settings" element={<SettingsComputePage />} />
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </Suspense>
          </Safe>
        </AppBootstrap>
      </BrowserRouter>
    </HotkeysProvider>
  </QueryClientProvider>
);

export default App;

import React, { useEffect } from 'react';
import { ErrorBoundary, type FallbackProps } from 'react-error-boundary';
import { Toaster } from 'sonner';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { Notice, ProjectRoute } from './components/ProjectRoute';
import { AssistedPage } from './pages/AssistedPage';
import { AutoProducePage } from './pages/AutoProducePage';
import { BoardPage } from './pages/BoardPage';
import { VoiceLayer } from './components/Voice';
import { FloorPage } from './pages/FloorPage';
import { FlowsPage } from './pages/FlowsPage';
import { GuidedPage } from './pages/GuidedPage';
import { HomePage } from './pages/HomePage';
import { ManualEditorPage } from './pages/ManualEditorPage';
import { MediaPage } from './pages/MediaPage';
import { ProjectsPage } from './pages/ProjectsPage';
import { SettingsComputePage } from './pages/SettingsComputePage';
import { PublishModal } from './components/PublishModal';
import { Touchup } from './components/Touchup';
import { SoundPage } from './pages/SoundPage';
import { StudioPage } from './pages/StudioPage';
import { applyThemeToDom, useStudioStore } from './store/useStudioStore';

const queryClient = new QueryClient();

const AppBootstrap: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const bootstrap = useStudioStore((s) => s.bootstrap);
  const theme = useStudioStore((s) => s.theme);

  useEffect(() => {
    applyThemeToDom(theme);
  }, [theme]);

  useEffect(() => {
    bootstrap();
  }, [bootstrap]);

  return (
    <>
      {children}
      <Touchup />
      <PublishModal />
      <VoiceLayer />
      <Toaster theme={theme} position="bottom-right" offset={{ bottom: 92, right: 20 }} toastOptions={{ style: { background: 'var(--surface-raised)', border: '1px solid var(--border)', color: 'var(--text)', borderRadius: 14, fontSize: 13.5 }, actionButtonStyle: { background: 'var(--accent)', color: '#fff', borderRadius: 999 } }} />
    </>
  );
};

/** 哪一页出了错只影响那一页：说明情况，能重试，换到别的页就恢复。 */
const Broken: React.FC<FallbackProps> = ({ error, resetErrorBoundary }) => (
  <Notice title="这一页出了问题" text={`你的作品都还在主控里。${error instanceof Error ? error.message : ''}`}>
    <button type="button" onClick={resetErrorBoundary} className="btn-iris rounded-full px-5 py-2 text-[13.5px]">
      再试一次
    </button>
  </Notice>
);
const Safe: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <ErrorBoundary FallbackComponent={Broken} resetKeys={[useLocation().pathname]}>
    {children}
  </ErrorBoundary>
);

export const App: React.FC = () => (
  <QueryClientProvider client={queryClient}>
    <BrowserRouter>
      <AppBootstrap>
        <Safe>
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/guided" element={<ProjectRoute mode="guided">{null}</ProjectRoute>} />
          <Route path="/assisted" element={<ProjectRoute mode="assisted">{null}</ProjectRoute>} />
          <Route path="/manual" element={<ProjectRoute mode="manual">{null}</ProjectRoute>} />
          <Route path="/auto" element={<ProjectRoute mode="auto">{null}</ProjectRoute>} />
          <Route path="/projects" element={<ProjectsPage />} />
          <Route path="/projects/:projectId" element={<ProjectRoute><GuidedPage /></ProjectRoute>} />
          <Route path="/projects/:projectId/guided" element={<ProjectRoute><GuidedPage /></ProjectRoute>} />
          <Route path="/projects/:projectId/assisted" element={<ProjectRoute><AssistedPage /></ProjectRoute>} />
          <Route path="/projects/:projectId/manual" element={<ProjectRoute><ManualEditorPage /></ProjectRoute>} />
          <Route path="/projects/:projectId/canvas" element={<ProjectRoute><BoardPage key="canvas" view="canvas" /></ProjectRoute>} />
          <Route path="/projects/:projectId/stage" element={<ProjectRoute><BoardPage key="stage" view="stage" /></ProjectRoute>} />
          <Route path="/projects/:projectId/sound" element={<ProjectRoute><SoundPage /></ProjectRoute>} />
          <Route path="/projects/:projectId/auto" element={<ProjectRoute><AutoProducePage /></ProjectRoute>} />
          <Route path="/media" element={<MediaPage />} />
          <Route path="/studio" element={<StudioPage />} />
          <Route path="/floor" element={<FloorPage />} />
          <Route path="/flows" element={<FlowsPage />} />
          <Route path="/settings" element={<SettingsComputePage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        </Safe>
      </AppBootstrap>
    </BrowserRouter>
  </QueryClientProvider>
);

export default App;

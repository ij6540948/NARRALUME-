import React, { useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { AssistedPage } from './pages/AssistedPage';
import { AutoProducePage } from './pages/AutoProducePage';
import { GuidedPage } from './pages/GuidedPage';
import { HomePage } from './pages/HomePage';
import { ManualEditorPage } from './pages/ManualEditorPage';
import { MediaViralPage } from './pages/MediaViralPage';
import { ProjectsPage } from './pages/ProjectsPage';
import { SettingsComputePage } from './pages/SettingsComputePage';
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

  return <>{children}</>;
};

export const App: React.FC = () => (
  <QueryClientProvider client={queryClient}>
    <BrowserRouter>
      <AppBootstrap>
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
          <Route path="/settings" element={<SettingsComputePage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </AppBootstrap>
    </BrowserRouter>
  </QueryClientProvider>
);

export default App;

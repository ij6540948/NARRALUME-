import { QueryClient } from '@tanstack/react-query';

/** Shared TanStack Query client used by React components and store bridges. */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5_000,
      refetchOnWindowFocus: false,
      retry: 1,
    },
  },
});

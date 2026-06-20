import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ReactQueryDevtools } from '@tanstack/react-query-devtools';
import React from 'react';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: Infinity, 
      refetchOnWindowFocus: false,
      retry: 1,
    },
  },
});

let activeQueryClient = queryClient;

/** The client the app renders with, for code outside React. */
export const getActiveQueryClient = () => activeQueryClient;

/** Tests register the client they render with. */
export const setActiveQueryClient = (client: QueryClient) => {
  activeQueryClient = client;
};

interface QueryProviderProps {
  children: React.ReactNode;
}

export const QueryProvider: React.FC<QueryProviderProps> = ({ children }) => {
  return (
    <QueryClientProvider client={queryClient}>
      {children}
      <ReactQueryDevtools initialIsOpen={false} />
    </QueryClientProvider>
  );
};
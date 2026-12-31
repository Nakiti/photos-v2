import { QueryClient } from '@tanstack/react-query';

// Lives outside App.tsx so non-React code (e.g. the forced logout in apiClient)
// can drop cached server data.
export const queryClient = new QueryClient();

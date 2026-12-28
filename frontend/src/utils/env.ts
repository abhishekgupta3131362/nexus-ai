export const envConfig = {
  appName: import.meta.env.VITE_APP_NAME || 'NEXUS AI',
  apiBaseUrl: import.meta.env.VITE_API_BASE_URL || 'http://localhost:4000/api/v1',
  appEnv: import.meta.env.VITE_APP_ENV || 'development',
} as const;

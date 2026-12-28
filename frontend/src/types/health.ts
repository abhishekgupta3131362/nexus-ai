export type ServiceStatus = 'up' | 'down' | 'degraded' | 'unknown';

export interface DependencyHealth {
  status: ServiceStatus;
  latencyMs?: number;
}

export interface HealthResponse {
  status: 'ok' | 'degraded' | 'error';
  service: string;
  environment: string;
  timestamp: string;
  uptimeSeconds: number;
  dependencies: {
    database: DependencyHealth;
    redis: DependencyHealth;
    aiService: DependencyHealth;
  };
}

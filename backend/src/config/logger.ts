import pino from 'pino';
import { getEnv } from './env.js';

export function createLogger() {
  const env = getEnv();
  return pino({
    level: env.LOG_LEVEL,
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'password',
        'token',
        '*.password',
        '*.secret',
        '*.apiKey',
      ],
      censor: '[REDACTED]',
    },
    transport:
      env.NODE_ENV === 'development'
        ? {
            target: 'pino-pretty',
            options: { colorize: true, translateTime: 'SYS:standard' },
          }
        : undefined,
  });
}

export type Logger = ReturnType<typeof createLogger>;

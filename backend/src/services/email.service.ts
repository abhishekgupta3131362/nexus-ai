import type { Logger } from '../config/logger.js';
import { getEnv } from '../config/env.js';

export interface EmailProvider {
  sendVerificationEmail(to: string, name: string, token: string): Promise<void>;
  sendPasswordResetEmail(to: string, name: string, token: string): Promise<void>;
}

/**
 * Local development email provider abstraction.
 * In production, replace with SMTP / SES / SendGrid adapter implementing EmailProvider.
 */
export class ConsoleEmailProvider implements EmailProvider {
  constructor(private readonly logger: Logger) {}

  async sendVerificationEmail(to: string, name: string, token: string): Promise<void> {
    const env = getEnv();
    const verifyUrl = `${env.FRONTEND_URL.replace(/\/$/, '')}/verify-email?token=${encodeURIComponent(token)}`;
    this.logger.info(
      { recipient: to, name, emailType: 'verification', linkPreview: env.NODE_ENV === 'production' ? '[REDACTED]' : verifyUrl },
      'Verification email dispatched via local email provider',
    );
  }

  async sendPasswordResetEmail(to: string, name: string, token: string): Promise<void> {
    const env = getEnv();
    const resetUrl = `${env.FRONTEND_URL.replace(/\/$/, '')}/reset-password?token=${encodeURIComponent(token)}`;
    this.logger.info(
      { recipient: to, name, emailType: 'password_reset', linkPreview: env.NODE_ENV === 'production' ? '[REDACTED]' : resetUrl },
      'Password reset email dispatched via local email provider',
    );
  }
}

export class EmailService {
  constructor(private readonly provider: EmailProvider) {}

  async sendEmailVerification(to: string, name: string, rawToken: string): Promise<void> {
    await this.provider.sendVerificationEmail(to, name, rawToken);
  }

  async sendPasswordReset(to: string, name: string, rawToken: string): Promise<void> {
    await this.provider.sendPasswordResetEmail(to, name, rawToken);
  }
}

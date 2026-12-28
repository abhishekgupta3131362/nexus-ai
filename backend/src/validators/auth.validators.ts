import { z } from 'zod';

const strongPasswordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters long')
  .max(128, 'Password must not exceed 128 characters')
  .regex(/[A-Z]/, 'Password must contain at least one uppercase letter')
  .regex(/[a-z]/, 'Password must contain at least one lowercase letter')
  .regex(/[0-9]/, 'Password must contain at least one number');

export const registerSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(120),
  email: z.string().trim().email('Invalid email address').max(254),
  password: strongPasswordSchema,
  organizationName: z.string().trim().min(2).max(120).optional(),
});

export const loginSchema = z.object({
  email: z.string().trim().email('Invalid email address').max(254),
  password: z.string().min(1, 'Password is required').max(128),
});

export const verifyEmailSchema = z.object({
  token: z.string().trim().min(16, 'Invalid verification token').max(256),
});

export const resendVerificationSchema = z.object({
  email: z.string().trim().email('Invalid email address').max(254),
});

export const forgotPasswordSchema = z.object({
  email: z.string().trim().email('Invalid email address').max(254),
});

export const resetPasswordSchema = z.object({
  token: z.string().trim().min(16, 'Invalid reset token').max(256),
  newPassword: strongPasswordSchema,
});

export const refreshTokenBodySchema = z.object({
  refreshToken: z.string().trim().min(16).max(512).optional(),
});

export const createOrganizationSchema = z.object({
  name: z.string().trim().min(2, 'Organization name must be at least 2 characters').max(120),
});

export const updateOrganizationSchema = z.object({
  name: z.string().trim().min(2).max(120),
});

export const updateProfileSchema = z.object({
  name: z.string().trim().min(2).max(120),
});

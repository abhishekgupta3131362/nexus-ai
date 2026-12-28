import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { AuthLayout } from '@/layouts/AuthLayout';
import { extractApiError, verifyEmailToken } from '@/services/authService';

export function VerifyEmailPage() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const [status, setStatus] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');
  const [message, setMessage] = useState('');

  useEffect(() => {
    if (!token) {
      setStatus('error');
      setMessage('Verification token is missing from the URL.');
      return;
    }
    setStatus('loading');
    verifyEmailToken(token)
      .then((res) => {
        setStatus('success');
        setMessage(res.message);
      })
      .catch((err) => {
        setStatus('error');
        setMessage(extractApiError(err, 'Verification failed or token expired.'));
      });
  }, [token]);

  return (
    <AuthLayout title="Email verification" subtitle="Confirming your NEXUS AI account.">
      <div className="space-y-4">
        {status === 'loading' && <p className="text-sm text-slate-300">Verifying token…</p>}
        {status === 'success' && (
          <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-200">
            {message}
          </div>
        )}
        {status === 'error' && (
          <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
            {message}
          </div>
        )}
        <Link
          to="/login"
          className="block w-full rounded-lg bg-brand-600 py-2.5 text-center text-sm font-semibold text-white hover:bg-brand-500"
        >
          Go to sign in
        </Link>
      </div>
    </AuthLayout>
  );
}

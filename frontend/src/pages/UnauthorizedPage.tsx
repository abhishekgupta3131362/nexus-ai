import { ShieldAlert } from 'lucide-react';
import { Link } from 'react-router-dom';

export function UnauthorizedPage() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-950 p-4">
      <div className="max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-8 text-center space-y-4">
        <ShieldAlert className="mx-auto h-10 w-10 text-amber-400" />
        <h1 className="text-xl font-bold text-white">Access Denied</h1>
        <p className="text-sm text-slate-400">
          You do not have the required organization role or permission to view this resource.
        </p>
        <Link
          to="/"
          className="inline-block rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-500"
        >
          Return to Dashboard
        </Link>
      </div>
    </div>
  );
}

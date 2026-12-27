import React, { useState } from 'react';
import { Lock, ShieldCheck } from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../../db/dexieDb';
import { useTranslation } from '../../i18n/useTranslation';
import { authenticateUser } from '../../services/authService';
import { useAppStore } from '../../store/useAppStore';

export const LockScreenModal: React.FC = () => {
  const { t, locale } = useTranslation();
  const isLocked = useAppStore((s) => s.isLocked);
  const setSession = useAppStore((s) => s.setSession);
  const storeProfile = useAppStore((s) => s.storeProfile);
  const users = useLiveQuery(() => db.users.filter((u) => u.isActive).toArray(), []) || [];

  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  if (!isLocked) return null;

  const storeTitle =
    locale === 'ar'
      ? storeProfile?.nameAr || storeProfile?.name || 'سوبرماركت OS'
      : locale === 'fr'
      ? storeProfile?.nameFr || storeProfile?.name || 'SUPERMARKET OS'
      : storeProfile?.name || 'SUPERMARKET OS';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const session = await authenticateUser(username, password);
      setSession(session);
      setPassword('');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/85 backdrop-blur-sm p-4">
      <div className="w-full max-w-md rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 space-y-5">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-lg bg-theme-primary-soft text-theme-primary flex items-center justify-center">
            <Lock className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-lg font-bold text-slate-900 dark:text-white">{storeTitle}</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">{t('lockScreen')}</p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              {t('username')}
            </label>
            <select
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            >
              {users.map((u) => (
                <option key={u.id} value={u.username}>
                  {u.fullName} ({u.username})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              {t('password')}
            </label>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              autoFocus
              required
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            />
          </div>

          {error && (
            <p className="text-xs text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 rounded-lg p-2.5">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full rounded-lg btn-theme-primary py-2.5 text-sm font-semibold text-white disabled:opacity-50"
          >
            {loading ? t('loading') : t('signIn')}
          </button>
        </form>

        <div className="rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-3 text-xs text-slate-600 dark:text-slate-400 space-y-1">
          <div className="flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-200">
            <ShieldCheck className="w-4 h-4 text-theme-primary" />
            <span>
              {locale === 'ar'
                ? 'حسابات الدخول الافتراضية (مشفر PBKDF2)'
                : locale === 'fr'
                ? 'Comptes locaux par défaut (PBKDF2)'
                : 'Default Local Accounts (PBKDF2 Verified)'}
            </span>
          </div>
          <div className="font-mono-tabular">admin / admin123 · cashier / 1234</div>
        </div>
      </div>
    </div>
  );
};

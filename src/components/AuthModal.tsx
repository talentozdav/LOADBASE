import { useEffect, useState } from 'react';
import { Lock, Shield, X } from 'lucide-react';
import type { CountryInfo, PublicUserProfile } from '../types/logistics.ts';
import { apiRequest, setAuthToken } from '../lib/api.ts';
import { BrandLogo } from './BrandLogo.tsx';

interface AuthModalProps {
  open: boolean;
  initialMode?: 'login' | 'register_individual' | 'register_business' | 'admin_setup';
  countries: CountryInfo[];
  onClose: () => void;
  onAuthenticated: (user: PublicUserProfile) => void;
}

export function AuthModal({
  open,
  initialMode = 'login',
  countries,
  onClose,
  onAuthenticated,
}: AuthModalProps) {
  const [tab, setTab] = useState<'login' | 'register' | 'admin' | 'reset'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [accountType, setAccountType] = useState<'individual' | 'business'>('individual');
  const [companyName, setCompanyName] = useState('');
  const [country, setCountry] = useState('DE');
  const [passcode, setPasscode] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [newResetPassword, setNewResetPassword] = useState('');
  const [resetRequested, setResetRequested] = useState(false);
  const [resetMessage, setResetMessage] = useState<string | null>(null);
  const [adminStatus, setAdminStatus] = useState<{
    adminClaimed: boolean;
    envPasscodeActive: boolean;
    bootstrapConfigured?: boolean;
    demoAccountsEnabled?: boolean;
  }>({
    adminClaimed: false,
    envPasscodeActive: false,
    bootstrapConfigured: true,
    demoAccountsEnabled: true,
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setResetMessage(null);
    if (initialMode === 'register_business') {
      setTab('register');
      setAccountType('business');
    } else if (initialMode === 'register_individual') {
      setTab('register');
      setAccountType('individual');
    } else if (initialMode === 'admin_setup') {
      setTab('admin');
    } else {
      setTab('login');
    }
    apiRequest<{
      adminClaimed: boolean;
      envPasscodeActive: boolean;
      bootstrapConfigured?: boolean;
      demoAccountsEnabled?: boolean;
    }>('/api/auth/admin-status')
      .then(setAdminStatus)
      .catch(() => {});
  }, [open, initialMode]);

  if (!open) return null;

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ token: string; user: PublicUserProfile }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      setAuthToken(res.token);
      onAuthenticated(res.user);
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Sign-in failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ token: string; user: PublicUserProfile }>('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          email,
          password,
          fullName,
          accountType,
          companyName,
          country,
        }),
      });
      setAuthToken(res.token);
      onAuthenticated(res.user);
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Registration failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleClaimAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ token: string; user: PublicUserProfile }>('/api/auth/claim-admin', {
        method: 'POST',
        body: JSON.stringify({ email, password, fullName, passcode }),
      });
      setAuthToken(res.token);
      onAuthenticated(res.user);
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Administrator setup failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleDemoLogin = async (mode: 'individual' | 'business') => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ token: string; user: PublicUserProfile }>('/api/auth/demo-customer', {
        method: 'POST',
        body: JSON.stringify({ mode }),
      });
      setAuthToken(res.token);
      onAuthenticated(res.user);
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Demo sign-in unavailable.');
    } finally {
      setLoading(false);
    }
  };

  const handleRequestReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    setResetMessage(null);
    try {
      const res = await apiRequest<{ message: string }>('/api/auth/password-reset/request', {
        method: 'POST',
        body: JSON.stringify({ email }),
      });
      setResetRequested(true);
      setResetMessage(res.message);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to request password reset.');
    } finally {
      setLoading(false);
    }
  };

  const handleConfirmReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ message: string }>('/api/auth/password-reset/confirm', {
        method: 'POST',
        body: JSON.stringify({ token: resetToken, newPassword: newResetPassword }),
      });
      setResetMessage(res.message);
      setResetRequested(false);
      setResetToken('');
      setNewResetPassword('');
      setTab('login');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Password reset confirmation failed.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="auth-modal-title"
        className="w-full max-w-md bg-white border border-slate-200 rounded-lg shadow-xl overflow-hidden"
      >
        <div className="px-6 py-4 bg-[#0B1F3A] text-white flex items-center justify-between">
          <div className="flex items-center gap-3">
            <BrandLogo size={28} variant="dark" />
            <div>
              <h2 id="auth-modal-title" className="text-base font-display font-bold">
                NINECARGO Account Access
              </h2>
              <p className="text-xs text-slate-300">Delivering Beyond Borders. · ninecargo.com</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-1.5 text-slate-300 hover:text-white rounded cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Mode Tabs */}
        <div className="grid grid-cols-3 border-b border-slate-200 bg-slate-50 text-xs font-semibold">
          <button
            type="button"
            onClick={() => {
              setTab('login');
              setError(null);
            }}
            className={`py-3 cursor-pointer ${
              tab === 'login' ? 'bg-white text-[#0B1F3A] border-b-2 border-[#0B1F3A]' : 'text-slate-500'
            }`}
          >
            Sign In
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('register');
              setError(null);
            }}
            className={`py-3 cursor-pointer ${
              tab === 'register' ? 'bg-white text-[#0B1F3A] border-b-2 border-[#0B1F3A]' : 'text-slate-500'
            }`}
          >
            Create Account
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('admin');
              setError(null);
            }}
            className={`py-3 cursor-pointer ${
              tab === 'admin' ? 'bg-white text-[#0B1F3A] border-b-2 border-[#0B1F3A]' : 'text-slate-500'
            }`}
          >
            Admin Setup
          </button>
        </div>

        <div className="p-6 space-y-5">
          {error && (
            <div className="p-3 bg-red-50 border border-red-200 rounded text-xs text-red-800">
              {error}
            </div>
          )}

          {resetMessage && (
            <div className="p-3 bg-emerald-50 border border-emerald-200 rounded text-xs text-emerald-900">
              {resetMessage}
            </div>
          )}

          {tab === 'login' && (
            <>
              <form onSubmit={handleLogin} className="space-y-4">
                <div>
                  <label htmlFor="login-email" className="block text-xs font-medium text-slate-700 mb-1">
                    Email Address
                  </label>
                  <input
                    id="login-email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label htmlFor="login-pw" className="block text-xs font-medium text-slate-700">
                      Password
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setTab('reset');
                        setError(null);
                      }}
                      className="text-xs font-medium text-[#1D4ED8] hover:underline cursor-pointer"
                    >
                      Forgot password?
                    </button>
                  </div>
                  <input
                    id="login-pw"
                    type="password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                  />
                </div>
                <button
                  type="submit"
                  disabled={loading}
                  className="w-full h-10 text-sm font-semibold text-white bg-[#0B1F3A] hover:bg-[#102A43] rounded-md cursor-pointer disabled:opacity-60"
                >
                  {loading ? 'Signing in...' : 'Sign In'}
                </button>
              </form>

              {adminStatus.demoAccountsEnabled !== false && (
                <div className="pt-4 border-t border-slate-200 space-y-2">
                  <p className="text-xs font-medium text-slate-500">
                    Preview Customer Portal with Demonstration Accounts:
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => handleDemoLogin('individual')}
                      className="py-2 px-3 text-xs font-medium border border-slate-300 rounded-md hover:bg-slate-50 text-slate-800 cursor-pointer"
                    >
                      Demo Individual
                    </button>
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => handleDemoLogin('business')}
                      className="py-2 px-3 text-xs font-medium border border-slate-300 rounded-md hover:bg-slate-50 text-slate-800 cursor-pointer"
                    >
                      Demo Business (14% Off)
                    </button>
                  </div>
                </div>
              )}
            </>
          )}

          {tab === 'reset' && (
            <div className="space-y-4">
              <form onSubmit={handleRequestReset} className="space-y-3">
                <p className="text-xs text-slate-600">
                  Enter your account email to request a time-limited password reset token.
                </p>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="Account email"
                  className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                />
                <button
                  type="submit"
                  disabled={loading}
                  className="w-full h-10 text-sm font-semibold text-white bg-[#0B1F3A] hover:bg-[#102A43] rounded-md cursor-pointer"
                >
                  {loading ? 'Sending...' : 'Request Reset Token'}
                </button>
              </form>

              {resetRequested && (
                <form onSubmit={handleConfirmReset} className="pt-3 border-t border-slate-200 space-y-3">
                  <input
                    type="text"
                    required
                    value={resetToken}
                    onChange={(e) => setResetToken(e.target.value)}
                    placeholder="Paste reset token"
                    className="w-full h-10 px-3 text-sm font-mono border border-slate-300 rounded-md"
                  />
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={newResetPassword}
                    onChange={(e) => setNewResetPassword(e.target.value)}
                    placeholder="New password (8+ chars)"
                    className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                  />
                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full h-10 text-sm font-semibold text-white bg-[#EA580C] hover:bg-[#C2410C] rounded-md cursor-pointer"
                  >
                    Set New Password
                  </button>
                </form>
              )}

              <button
                type="button"
                onClick={() => setTab('login')}
                className="text-xs text-slate-600 hover:underline cursor-pointer"
              >
                ← Back to Sign In
              </button>
            </div>
          )}

          {tab === 'register' && (
            <form onSubmit={handleRegister} className="space-y-3.5">
              <div className="grid grid-cols-2 gap-2 p-1 bg-slate-100 rounded-md text-xs font-medium">
                <button
                  type="button"
                  onClick={() => setAccountType('individual')}
                  className={`py-1.5 rounded cursor-pointer ${
                    accountType === 'individual' ? 'bg-white text-[#0B1F3A] shadow-xs' : 'text-slate-600'
                  }`}
                >
                  Individual Shipper
                </button>
                <button
                  type="button"
                  onClick={() => setAccountType('business')}
                  className={`py-1.5 rounded cursor-pointer ${
                    accountType === 'business' ? 'bg-white text-[#0B1F3A] shadow-xs' : 'text-slate-600'
                  }`}
                >
                  Business Account
                </button>
              </div>

              <div>
                <label htmlFor="reg-name" className="block text-xs font-medium text-slate-700 mb-1">
                  Full Name
                </label>
                <input
                  id="reg-name"
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                />
              </div>

              {accountType === 'business' && (
                <div>
                  <label htmlFor="reg-comp" className="block text-xs font-medium text-slate-700 mb-1">
                    Company / Legal Entity Name
                  </label>
                  <input
                    id="reg-comp"
                    type="text"
                    required
                    value={companyName}
                    onChange={(e) => setCompanyName(e.target.value)}
                    className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                  />
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="reg-email" className="block text-xs font-medium text-slate-700 mb-1">
                    Email
                  </label>
                  <input
                    id="reg-email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <label htmlFor="reg-country" className="block text-xs font-medium text-slate-700 mb-1">
                    Primary Country
                  </label>
                  <select
                    id="reg-country"
                    value={country}
                    onChange={(e) => setCountry(e.target.value)}
                    className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md bg-white"
                  >
                    {countries.map((c) => (
                      <option key={c.code} value={c.code}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label htmlFor="reg-pw" className="block text-xs font-medium text-slate-700 mb-1">
                  Password (min. 8 characters)
                </label>
                <input
                  id="reg-pw"
                  type="password"
                  required
                  minLength={8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                />
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full h-10 text-sm font-semibold text-white bg-[#EA580C] hover:bg-[#C2410C] rounded-md cursor-pointer disabled:opacity-60"
              >
                {loading ? 'Creating Account...' : 'Create Account'}
              </button>
            </form>
          )}

          {tab === 'admin' && (
            <div className="space-y-4">
              {adminStatus.adminClaimed ? (
                <div className="p-4 bg-slate-50 border border-slate-200 rounded-md text-xs text-slate-700 space-y-2">
                  <div className="flex items-center gap-2 font-semibold text-[#0B1F3A]">
                    <Lock className="w-4 h-4" />
                    <span>Super Admin Already Claimed</span>
                  </div>
                  <p>
                    An administrator account has already been initialized for this workspace. Use the Sign In tab with your administrator credentials.
                  </p>
                </div>
              ) : (
                <form onSubmit={handleClaimAdmin} className="space-y-3.5">
                  <div className="p-3 bg-slate-50 border border-slate-200 rounded text-xs text-slate-700 flex items-start gap-2">
                    <Shield className="w-4 h-4 text-[#1D4ED8] shrink-0 mt-0.5" />
                    <span>
                      {adminStatus.envPasscodeActive
                        ? 'Enter your configured ADMIN_BOOTSTRAP_PASSCODE to initialize Super Admin access.'
                        : 'Enter the one-time bootstrap setup token from the server startup log (or configure ADMIN_BOOTSTRAP_PASSCODE) to claim Super Admin access.'}
                    </span>
                  </div>

                  <div>
                    <label htmlFor="adm-name" className="block text-xs font-medium text-slate-700 mb-1">
                      Administrator Name
                    </label>
                    <input
                      id="adm-name"
                      type="text"
                      required
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="Operations Director"
                      className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                    />
                  </div>
                  <div>
                    <label htmlFor="adm-email" className="block text-xs font-medium text-slate-700 mb-1">
                      Administrator Email
                    </label>
                    <input
                      id="adm-email"
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                    />
                  </div>
                  <div>
                    <label htmlFor="adm-pw" className="block text-xs font-medium text-slate-700 mb-1">
                      Choose Password (min. 10 chars)
                    </label>
                    <input
                      id="adm-pw"
                      type="password"
                      required
                      minLength={10}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                    />
                  </div>
                  <div>
                    <label htmlFor="adm-code" className="block text-xs font-medium text-slate-700 mb-1">
                      Bootstrap Passcode / One-Time Setup Token
                    </label>
                    <input
                      id="adm-code"
                      type="password"
                      required
                      value={passcode}
                      onChange={(e) => setPasscode(e.target.value)}
                      className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full h-10 text-sm font-semibold text-white bg-[#0B1F3A] hover:bg-[#102A43] rounded-md cursor-pointer disabled:opacity-60"
                  >
                    {loading ? 'Provisioning Admin...' : 'Initialize Super Admin'}
                  </button>
                </form>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

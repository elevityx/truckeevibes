'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  adminAal,
  adminHasUserSession,
  adminUserId,
  adminSignOut,
  adminVerifiedTotp,
  adminWhoami,
  toDataError,
  userMessage,
} from '@/lib/data';
import { supabaseConfigured } from '@/config/public-env';
import { cancelAdminRecovery, startAdminRecovery, type RecoveryStart } from '@/lib/data/adminRecovery';
import { resolveScreen, type AdminScreen } from './gate';
import { LoginScreen, MfaScreen, NotAdminScreen, RecoveryScreen, SetupScreen, SignUpScreen } from './AuthScreens';
import Console from './Console';
import './admin-legacy.css';
import './admin.css';

/** The screen is decided on mount and after every auth action. UI convenience only: the database enforces access. */
export default function AdminApp() {
  const [screen, setScreen] = useState<AdminScreen | 'loading' | 'error'>('loading');
  const [factorId, setFactorId] = useState('');
  const [error, setError] = useState('');
  /** Notice on the login screen (after a password reset). */
  const [notice, setNotice] = useState('');
  const [userId, setUserId] = useState<string | null>(null);
  const [recovery, setRecovery] = useState<RecoveryStart | null>(null);
  const [recoveryVerified, setRecoveryVerified] = useState(false);
  const recoveryStart = useRef<Promise<RecoveryStart> | null>(null);

  const decide = useCallback(async () => {
    if (!supabaseConfigured()) {
      setError('This site is not connected to a database.');
      return setScreen('error');
    }
    try {
      const r = await resolveScreen(
        {
          hasUserSession: adminHasUserSession,
          aal: adminAal,
          verifiedTotp: adminVerifiedTotp,
          whoami: adminWhoami,
          userId: adminUserId,
          signOut: adminSignOut,
        },
        window.location.search,
      );
      setFactorId(r.factorId);
      setUserId(r.userId);
      if (r.notice) setNotice(r.notice);
      if (new URLSearchParams(window.location.search).get('confirmed') === '1') window.history.replaceState(null, '', '/admin/');
      setScreen(r.screen);
    } catch (e) {
      setError(userMessage(toDataError(e)));
      setScreen('error');
    }
  }, []);

  useEffect(() => {
    let active = true;
    if (!supabaseConfigured()) {
      void Promise.resolve().then(() => { if (active) void decide(); });
    } else {
      recoveryStart.current ??= startAdminRecovery(window.location, (url) => window.history.replaceState(null, '', url));
      void recoveryStart.current.then((result) => {
        if (!active) return;
        if (result.kind === 'none') void decide();
        else {
          setRecovery(result);
          setScreen(result.kind === 'ready' ? 'recovery' : 'recovery_error');
        }
      });
    }
    return () => { active = false; };
  }, [decide]);

  const recovered = useCallback(async () => {
    window.history.replaceState(null, '', '/admin/');
    const hadFactor = recovery?.kind === 'ready' && recovery.factorId !== null;
    setRecovery(null);
    setRecoveryVerified(false);
    setNotice(hadFactor
      ? 'Password changed. Sign in with your new password and your authenticator code.'
      : 'Password changed. Sign in with your new password.');
    setScreen('login');
  }, [recovery]);

  const leaveRecovery = useCallback(async () => {
    await cancelAdminRecovery().catch(() => {});
    window.history.replaceState(null, '', '/admin/');
    setRecovery(null);
    setRecoveryVerified(false);
    setScreen('loading');
    await decide();
  }, [decide]);

  const signOut = useCallback(async () => {
    try {
      await adminSignOut();
    } catch {
      /* fall through to re-deciding */
    }
    await decide();
  }, [decide]);

  switch (screen) {
    case 'loading':
      return <div className="adm"><div className="login"><p className="fine">Loading…</p></div></div>;
    case 'error':
      return (
        <div className="adm">
          <div className="login">
            <div className="login-card">
              <p className="err" role="alert">{error}</p>
              <button className="btn ghost" type="button" onClick={() => { setScreen('loading'); void decide(); }}>Try again</button>
            </div>
          </div>
        </div>
      );
    case 'login':
      return <div className="adm"><LoginScreen onDone={decide} notice={notice} onSignUp={() => setScreen('signup')} /></div>;
    case 'signup':
      return <div className="adm"><SignUpScreen onBack={() => setScreen('login')} /></div>;
    case 'mfa':
      return <div className="adm"><MfaScreen factorId={factorId} onDone={decide} onSignOut={signOut} /></div>;
    case 'setup':
      return <div className="adm"><SetupScreen onDone={decide} onSignOut={signOut} /></div>;
    case 'recovery':
      return recovery?.kind === 'ready' ? (
        <div className="adm">
          <RecoveryScreen
            email={recovery.email}
            factorId={recovery.factorId}
            verified={recoveryVerified}
            onVerified={() => setRecoveryVerified(true)}
            onDone={() => void recovered()}
            onCancel={() => void leaveRecovery()}
          />
        </div>
      ) : null;
    case 'recovery_error':
      return (
        <div className="adm">
          <div className="login">
            <div className="login-card">
              <h2 className="disp">Reset link unavailable</h2>
              <p className="err" role="alert">{recovery?.kind === 'invalid' ? recovery.message : 'This reset link is unavailable.'}</p>
              <button className="btn ghost" type="button" onClick={() => void leaveRecovery()}>Back to sign in</button>
            </div>
          </div>
        </div>
      );
    case 'not_admin':
      return <div className="adm"><NotAdminScreen userId={userId} onSignOut={signOut} /></div>;
    case 'console':
      return <Console onForbidden={decide} onSignOut={signOut} />;
  }
}

'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import {
  adminAal,
  adminAccessToken,
  adminHasUserSession,
  adminSignOut,
  adminTokenClaims,
  adminVerifiedTotp,
  adminWhoamiFor,
  adminUserId,
  onAdminAuthChange,
  toDataError,
  userMessage,
  type AdminSessionClaims,
} from '@/lib/data';
import { supabaseConfigured } from '@/config/public-env';
import { cancelAdminRecovery, startAdminRecovery, type RecoveryStart } from '@/lib/data/adminRecovery';
import { consumeConfirmationOnce, CONFIRMED_NOTICE, releaseConfirmationReserve, reserveConfirmationForFollowUp, resolveScreen, type AdminScreen } from './gate';
import { LoginScreen, MfaScreen, NotAdminScreen, RecoveryScreen, SetupScreen, SignUpScreen } from './AuthScreens';
import Console from './Console';
import './admin-legacy.css';
import './admin.css';

/** The screen is decided on mount and after every auth action. UI convenience only: the database enforces access. */
export default function AdminApp() {
  const [screen, setScreen] = useState<AdminScreen | 'loading' | 'error'>('loading');
  const [factorId, setFactorId] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [userId, setUserId] = useState<string | null>(null);
  const [recovery, setRecovery] = useState<RecoveryStart | null>(null);
  const [recoveryVerified, setRecoveryVerified] = useState(false);
  const [quietNonce, setQuietNonce] = useState(0);
  const [quietPass, setQuietPass] = useState(0);
  const [quietPending, setQuietPending] = useState(false);
  const recoveryStart = useRef<Promise<RecoveryStart> | null>(null);

  const gen = useRef(0);
  const pending = useRef(0);
  const scheduled = useRef(0);
  const consoleOn = useRef(false);
  const gatedOn = useRef<AdminSessionClaims | null>(null);
  const quietDeadline = useRef<number | null>(null);
  const quietTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const aborts = useRef(new Map<number, AbortController>());
  const runRef = useRef<(g: number, expectedToken?: string) => Promise<void>>(async () => {});
  const screenRef = useRef(screen);
  useEffect(() => {
    screenRef.current = screen;
  });

  const signalFor = useCallback((g: number) => {
    const ac = new AbortController();
    aborts.current.set(g, ac);
    return ac.signal;
  }, []);

  const clearQuietTimer = useCallback(() => {
    if (quietTimer.current != null) {
      clearTimeout(quietTimer.current);
      timers.current.delete(quietTimer.current);
      quietTimer.current = null;
    }
  }, []);

  const trackTimeout = useCallback((fn: () => void, ms: number) => {
    const id = setTimeout(() => {
      timers.current.delete(id);
      fn();
    }, ms);
    timers.current.add(id);
    return id;
  }, []);

  const dropQuiet = useCallback(() => {
    quietDeadline.current = null;
    clearQuietTimer();
    setQuietPending(false);
  }, [clearQuietTimer]);

  const quietDeadlineExpired = useCallback(() => quietDeadline.current != null && Date.now() > quietDeadline.current, []);

  const invalidate = useCallback(() => {
    gen.current++;
    consoleOn.current = false;
    gatedOn.current = null;
    quietDeadline.current = null;
    clearQuietTimer();
    for (const ac of aborts.current.values()) ac.abort();
    aborts.current.clear();
    flushSync(() => {
      setQuietPending(false);
      setScreen('loading');
    });
  }, [clearQuietTimer]);

  const scheduleRun = useCallback((g: number, expectedToken?: string) => {
    scheduled.current++;
    trackTimeout(() => {
      scheduled.current = Math.max(0, scheduled.current - 1);
      if (g !== gen.current) return;
      void runRef.current(g, expectedToken);
    }, 0);
  }, [trackTimeout]);

  const clearAndScheduleFresh = useCallback(() => {
    invalidate();
    scheduleRun(gen.current);
  }, [invalidate, scheduleRun]);

  const armQuietDeadline = useCallback(() => {
    if (quietDeadline.current != null) return;
    quietDeadline.current = Date.now() + 5000;
    clearQuietTimer();
    quietTimer.current = trackTimeout(() => {
      quietTimer.current = null;
      if (quietDeadline.current == null || Date.now() < quietDeadline.current) return;
      clearAndScheduleFresh();
    }, 5000);
  }, [clearQuietTimer, trackTimeout, clearAndScheduleFresh]);

  const finishQuietCheck = useCallback((g: number) => {
    if (g === gen.current) {
      quietDeadline.current = null;
      clearQuietTimer();
      setQuietPending(false);
    }
  }, [clearQuietTimer]);

  const failClosed = useCallback((g: number) => {
    if (g !== gen.current) return;
    dropQuiet();
    consoleOn.current = false;
    gatedOn.current = null;
    setScreen('not_admin');
    setUserId(null);
  }, [dropQuiet]);

  const run = useCallback(async (g: number, expectedToken?: string): Promise<void> => {
    if (g !== gen.current) return;
    pending.current++;
    try {
      if (!supabaseConfigured()) {
        if (g === gen.current) {
          consoleOn.current = false;
          setError('This site is not connected to a database.');
          setScreen('error');
        }
        return;
      }
      const search = window.location.search;
      if (await consumeConfirmationOnce(search, g, () => gen.current, {
        signOut: adminSignOut,
        stripConfirmedUrl: () => window.history.replaceState(null, '', '/admin/'),
        onNotice: () => setNotice(CONFIRMED_NOTICE),
      })) {
        if (g !== gen.current) return;
        dropQuiet();
        consoleOn.current = false;
        gatedOn.current = null;
        setFactorId('');
        setUserId(null);
        setScreen('login');
        return;
      }
      if (g !== gen.current) return;
      const token = await adminAccessToken();
      if (g !== gen.current) return;
      if (expectedToken !== undefined && expectedToken !== token) {
        clearAndScheduleFresh();
        return;
      }
      const whoami = () => (token ? adminWhoamiFor(token, signalFor(g)) : Promise.resolve(false));
      const r = await resolveScreen({
        hasUserSession: adminHasUserSession,
        aal: adminAal,
        verifiedTotp: adminVerifiedTotp,
        whoami,
        userId: adminUserId,
        signOut: adminSignOut,
      }, search);
      if (g !== gen.current) return;
      if (quietDeadlineExpired()) {
        clearAndScheduleFresh();
        return;
      }
      const claims = adminTokenClaims(token);
      if (r.screen === 'console') {
        const current = await adminAccessToken();
        if (g !== gen.current) return;
        if (current !== token) {
          clearAndScheduleFresh();
          return;
        }
        if (!claims || quietDeadlineExpired()) {
          failClosed(g);
          return;
        }
      }
      const wasConsole = consoleOn.current;
      consoleOn.current = r.screen === 'console';
      gatedOn.current = consoleOn.current ? claims : null;
      finishQuietCheck(g);
      const applyScreen = () => {
        setFactorId(r.factorId);
        setUserId(r.userId);
        if (r.notice) setNotice(r.notice);
        setScreen(r.screen);
      };
      if (wasConsole && r.screen === 'console') setQuietPass((n) => n + 1);
      if (wasConsole && r.screen !== 'console') flushSync(applyScreen);
      else applyScreen();
      if (r.screen === 'not_admin' && r.userId === null) {
        void adminUserId().then((uid) => {
          if (g === gen.current) setUserId(uid);
        }).catch(() => {});
      }
    } catch (e) {
      if (g !== gen.current) return;
      const wasConsole = consoleOn.current;
      dropQuiet();
      consoleOn.current = false;
      gatedOn.current = null;
      const apply = () => {
        setError(userMessage(toDataError(e)));
        setScreen('error');
      };
      if (wasConsole) flushSync(apply);
      else apply();
    } finally {
      pending.current--;
      aborts.current.delete(g);
    }
  }, [signalFor, quietDeadlineExpired, failClosed, clearAndScheduleFresh, finishQuietCheck, dropQuiet]);

  useEffect(() => {
    runRef.current = run;
  }, [run]);

  const decide = useCallback(() => run(++gen.current), [run]);
  const redecide = clearAndScheduleFresh;

  useEffect(() => {
    if (!supabaseConfigured()) return;
    return onAdminAuthChange((event, token) => {
      if (screenRef.current === 'recovery' || screenRef.current === 'recovery_error') return;
      if (event === 'INITIAL_SESSION') return;
      if (!consoleOn.current && pending.current === 0 && scheduled.current === 0) return;
      const bound = gatedOn.current;
      const claims = adminTokenClaims(token);
      // #280: any event for the same user with aal2 + password + totp keeps the console.
      // adminTokenClaims already requires those claims; session_id may differ.
      if (event !== 'SIGNED_OUT' && consoleOn.current && bound && claims && token && claims.sub === bound.sub) {
        const ticket = ++gen.current;
        armQuietDeadline();
        flushSync(() => {
          setQuietPending(true);
          setQuietNonce((n) => n + 1);
        });
        scheduleRun(ticket, token);
        return;
      }
      reserveConfirmationForFollowUp();
      redecide();
    });
  }, [redecide, armQuietDeadline, scheduleRun]);

  useEffect(() => () => {
    gen.current++;
    scheduled.current = 0;
    releaseConfirmationReserve();
    for (const ac of aborts.current.values()) ac.abort();
    aborts.current.clear();
    for (const id of timers.current) clearTimeout(id);
    timers.current.clear();
    quietTimer.current = null;
    quietDeadline.current = null;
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
    invalidate();
    try { await adminSignOut(); } catch { /* fall through */ }
    await decide();
  }, [invalidate, decide]);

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
      return <Console onForbidden={redecide} onSignOut={signOut} quietNonce={quietNonce} quietPass={quietPass} quietPending={quietPending} />;
  }
}
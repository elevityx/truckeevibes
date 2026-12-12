'use client';

import { useRef, useState } from 'react';
import Turnstile from '@/components/ui/Turnstile';
import {
  adminChangePassword,
  adminRequestPasswordReset,
  adminEnrollTotp,
  adminSignIn,
  adminSignUp,
  adminVerifyTotp,
  toDataError,
  userMessage,
} from '@/lib/data';
import { finishAdminRecovery, verifyAdminRecoveryFactor } from '@/lib/data/adminRecovery';

const errText = (e: unknown) => userMessage(toDataError(e));

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="login">
      <div className="login-card">
        <h2 className="disp">{title}</h2>
        {children}
      </div>
    </div>
  );
}

export function LoginScreen({ onDone, notice, onSignUp }: { onDone(): void | Promise<void>; notice?: string; onSignUp(): void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [token, setToken] = useState('');
  const [reset, setReset] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [mode, setMode] = useState<'login' | 'forgot' | 'requested'>('login');
  const requestInFlight = useRef(false);

  function switchMode(next: 'login' | 'forgot' | 'requested') {
    setMode(next);
    setToken('');
    setReset((n) => n + 1);
    setErr('');
  }

  async function submit(ev: React.FormEvent) {
    ev.preventDefault();
    if (requestInFlight.current || busy || !token || !email.trim() || !password) return;
    requestInFlight.current = true;
    setBusy(true);
    setErr('');
    try {
      await adminSignIn(email.trim(), password, token);
      setToken('');
      setReset((n) => n + 1);
      await onDone();
    } catch (e) {
      const d = toDataError(e);
      setErr(d.code === 'auth_failed' ? 'That email and password did not work.' : userMessage(d));
      setToken('');
      setReset((n) => n + 1);
    } finally {
      requestInFlight.current = false;
      setBusy(false);
    }
  }

  async function requestReset(ev: React.FormEvent) {
    ev.preventDefault();
    if (requestInFlight.current || busy || !token || !email.trim()) return;
    requestInFlight.current = true;
    setBusy(true);
    setErr('');
    try {
      await adminRequestPasswordReset(email.trim(), token);
      switchMode('requested');
    } catch (e) {
      setErr(errText(e));
      setToken('');
      setReset((n) => n + 1);
    } finally {
      requestInFlight.current = false;
      setBusy(false);
    }
  }

  if (mode === 'requested') {
    return (
      <Card title="Check your email">
        <p className="ok" role="status">If that address has an account, a password reset link is on its way.</p>
        <button className="btn ghost" type="button" onClick={() => switchMode('login')}>Back to sign in</button>
      </Card>
    );
  }

  if (mode === 'forgot') {
    return (
      <Card title="Reset your password">
        <form onSubmit={requestReset} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <label className="lbl">
            Email
            <input className="field" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <Turnstile onToken={setToken} onExpire={() => setToken('')} resetKey={reset} />
          {err && <p className="err" role="alert">{err}</p>}
          <button className="btn primary" type="submit" disabled={busy || !token || !email}>{busy ? 'Sending…' : 'Send reset link'}</button>
          <button className="btn ghost" type="button" onClick={() => switchMode('login')}>Back to sign in</button>
        </form>
      </Card>
    );
  }

  return (
    <Card title="Back office">
      {notice && <p className="ok" role="status">{notice}</p>}
      <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <label className="lbl">
          Email
          <input className="field" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label className="lbl">
          Password
          <input className="field" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        <Turnstile onToken={setToken} onExpire={() => setToken('')} resetKey={reset} />
        {err && <p className="err" role="alert">{err}</p>}
        <button className="btn primary" type="submit" disabled={busy || !token || !email || !password}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
        <button className="btn ghost" type="button" onClick={onSignUp}>Create an account</button>
        <button className="btn ghost" type="button" onClick={() => switchMode('forgot')}>Forgot password?</button>
      </form>
    </Card>
  );
}

export function SignUpScreen({ onBack }: { onBack(): void }) {
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [token, setToken] = useState('');
  const [reset, setReset] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [done, setDone] = useState(false);

  const valid = email.trim() !== '' && pw.length >= 12 && pw === pw2 && token !== '';

  async function submit(ev: React.FormEvent) {
    ev.preventDefault();
    if (busy || !valid) return;
    setBusy(true);
    setErr('');
    try {
      await adminSignUp(email.trim(), pw, token);
      setDone(true);
    } catch (e) {
      setErr(errText(e));
      setToken('');
      setReset((n) => n + 1);
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <Card title="Create an account">
        <p className="ok" role="status">Check your email and open the confirmation link. Then sign in here with your password.</p>
        <button className="btn ghost" type="button" onClick={onBack}>Back to sign in</button>
      </Card>
    );
  }

  return (
    <Card title="Create an account">
      <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <label className="lbl">
          Email
          <input className="field" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label className="lbl">
          Password (12+ characters)
          <input className="field" type="password" autoComplete="new-password" minLength={12} required value={pw} onChange={(e) => setPw(e.target.value)} />
        </label>
        <label className="lbl">
          Repeat it
          <input className="field" type="password" autoComplete="new-password" minLength={12} required value={pw2} onChange={(e) => setPw2(e.target.value)} />
        </label>
        <Turnstile onToken={setToken} onExpire={() => setToken('')} resetKey={reset} />
        {err && <p className="err" role="alert">{err}</p>}
        <button className="btn primary" type="submit" disabled={busy || !valid}>
          {busy ? 'Creating…' : 'Create account'}
        </button>
        <button className="btn ghost" type="button" onClick={onBack}>Back to sign in</button>
        <p className="fine">An account can&apos;t open the back office until an admin approves it.</p>
      </form>
    </Card>
  );
}

function TotpInput({ value, onChange }: { value: string; onChange(v: string): void }) {
  return (
    <input
      className="field"
      inputMode="numeric"
      autoComplete="one-time-code"
      pattern="[0-9]{6}"
      maxLength={6}
      placeholder="123456"
      aria-label="6-digit code"
      value={value}
      onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 6))}
    />
  );
}

export function MfaScreen({ factorId, onDone, onSignOut }: { factorId: string; onDone(): void; onSignOut(): void }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  async function submit(ev: React.FormEvent) {
    ev.preventDefault();
    if (busy || code.length !== 6) return;
    setBusy(true);
    setErr('');
    try {
      await adminVerifyTotp(factorId, code);
      onDone();
    } catch (e) {
      setErr(toDataError(e).code === 'auth_failed' ? 'That code did not work. Try the next one.' : errText(e));
      setCode('');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title="Enter your code">
      <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <p className="fine">Open your authenticator app and enter the 6-digit code.</p>
        <TotpInput value={code} onChange={setCode} />
        {err && <p className="err" role="alert">{err}</p>}
        <button className="btn primary" type="submit" disabled={busy || code.length !== 6}>Verify</button>
        <button className="btn ghost" type="button" onClick={onSignOut}>Sign out</button>
      </form>
    </Card>
  );
}

export function PasswordForm({ onChanged, onBusyChange, title = 'Change password', changePassword = adminChangePassword }: { onChanged?(): void; onBusyChange?(busy: boolean): void; title?: string; changePassword?(pw: string): Promise<void> } = {}) {
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const changeInFlight = useRef(false);

  async function submit(ev: React.FormEvent) {
    ev.preventDefault();
    if (changeInFlight.current || busy) return;
    if (pw.length < 12) return setMsg({ ok: false, text: 'Use at least 12 characters.' });
    if (pw !== pw2) return setMsg({ ok: false, text: 'The two passwords do not match.' });
    changeInFlight.current = true;
    onBusyChange?.(true);
    setBusy(true);
    setMsg(null);
    try {
      await changePassword(pw);
      setPw('');
      setPw2('');
      setMsg({ ok: true, text: 'Password changed.' });
      onChanged?.();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      changeInFlight.current = false;
      onBusyChange?.(false);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <strong>{title}</strong>
      <label className="lbl">
        New password (12+ characters)
        <input className="field" type="password" autoComplete="new-password" minLength={12} value={pw} onChange={(e) => setPw(e.target.value)} />
      </label>
      <label className="lbl">
        Repeat it
        <input className="field" type="password" autoComplete="new-password" minLength={12} value={pw2} onChange={(e) => setPw2(e.target.value)} />
      </label>
      {msg && <p className={msg.ok ? 'ok' : 'err'} role="status">{msg.text}</p>}
      <button className="btn ghost" type="submit" disabled={busy || !pw}>Change password</button>
    </form>
  );
}

export function SetupScreen({ onDone, onSignOut }: { onDone(): void; onSignOut(): void }) {
  const [name, setName] = useState('Authenticator');
  const [enrolled, setEnrolled] = useState<{ factorId: string; qrCode: string; secret: string } | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  async function enroll(ev: React.FormEvent) {
    ev.preventDefault();
    if (busy || !name.trim()) return;
    setBusy(true);
    setErr('');
    try {
      setEnrolled(await adminEnrollTotp(name.trim()));
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  }

  async function verify(ev: React.FormEvent) {
    ev.preventDefault();
    if (busy || !enrolled || code.length !== 6) return;
    setBusy(true);
    setErr('');
    try {
      await adminVerifyTotp(enrolled.factorId, code);
      onDone();
    } catch (e) {
      setErr(toDataError(e).code === 'auth_failed' ? 'That code did not work. Try the next one.' : errText(e));
      setCode('');
    } finally {
      setBusy(false);
    }
  }

  // Only render an enroll QR if it is an inline image data URL.
  const qrOk = enrolled && /^data:image\/(svg\+xml|png)/.test(enrolled.qrCode);

  return (
    <Card title="Set up sign-in">
      <p className="fine">The back office needs an authenticator app (a second step) before it shows anything.</p>
      <PasswordForm />
      <hr />
      {!enrolled ? (
        <form onSubmit={enroll} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <strong>Set up authenticator</strong>
          <label className="lbl">
            Name for this authenticator
            <input className="field" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
          </label>
          {err && <p className="err" role="alert">{err}</p>}
          <button className="btn primary" type="submit" disabled={busy || !name.trim()}>Show QR code</button>
        </form>
      ) : (
        <form onSubmit={verify} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <strong>Scan, then enter the code</strong>
          {qrOk && (
            // eslint-disable-next-line @next/next/no-img-element
            <img className="qr" src={enrolled.qrCode} alt="Authenticator QR code" />
          )}
          <p className="fine">Or type this key into your app: <code>{enrolled.secret}</code></p>
          <TotpInput value={code} onChange={setCode} />
          {err && <p className="err" role="alert">{err}</p>}
          <button className="btn primary" type="submit" disabled={busy || code.length !== 6}>Verify and continue</button>
        </form>
      )}
      <button className="btn ghost" type="button" onClick={onSignOut}>Sign out</button>
    </Card>
  );
}

/** After a password-reset email: set the new password, then sign in normally (password + authenticator). */
export function RecoveryScreen({ email, factorId, verified, onVerified, onDone, onCancel }: { email: string; factorId: string | null; verified: boolean; onVerified(): void; onDone(): void; onCancel(): void }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [err, setErr] = useState('');
  const verifyInFlight = useRef(false);
  const cancelBlocked = useRef(false);

  function passwordBusyChanged(value: boolean) {
    cancelBlocked.current = value;
    setPasswordBusy(value);
  }

  async function verify(ev: React.FormEvent) {
    ev.preventDefault();
    if (verifyInFlight.current || busy || !factorId || code.length !== 6) return;
    verifyInFlight.current = true;
    cancelBlocked.current = true;
    setBusy(true);
    setErr('');
    try {
      await verifyAdminRecoveryFactor(factorId, code);
      onVerified();
    } catch (e) {
      setErr(errText(e));
      setCode('');
    } finally {
      verifyInFlight.current = false;
      cancelBlocked.current = false;
      setBusy(false);
    }
  }

  return (
    <Card title="Reset your password">
      <p className="fine">Resetting the password for <strong>{email}</strong>.</p>
      {factorId && !verified ? (
        <form onSubmit={verify} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <p className="fine">Enter the code from this account&apos;s authenticator app.</p>
          <TotpInput value={code} onChange={setCode} />
          {err && <p className="err" role="alert">{err}</p>}
          <button className="btn primary" type="submit" disabled={busy || code.length !== 6}>Verify code</button>
        </form>
      ) : <PasswordForm title="New password" changePassword={finishAdminRecovery} onBusyChange={passwordBusyChanged} onChanged={onDone} />}
      <button className="btn ghost" type="button" disabled={busy || passwordBusy} onClick={() => { if (!cancelBlocked.current) onCancel(); }}>Cancel</button>
    </Card>
  );
}

export function NotAdminScreen({ userId, onSignOut }: { userId: string | null; onSignOut(): void }) {
  const copy = () => {
    if (!userId) return;
    try {
      void navigator.clipboard.writeText(userId).catch(() => {});
    } catch {
      /* ignore */
    }
  };
  return (
    <Card title="Back office">
      <p>Your account isn&apos;t an admin yet.</p>
      {userId && (
        <>
          <p className="fine">Send this account id to the site operator:</p>
          <p><code>{userId}</code></p>
          <button className="btn ghost" type="button" onClick={copy}>Copy</button>
        </>
      )}
      <PasswordForm />
      <button className="btn ghost" type="button" onClick={onSignOut}>Sign out</button>
    </Card>
  );
}

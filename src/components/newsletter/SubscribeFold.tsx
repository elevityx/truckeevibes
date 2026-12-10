'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import Turnstile from '@/components/ui/Turnstile';
import type { NlSource } from '@/lib/data/newsletter';
import { nlEnrollOpen, nlSubscribe } from '@/lib/data/newsletter';
import { isNlPreviewQuery } from './nlPreview';
import FrequencyChoice, { frequencyToPrefs, type NlFrequency } from './FrequencyChoice';
import { CheckGlyph } from './parts';
import './newsletter.css';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

interface Props {
  source: NlSource;
  onClose(): void;
  /** Bumped on every openFold while the dialog stays mounted. */
  openPulse?: number;
}

export default function SubscribeFold({ source, onClose, openPulse }: Props) {
  const errId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [email, setEmail] = useState('');
  const [frequency, setFrequency] = useState<NlFrequency>('both');
  const [step, setStep] = useState<'form' | 'done'>('form');
  const [emailErr, setEmailErr] = useState(false);
  const [networkErr, setNetworkErr] = useState(false);
  const [botFailed, setBotFailed] = useState(false);
  const [challengeLine, setChallengeLine] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [sending, setSending] = useState(false);
  const [submittedEmail, setSubmittedEmail] = useState('');
  const tokenRef = useRef('');
  const postStarted = useRef(false);
  const remountBudget = useRef(0);
  const [reset, setReset] = useState(0);
  const [showPreviewNote, setShowPreviewNote] = useState(false);

  useEffect(() => {
    if (!isNlPreviewQuery()) return;
    let live = true;
    void nlEnrollOpen()
      .then((open) => live && setShowPreviewNote(!open))
      .catch(() => live && setShowPreviewNote(true));
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    const id = requestAnimationFrame(() => {
      headingRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(id);
  }, [openPulse]);

  const doPost = useCallback(async () => {
    if (postStarted.current) return;
    const trimmed = email.trim();
    if (!EMAIL_RE.test(trimmed)) {
      setEmailErr(true);
      setWaiting(false);
      setSending(false);
      document.getElementById('nl-email')?.focus();
      return;
    }
    postStarted.current = true;
    setSending(true);
    setNetworkErr(false);
    const prefs = frequencyToPrefs(frequency);
    const token = tokenRef.current;
    const r = await nlSubscribe(trimmed, token, source, prefs);
    tokenRef.current = '';
    setReset((n) => n + 1);
    setSending(false);
    setWaiting(false);
    remountBudget.current = 0;
    if (r.kind === 'network') {
      postStarted.current = false;
      setNetworkErr(true);
      return;
    }
    setSubmittedEmail(trimmed);
    setStep('done');
    requestAnimationFrame(() => {
      document.getElementById('nl-signup-success-h')?.focus();
    });
  }, [email, frequency, source]);

  const onToken = useCallback(
    (t: string) => {
      tokenRef.current = t;
      if (waiting && !postStarted.current) void doPost();
    },
    [waiting, doPost],
  );

  const bumpRemount = useCallback(() => {
    if (remountBudget.current <= 0) return;
    remountBudget.current -= 1;
    setReset((n) => n + 1);
  }, []);

  const onTurnstileHardFail = useCallback(() => {
    if (postStarted.current || step === 'done') return;
    tokenRef.current = '';
    setBotFailed(true);
    setWaiting(false);
    if (waiting) {
      remountBudget.current = 1;
      bumpRemount();
    }
  }, [step, waiting, bumpRemount]);

  const onExpire = useCallback(() => {
    if (postStarted.current || step === 'done') return;
    tokenRef.current = '';
    if (waiting) bumpRemount();
    else setReset((n) => n + 1);
  }, [step, waiting, bumpRemount]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (sending || waiting || step === 'done') return;
    const trimmed = email.trim();
    if (!EMAIL_RE.test(trimmed)) {
      setEmailErr(true);
      setNetworkErr(false);
      document.getElementById('nl-email')?.focus();
      return;
    }
    setEmailErr(false);
    setBotFailed(false);
    setNetworkErr(false);
    if (tokenRef.current) {
      void doPost();
    } else {
      setWaiting(true);
      if (botFailed) {
        remountBudget.current = 1;
        setReset((n) => n + 1);
        setBotFailed(false);
      }
    }
  };

  const useDifferent = () => {
    setStep('form');
    setEmail('');
    postStarted.current = false;
    setWaiting(false);
    setSending(false);
    requestAnimationFrame(() => {
      headingRef.current?.focus({ preventScroll: true });
    });
  };

  const formFieldsDisabled = sending;

  return (
    <div className="nl-signup-panel">
      <button type="button" className="nl-signup-close" onClick={onClose} aria-label="Close">
        Close <span aria-hidden="true">×</span>
      </button>
      {step === 'form' ? (
        <form className="nl-sb" onSubmit={submit} noValidate>
          <h2 ref={headingRef} tabIndex={-1} id="nl-signup-title">
            Get our picks
          </h2>
          <p className="lede nl-signup-lede">Our local picks by email. Free, no account.</p>
          {showPreviewNote ? (
            <p className="nl-preview-note">Preview: sign-up isn&apos;t open yet. Only test addresses get an email.</p>
          ) : null}
          <label className="field-label" htmlFor="nl-email">
            Your email
          </label>
          <input
            id="nl-email"
            className={`field nl-signup-email${emailErr ? ' is-error' : ''}`}
            type="email"
            inputMode="email"
            autoComplete="email"
            value={email}
            aria-invalid={emailErr || undefined}
            aria-describedby={emailErr ? errId : undefined}
            disabled={formFieldsDisabled}
            onChange={(e) => {
              setEmail(e.target.value);
              if (emailErr) setEmailErr(false);
            }}
          />
          {emailErr ? (
            <p className="field-error" id={errId} role="alert">
              That email address looks incomplete.
            </p>
          ) : null}
          <FrequencyChoice value={frequency} onChange={setFrequency} disabled={formFieldsDisabled} hideSchedule />
          <div className={`nl-signup-challenge${challengeLine ? ' is-visible' : ''}`}>
            {challengeLine ? <p className="challenge-line">One quick check, then we&apos;ll send your link.</p> : null}
            <div className="turnstile-wrap">
              <Turnstile
                onToken={onToken}
                onExpire={onExpire}
                onError={onTurnstileHardFail}
                onTimeout={onTurnstileHardFail}
                onUnsupported={onTurnstileHardFail}
                onBeforeInteractive={() => setChallengeLine(true)}
                onAfterInteractive={() => setChallengeLine(false)}
                resetKey={reset}
                action="subscribe"
                appearance="interaction-only"
                theme="light"
              />
            </div>
          </div>
          {networkErr ? (
            <p className="nl-signup-alert" role="alert">
              We couldn&apos;t reach our server. Try again in a minute.
            </p>
          ) : null}
          {botFailed ? (
            <p className="nl-signup-alert" role="alert">
              We couldn&apos;t check that you&apos;re human. Press Send my confirmation link to try again.
            </p>
          ) : null}
          <button type="submit" className="btn primary full" disabled={sending || waiting}>
            {sending || waiting ? 'Sending…' : 'Send my confirmation link →'}
          </button>
          <p className="cloudflare-note">
            Protected by Cloudflare ·{' '}
            <a href="https://www.cloudflare.com/privacypolicy/" target="_blank" rel="noopener noreferrer">
              Privacy
            </a>
          </p>
        </form>
      ) : (
        <div className="nl-signup-success">
          <p className="success-seal">
            <CheckGlyph /> Confirmation link sent
          </p>
          <h2 id="nl-signup-success-h" tabIndex={-1}>
            Check your email
          </h2>
          <p className="lede">
            We sent a link to <strong style={{ overflowWrap: 'anywhere' }}>{submittedEmail}</strong>. Tap Confirm in that
            email.
          </p>
          <p className="spam-hint">
            Not seeing it? Check Spam or Promotions. The link works for 7 days.
          </p>
          <button type="button" className="btn primary full" onClick={onClose}>
            Done
          </button>
          <button type="button" className="text-button" onClick={useDifferent}>
            Use a different email
          </button>
        </div>
      )}
    </div>
  );
}
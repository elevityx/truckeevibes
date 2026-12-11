'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import Turnstile from '@/components/ui/Turnstile';
import { publicEnv } from '@/config/public-env';
import type { NlSource } from '@/lib/data/newsletter';
import { nlSubscribe } from '@/lib/data/newsletter';
import FrequencyChoice, { frequencyToPrefs, type NlFrequency } from './FrequencyChoice';
import { CheckGlyph } from './parts';
import { useNlEnrollment } from './useNlEnrollment';
import './newsletter.css';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

interface Props {
  source: NlSource;
  onClose?(): void;
  /** Keeps the dialog `aria-labelledby` on the visible h2 (form vs success). */
  onLabelId?(id: string): void;
}

export default function SubscribeFold({ source, onClose, onLabelId }: Props) {
  const staging = publicEnv.siteUrl === 'https://staging.truckeevibes.com';
  const inline = !onClose;
  const { preview, enrollOpen } = useNlEnrollment();
  const idPrefix = inline ? 'nl-inline-' : 'nl-';
  const emailId = `${idPrefix}email`;
  const titleId = `${idPrefix}signup-title`;
  const successId = `${idPrefix}signup-success-h`;
  const Heading = inline ? 'h1' : 'h2';
  const errId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const [email, setEmail] = useState('');
  const [frequency, setFrequency] = useState<NlFrequency>('weekly');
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
  useEffect(() => {
    onLabelId?.(step === 'form' ? titleId : successId);
  }, [step, onLabelId, titleId, successId]);

  const doPost = useCallback(async () => {
    if (postStarted.current) return;
    const trimmed = email.trim();
    if (!EMAIL_RE.test(trimmed)) {
      setEmailErr(true);
      setWaiting(false);
      setSending(false);
      emailRef.current?.focus();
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
      headingRef.current?.focus();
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
    if (staging || sending || waiting || step === 'done') return;
    const trimmed = email.trim();
    if (!EMAIL_RE.test(trimmed)) {
      setEmailErr(true);
      setNetworkErr(false);
      emailRef.current?.focus();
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

  if (inline && !preview && enrollOpen !== true) {
    return (
      <>
        <h1 className="h1">Get our picks</h1>
        <p className="proof" role="status">
          {enrollOpen === null ? 'Checking sign-up availability…' : 'Newsletter sign-up is currently closed.'}
        </p>
      </>
    );
  }

  return (
    <div className={inline ? 'nl-signup-inline' : 'nl-signup-panel'}>
      {onClose ? (
        <button type="button" className="nl-signup-close" onClick={onClose} aria-label="Close">
          Close <span aria-hidden="true">×</span>
        </button>
      ) : null}
      {step === 'form' ? (
        <form className="nl-sb" onSubmit={submit} noValidate>
          <Heading className={inline ? 'h1' : undefined} ref={headingRef} tabIndex={-1} id={titleId}>
            Get our picks
          </Heading>
          <p className="lede nl-signup-lede">Our local picks by email. Free, no account.</p>
          {preview && enrollOpen === false ? (
            <p className="nl-preview-note">Preview: sign-up isn&apos;t open yet. Only test addresses get an email.</p>
          ) : null}
          <label className="field-label" htmlFor={emailId}>
            Your email
          </label>
          <input
            ref={emailRef}
            id={emailId}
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
          {staging ? null : (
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
          )}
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
          <button type="submit" className="btn primary full" disabled={staging || sending || waiting}>
            {sending || waiting ? 'Sending…' : 'Send my confirmation link →'}
          </button>
          {staging ? (
            <p className="nl-preview-note">Staging preview. Confirmation emails are turned off here.</p>
          ) : (
            <p className="cloudflare-note">
              Protected by Cloudflare ·{' '}
              <a href="https://www.cloudflare.com/privacypolicy/" target="_blank" rel="noopener noreferrer">
                Privacy
              </a>
            </p>
          )}
        </form>
      ) : (
        <div className="nl-signup-success">
          <p className="success-seal">
            <CheckGlyph /> Confirmation link sent
          </p>
          <Heading className={inline ? 'h1' : undefined} ref={headingRef} id={successId} tabIndex={-1}>
            Check your email
          </Heading>
          <p className="lede">
            We sent a link to <strong style={{ overflowWrap: 'anywhere' }}>{submittedEmail}</strong>. Tap Confirm in that
            email.
          </p>
          <p className="spam-hint">
            Not seeing it? Check Spam or Promotions. The link works for 7 days.
          </p>
          {onClose ? (
            <button type="button" className="btn primary full" onClick={onClose}>
              Done
            </button>
          ) : null}
          <button type="button" className="text-button" onClick={useDifferent}>
            Use a different email
          </button>
        </div>
      )}
    </div>
  );
}

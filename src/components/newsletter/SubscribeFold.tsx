'use client';

import Link from 'next/link';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import Turnstile from '@/components/ui/Turnstile';
import type { NlEmailPrefs, NlSource } from '@/lib/data/newsletter';
import { nlEnrollOpen, nlSubscribe } from '@/lib/data/newsletter';
import { isNlPreviewQuery } from './nlPreview';
import { nlPicksEmailTeaser, nlPicksFootLine, nlPicksHeadline } from '@/lib/newsletter/livePicksFormat';
import FrequencyChoice, { frequencyToPrefs, type NlFrequency } from './FrequencyChoice';
import { CheckGlyph, LivePickRows, LivePicksPeriodMeta, SamplePickRows } from './parts';
import { SAMPLE_PICKS } from './samplePicks';
import { useLatestPicks } from './useLatestPicks';
import './newsletter.css';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function successFreqPhrase(prefs: NlEmailPrefs): string {
  if (prefs.weekly && prefs.monthly) return 'weekly and monthly picks';
  if (prefs.weekly) return 'weekly picks';
  return 'monthly picks';
}

interface Props {
  source: NlSource;
  onClose(): void;
  /** Bumped on every openFold while the fold stays mounted (§16.21 rule 2). */
  openPulse?: number;
}

export default function SubscribeFold({ source, onClose, openPulse }: Props) {
  const headingId = useId();
  const errId = useId();
  const foldRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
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
  const [submittedPrefs, setSubmittedPrefs] = useState<NlEmailPrefs>({ weekly: true, monthly: true });
  const tokenRef = useRef('');
  const postStarted = useRef(false);
  const remountBudget = useRef(0);
  const [reset, setReset] = useState(0);
  const [narrow, setNarrow] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(max-width: 1023px)').matches,
  );
  const livePicks = useLatestPicks();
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
    const mq = window.matchMedia('(max-width: 1023px)');
    const sync = () => setNarrow(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  useEffect(() => {
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const bar = barRef.current;
    if (bar) {
      const margin = 16;
      const rect = bar.getBoundingClientRect();
      const fullyVisible = rect.top >= margin && rect.bottom <= window.innerHeight;
      if (!fullyVisible) {
        const top = rect.top + window.scrollY - margin;
        window.scrollTo({ top: Math.max(0, top), behavior: reduced ? 'auto' : 'smooth' });
      }
    }
    const id = requestAnimationFrame(() => {
      headingRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(id);
  }, [openPulse]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const root = foldRef.current;
      if (!root) return;
      const focused = document.activeElement;
      if (!(focused instanceof Node) || !root.contains(focused)) return;
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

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
    setSubmittedPrefs(prefs);
    setStep('done');
    requestAnimationFrame(() => {
      document.getElementById('nl-fold-success-h')?.focus();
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
  };

  const formFieldsDisabled = sending;

  const useLive = livePicks != null;
  const liveFormCount = narrow ? 1 : 3;
  const liveDonePicks = livePicks
    ? (() => {
        const rest = livePicks.picks.slice(3);
        return rest.length > 0 ? rest : livePicks.picks.slice(0, liveFormCount);
      })()
    : null;
  const sampleFormPicks = SAMPLE_PICKS.slice(0, narrow ? 1 : 3);
  const sampleDonePicks = SAMPLE_PICKS.slice(3, 6);

  return (
    <div className="nl-fold" ref={foldRef}>
      <div className="nl-fold-bar" ref={barRef}>
        <p className="eyebrow">From the list to your inbox</p>
        <button type="button" className="nl-fold-close" onClick={onClose} aria-label="Close">
          Close <span aria-hidden="true">×</span>
        </button>
      </div>
      <div className="nl-fold-back">
        <button type="button" className="text-button" onClick={onClose}>
          ← All events
        </button>
        <span className="muted small">Truckee Vibes emails</span>
      </div>
      <div className={`nl-fold-grid${step === 'done' ? ' is-success' : ''}`}>
        <div className="nl-fold-form">
          {step === 'form' ? (
            <form className="nl-sb" onSubmit={submit} noValidate>
              <h2 ref={headingRef} tabIndex={-1} id={headingId}>
                Get our picks
              </h2>
              <p className="lede nl-fold-lede">
                A few good local plans.
                <br />
                Free. No account, no password.
              </p>
              {showPreviewNote ? (
                <p className="nl-preview-note">
                  Preview: sign-up isn&apos;t open yet. Only test addresses get an email.
                </p>
              ) : null}
              <label className="field-label" htmlFor="nl-email">
                Your email
              </label>
              <input
                id="nl-email"
                className={`field nl-fold-email${emailErr ? ' is-error' : ''}`}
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
              <FrequencyChoice value={frequency} onChange={setFrequency} disabled={formFieldsDisabled} />
              <div className={`nl-fold-challenge${challengeLine ? ' is-visible' : ''}`}>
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
                <p className="nl-fold-alert" role="alert">
                  We couldn&apos;t reach our server. Try again in a minute.
                </p>
              ) : null}
              {botFailed ? (
                <p className="nl-fold-alert" role="alert">
                  We couldn&apos;t check that you&apos;re human. Press Send my confirmation link to try again.
                </p>
              ) : null}
              <button type="submit" className="btn primary full" disabled={sending || waiting}>
                {sending || waiting ? 'Sending…' : 'Send my confirmation link →'}
              </button>
              <p className="fineprint">
                We&apos;ll email once to confirm your choice. Unsubscribe in one click. <Link href="/privacy/">Privacy</Link>
              </p>
              <p className="cloudflare-note">
                Protected by Cloudflare ·{' '}
                <a href="https://www.cloudflare.com/privacypolicy/" target="_blank" rel="noopener noreferrer">
                  Privacy
                </a>
              </p>
            </form>
          ) : (
            <div className="nl-fold-success">
              <p className="success-seal">
                <CheckGlyph /> Confirmation link sent
              </p>
              <h2 id="nl-fold-success-h" tabIndex={-1}>
                Check your email
              </h2>
              <p className="lede">Your picks are one small step away.</p>
              <div className="address-slip">
                <span className="meta">We sent a confirmation email to </span>
                <strong style={{ overflowWrap: 'anywhere' }}>{submittedEmail}</strong>
              </div>
              <div className="instruction">
                <span className="step-number" aria-hidden="true">
                  1
                </span>
                <p>
                  Open the email from Truckee Vibes and tap <strong>Confirm</strong>.
                </p>
              </div>
              <div className="instruction">
                <span className="step-number" aria-hidden="true">
                  2
                </span>
                <p>
                  On the page that opens, tap <strong>Confirm</strong> once more. Then you&apos;re in for{' '}
                  {successFreqPhrase(submittedPrefs)}.
                </p>
              </div>
              <p className="spam-hint">
                Not seeing it? Check Spam or Promotions. It can take a minute to arrive. The link works for 7 days.
              </p>
              <button type="button" className="btn primary full" onClick={onClose}>
                Back to events →
              </button>
              <button type="button" className="text-button" onClick={useDifferent}>
                Use a different email
              </button>
            </div>
          )}
        </div>
        <aside className="nl-fold-sample" aria-label="Sample email" aria-live="off">
          {step === 'form' ? (
            useLive ? (
              <>
                <p className="eyebrow">A taste of the email</p>
                <h3>{nlPicksHeadline(livePicks.periodStart)}</h3>
                <LivePicksPeriodMeta periodStart={livePicks.periodStart} periodEnd={livePicks.periodEnd} />
                <LivePickRows picks={livePicks.picks.slice(0, liveFormCount)} linkTitles />
                <p className="preview-foot">
                  {nlPicksFootLine(livePicks.periodStart, livePicks.picks.length)}{' '}
                  <Link href="/newsletter/sample/">See the whole sample email</Link>
                </p>
                <p className="preview-foot mobile-teaser">{nlPicksEmailTeaser(livePicks.periodStart)}</p>
              </>
            ) : (
              <>
                <p className="eyebrow">A taste of the email</p>
                <h3>A recent week, around here.</h3>
                <p className="meta preview-range">Mon Dec 7 – Sun Dec 13 · Truckee &amp; North Lake Tahoe</p>
                <SamplePickRows picks={sampleFormPicks} />
                <p className="preview-foot">
                  Three of that week&apos;s seven picks. <Link href="/newsletter/sample/">See the whole sample email</Link>
                </p>
                <p className="preview-foot mobile-teaser">From a recent email</p>
              </>
            )
          ) : liveDonePicks && livePicks ? (
            <>
              <p className="eyebrow">More from that week</p>
              <h3>A good reason to get out.</h3>
              <LivePicksPeriodMeta periodStart={livePicks.periodStart} periodEnd={livePicks.periodEnd} />
              <LivePickRows picks={liveDonePicks} linkTitles />
              <p className="preview-foot">
                Your weekly email arrives <strong>Sunday at 6 pm</strong>, with 5–7 picks for the week ahead.
              </p>
            </>
          ) : (
            <>
              <p className="eyebrow">More from that week</p>
              <h3>A good reason to get out.</h3>
              <p className="meta preview-range">Mon Dec 7 – Sun Dec 13 · All times Pacific</p>
              <SamplePickRows picks={sampleDonePicks} />
              <p className="preview-foot">
                Your weekly email arrives <strong>Sunday at 6 pm</strong>, with 5–7 picks for the week ahead.
              </p>
            </>
          )}
        </aside>
      </div>
    </div>
  );
}
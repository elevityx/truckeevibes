'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Sheet from '@/components/ui/Sheet';
import Turnstile from '@/components/ui/Turnstile';
import type { NlEmailPrefs, NlSource } from '@/lib/data/newsletter';
import { nlSubscribe } from '@/lib/data/newsletter';
import EmailsChoice from './EmailsChoice';
import { MailGlyph, PrivacyFine } from './parts';
import './newsletter.css';

interface Props {
  source: NlSource;
  onClose(): void;
}

type Step = 'form' | 'bot' | 'sending' | 'done';

const DEFAULT_PREFS: NlEmailPrefs = { weekly: true, monthly: true };

/** Screen 1–2: subscribe by email with Turnstile (§4.7). */
export default function SubscribeSheet({ source, onClose }: Props) {
  const [email, setEmail] = useState('');
  const [prefs, setPrefs] = useState<NlEmailPrefs>(DEFAULT_PREFS);
  const [step, setStep] = useState<Step>('form');
  const [reset, setReset] = useState(0);
  const [submittedEmail, setSubmittedEmail] = useState('');
  // The choices are frozen at submit: a toggle flipped while Turnstile or the POST runs never sends a second request.
  const [submittedPrefs, setSubmittedPrefs] = useState<NlEmailPrefs>(DEFAULT_PREFS);
  const tokenRef = useRef('');
  const stepRef = useRef<Step>('form');
  useEffect(() => {
    stepRef.current = step;
  }, [step]);
  // A Turnstile failure is shown and the form re-enabled (spec §862 option 1). It never shows "Check your email",
  // because no request was sent (owner rehearsal 2026-12-09). The server's uniform 202 answer is unchanged.
  const [botFailed, setBotFailed] = useState(false);

  const curated = prefs.weekly && prefs.monthly;
  const setCurated = (on: boolean) => setPrefs({ weekly: on, monthly: on });

  const submit = (e?: { preventDefault(): void }) => {
    e?.preventDefault();
    if (!email.trim() || step !== 'form') return;
    setSubmittedEmail(email.trim());
    setSubmittedPrefs(prefs);
    setBotFailed(false);
    setStep('bot');
  };

  const onToken = useCallback((t: string) => {
    tokenRef.current = t;
    setStep('sending');
  }, []);

  const onTurnstileFail = useCallback(() => {
    // Only while waiting for the check: an expiry after the token was used must not undo a sent request.
    if (stepRef.current !== 'bot') return;
    tokenRef.current = '';
    setBotFailed(true);
    setReset((n) => n + 1);
    setStep('form');
  }, []);

  useEffect(() => {
    if (step !== 'sending') return;
    let live = true;
    const token = tokenRef.current;
    void nlSubscribe(submittedEmail, token, source, submittedPrefs)
      .then(() => live && setStep('done'))
      .catch(() => live && setStep('done'))
      .finally(() => {
        tokenRef.current = '';
        setReset((n) => n + 1);
      });
    return () => {
      live = false;
    };
  }, [step, source, submittedPrefs, submittedEmail]);

  return (
    <Sheet label="Get our picks by email" onClose={onClose}>
      <form className="nl-sb" onSubmit={submit}>
        {step === 'done' ? (
          <>
            <div className="center">
              <MailGlyph />
            </div>
            <h2 className="center">Check your email</h2>
            <p className="center lede">
              We sent a confirmation link to <b>{submittedEmail}</b>. Tap <b>Confirm</b> in that email and the picks start this Sunday.
            </p>
            <p className="center lede">Nothing there in a few minutes? Check spam or Promotions.</p>
            <button type="button" className="btn primary" onClick={onClose}>
              Back to events
            </button>
          </>
        ) : (
          <>
            <p className="eyebrow">Free · email only</p>
            <h2>Get our picks by email</h2>
            <p className="lede">
              The best events around Truckee and North Lake Tahoe, picked by a local. No account, no password.
            </p>
            <fieldset className="nl-fs" disabled={step !== 'form'}>
              <label className={`choice${curated ? ' def' : ''}`}>
                <input
                  type="checkbox"
                  checked={curated}
                  onChange={() => setCurated(!curated)}
                  aria-describedby="nl-curated-desc"
                />
                <span>
                  <b>Curated picks</b>
                  <span id="nl-curated-desc" className="lede">
                    {' '}
                    Sunday evenings: our 5–7 best events for the coming week, after our latest sweep of events. Plus once a month: the month ahead.
                  </span>
                </span>
              </label>
              <details>
                <summary>More options (optional)</summary>
                <p className="eyebrow" style={{ marginTop: 4 }}>
                  Emails
                </p>
                <EmailsChoice value={prefs} onChange={setPrefs} idPrefix="nl-sheet" />
              </details>
              <label className="eyebrow" htmlFor="nl-email">
                Your email
              </label>
              <input
                id="nl-email"
                className="field"
                type="email"
                autoComplete="email"
                value={email}
                style={{ marginTop: 6 }}
                onChange={(e) => setEmail(e.target.value)}
              />
            </fieldset>
            {step === 'bot' || step === 'sending' ? (
              <div className="turnstile-wrap">
                <Turnstile
                  onToken={onToken}
                  onExpire={onTurnstileFail}
                  onError={onTurnstileFail}
                  onTimeout={onTurnstileFail}
                  onUnsupported={onTurnstileFail}
                  resetKey={reset}
                  action="subscribe"
                  appearance="interaction-only"
                />
              </div>
            ) : null}
            {botFailed && step === 'form' ? (
              <p className="danger" role="alert">
                We couldn&apos;t check that you&apos;re human. Please press Subscribe to try again.
              </p>
            ) : null}
            <button type="submit" className="btn primary" disabled={!email.trim() || step !== 'form'}>
              {step === 'form' ? 'Subscribe' : 'Subscribing…'}
            </button>
            <PrivacyFine />
          </>
        )}
      </form>
    </Sheet>
  );
}
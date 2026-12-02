'use client';

import { Turnstile as TurnstileWidget } from '@marsidev/react-turnstile';
import { publicEnv } from '@/config/public-env';

interface Props {
  onToken(t: string): void;
  onExpire?(): void;
  onError?(): void;
  resetKey?: number;
  action?: string;
}

/** Changing `resetKey` remounts the widget, which gives a fresh token. */
export default function Turnstile({ onToken, onExpire, onError, resetKey = 0, action }: Props) {
  return (
    <TurnstileWidget
      key={resetKey}
      siteKey={publicEnv.turnstileSiteKey}
      options={{ theme: 'dark', size: 'flexible', ...(action ? { action } : {}) }}
      onSuccess={onToken}
      onExpire={onExpire}
      onError={onError}
    />
  );
}
'use client';

import { Turnstile as TurnstileWidget } from '@marsidev/react-turnstile';
import { publicEnv } from '@/config/public-env';

interface Props {
  onToken(t: string): void;
  onExpire?(): void;
  onError?(): void;
  onTimeout?(): void;
  onUnsupported?(): void;
  resetKey?: number;
  action?: string;
  /** 'interaction-only' keeps the widget invisible unless Cloudflare needs a click (the newsletter sheet). */
  appearance?: 'always' | 'execute' | 'interaction-only';
}

/** Changing `resetKey` remounts the widget, which gives a fresh token. */
export default function Turnstile({ onToken, onExpire, onError, onTimeout, onUnsupported, resetKey = 0, action, appearance }: Props) {
  return (
    <TurnstileWidget
      key={resetKey}
      siteKey={publicEnv.turnstileSiteKey}
      options={{ theme: 'dark', size: 'flexible', ...(action ? { action } : {}), ...(appearance ? { appearance } : {}) }}
      onSuccess={onToken}
      onExpire={onExpire}
      onError={onError}
      onTimeout={onTimeout}
      onUnsupported={onUnsupported}
    />
  );
}
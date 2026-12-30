import { useEffect, useRef, useState } from 'react';

const env = (import.meta as unknown as { env?: Record<string, string> }).env ?? {};
export const turnstileSiteKey = env.VITE_TURNSTILE_SITE_KEY || '';
export const turnstileConfigured = Boolean(turnstileSiteKey);

type TurnstileApi = {
  render: (el: HTMLElement, options: Record<string, unknown>) => string;
  remove: (id: string) => void;
  reset: (id: string) => void;
};

declare global {
  interface Window { turnstile?: TurnstileApi }
}

let scriptPromise: Promise<TurnstileApi> | null = null;
function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (!scriptPromise) {
    scriptPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      script.async = true;
      script.defer = true;
      script.onload = () => window.turnstile ? resolve(window.turnstile) : reject(new Error('Turnstile did not load.'));
      script.onerror = () => { scriptPromise = null; script.remove(); reject(new Error('Turnstile could not load. Check your connection and try again.')); };
      window.setTimeout(() => {
        if (!window.turnstile) { scriptPromise = null; script.remove(); reject(new Error('Turnstile timed out.')); }
      }, 12000);
      document.head.appendChild(script);
    });
  }
  return scriptPromise;
}

export default function Turnstile({ action, onToken, resetKey = 0 }: {
  action: string;
  onToken: (token: string) => void;
  resetKey?: number;
}) {
  const host = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string>('');
  const callback = useRef(onToken);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  callback.current = onToken;

  useEffect(() => {
    if (!turnstileConfigured || !host.current) return;
    let live = true;
    setFailed(false);
    loadTurnstile().then((api) => {
      if (!live || !host.current) return;
      widgetId.current = api.render(host.current, {
        sitekey: turnstileSiteKey,
        action,
        theme: 'auto',
        size: 'flexible',
        callback: (token: string) => callback.current(token),
        'expired-callback': () => callback.current(''),
        'error-callback': () => callback.current(''),
      });
    }).catch(() => { if (live) setFailed(true); callback.current(''); });
    return () => {
      live = false;
      if (widgetId.current && window.turnstile) window.turnstile.remove(widgetId.current);
      widgetId.current = '';
    };
  }, [action, attempt]);

  useEffect(() => {
    if (!resetKey) return;
    onToken('');
    if (widgetId.current && window.turnstile) window.turnstile.reset(widgetId.current);
  }, [resetKey]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!turnstileConfigured) return null;
  return (
    <div className="turnstile-wrap">
      <div className="turnstile-box" ref={host} aria-label="Anti-bot check" />
      {failed && (
        <p className="form-note" role="alert">
          Anti-bot check could not load.{' '}
          <button type="button" className="comment-reply-btn" onClick={() => setAttempt((x) => x + 1)}>Try again</button>
        </p>
      )}
    </div>
  );
}

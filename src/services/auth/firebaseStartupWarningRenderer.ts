import {
  getFirebaseStartupWarningCopy,
  type FirebaseStartupWarningCopy,
} from './firebaseStartupUiPolicy';
import { createScopedLogger } from '@/services/utils/loggerScope';

const firebaseStartupWarningLogger = createScopedLogger('FirebaseStartupWarningRenderer');
import { defaultBrowserWindowRuntime } from '@/shared/runtime/browserWindowRuntimeCore';

const ENV_TOKEN_PATTERN =
  /(VITE_FIREBASE_API_KEY_B64|VITE_FIREBASE_API_KEY|VITE_FIREBASE_AUTH_DOMAIN|VITE_FIREBASE_PROJECT_ID|VITE_FIREBASE_APP_ID)/g;

const appendHighlightedStep = (parent: HTMLElement, step: string): void => {
  const parts = step.split(ENV_TOKEN_PATTERN);
  for (const part of parts) {
    if (!part) continue;
    if (ENV_TOKEN_PATTERN.test(part)) {
      ENV_TOKEN_PATTERN.lastIndex = 0;
      const code = document.createElement('code');
      code.textContent = part;
      parent.appendChild(code);
    } else {
      parent.appendChild(document.createTextNode(part));
    }
  }
  ENV_TOKEN_PATTERN.lastIndex = 0;
};

export const mountFirebaseConfigWarning = (
  message: string,
  warningCopy?: FirebaseStartupWarningCopy
) => {
  firebaseStartupWarningLogger.warn(message);

  if (typeof document === 'undefined') return;
  const root = document.getElementById('root');
  if (!root) return;

  const resolvedWarningCopy = warningCopy || getFirebaseStartupWarningCopy();

  const outer = document.createElement('div');
  outer.setAttribute(
    'style',
    'min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f8fafc;color:#0f172a;padding:16px;'
  );

  const card = document.createElement('div');
  card.setAttribute(
    'style',
    'max-width:520px;width:100%;padding:24px;border-radius:12px;background:white;box-shadow:0 10px 40px rgba(15,23,42,0.12);font-family:Inter,system-ui,sans-serif;'
  );

  const heading = document.createElement('h1');
  heading.setAttribute('style', 'font-size:20px;font-weight:700;margin:0 0 12px 0;');
  heading.textContent = resolvedWarningCopy.title;

  const summary = document.createElement('p');
  summary.setAttribute('style', 'margin:0 0 10px 0;line-height:1.5;');
  summary.textContent = resolvedWarningCopy.summary;

  const list = document.createElement('ol');
  list.setAttribute('style', 'margin:0 0 16px 20px;line-height:1.5;');
  for (const step of resolvedWarningCopy.steps) {
    const item = document.createElement('li');
    appendHighlightedStep(item, step);
    list.appendChild(item);
  }

  const actions = document.createElement('div');
  actions.setAttribute('style', 'margin:0 0 14px 0;');

  const reloadButton = document.createElement('button');
  reloadButton.type = 'button';
  reloadButton.setAttribute('data-startup-reload', 'true');
  reloadButton.setAttribute(
    'style',
    'background:var(--color-primary,#00786f);color:#ffffff;border:none;border-radius:8px;padding:10px 18px;font-size:14px;font-weight:600;cursor:pointer;'
  );
  reloadButton.textContent = 'Recargar aplicación';
  reloadButton.addEventListener('click', () => {
    defaultBrowserWindowRuntime.reload();
  });
  actions.appendChild(reloadButton);

  const footnote = document.createElement('p');
  footnote.setAttribute('style', 'margin:0;color:#475569;font-size:14px;');
  footnote.textContent = resolvedWarningCopy.footnote;

  card.append(heading, summary, list, actions, footnote);
  outer.appendChild(card);
  root.replaceChildren(outer);
};

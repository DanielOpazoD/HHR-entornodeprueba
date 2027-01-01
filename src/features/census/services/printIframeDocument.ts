/**
 * Prints a self-contained HTML document from a hidden iframe, so the surrounding application view
 * is not printed and no popup window is needed. An abort before the frame loads (for example,
 * session or patient change) removes the frame and prints nothing.
 */
export const printHtmlDocument = (html: string, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Impresión cancelada.', 'AbortError'));
      return;
    }
    const frame = document.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    Object.assign(frame.style, {
      position: 'fixed',
      right: '0',
      bottom: '0',
      width: '1px',
      height: '1px',
      opacity: '0.01',
      pointerEvents: 'none',
      border: '0',
    });
    let removeTimer: number | undefined;
    const remove = (): void => {
      clearTimeout(loadTimer);
      if (removeTimer !== undefined) clearTimeout(removeTimer);
      signal?.removeEventListener('abort', onAbort);
      frame.removeEventListener('load', onLoad);
      frame.removeEventListener('error', onError);
      frame.remove();
    };
    function fail(error: Error): void {
      remove();
      reject(error);
    }
    function onAbort(): void {
      fail(new DOMException('Impresión cancelada.', 'AbortError'));
    }
    function onError(): void {
      fail(new Error('print_unavailable'));
    }
    function onLoad(): void {
      const frameWindow = frame.contentWindow;
      if (signal?.aborted || !frameWindow) {
        onError();
        return;
      }
      clearTimeout(loadTimer);
      // Past this point the print dialog belongs to the person who asked for it.
      signal?.removeEventListener('abort', onAbort);
      frameWindow.addEventListener('afterprint', () => setTimeout(remove, 0), { once: true });
      // Some browsers return from print() before the dialog closes: keep the frame meanwhile.
      removeTimer = window.setTimeout(remove, 120_000);
      try {
        frameWindow.focus();
        frameWindow.print();
        resolve();
      } catch {
        onError();
      }
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    frame.addEventListener('load', onLoad, { once: true });
    frame.addEventListener('error', onError, { once: true });
    // A local srcdoc that never loads must release the action so the person can retry.
    const loadTimer = window.setTimeout(() => fail(new Error('print_load_timeout')), 30_000);
    frame.srcdoc = html;
    document.body.appendChild(frame);
  });

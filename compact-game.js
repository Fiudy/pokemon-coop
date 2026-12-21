import { isRoomCode } from './room-code.js';
const popupFeatures = 'popup=yes,resizable=yes,scrollbars=yes,width=580,height=560';
const modes = {
  compact: 'Modo compacto nesta aba. O jogo continua na mesma sessão.',
  normal: 'Tamanho normal nesta aba.',
  child: 'Jogue na janela compacta. Esta aba não inicia outro jogo enquanto a janela estiver aberta.',
  blocked: 'O navegador não abriu a janela. O jogo pode ser iniciado em modo compacto nesta aba.',
  available: 'Você pode iniciar nesta aba ou abrir uma janela compacta redimensionável.',
  running: 'Com o jogo aberto, use o modo compacto nesta aba sem reiniciar.',
};

function compactUrl(location) {
  const current = new URL(location.href);
  const url = new URL('/', current);
  const code = current.searchParams.get('sala')?.toLowerCase();
  if (isRoomCode(code)) url.searchParams.set('sala', code);
  if (current.searchParams.get('rom') === 'manual') url.searchParams.set('rom', 'manual');
  url.searchParams.set('janela', 'compacta');
  return url;
}

export function attachCompactGame({
  button, windowButton, status, focusGame, document = globalThis.document, window = globalThis.window,
}) {
  const compactWindow = new URL(window.location.href).searchParams.get('janela') === 'compacta';
  const root = document.documentElement;
  let child = null;
  let opening = false;
  let gameRunning = false;
  windowButton.hidden = compactWindow;

  function liveChild() {
    if (child) {
      // The browser may close an auxiliary context at any time.
      try { if (child.closed) child = null; } catch { /* Keep the launcher guarded. */ }
    }
    return child;
  }

  function render(message) {
    const live = liveChild();
    windowButton.disabled = compactWindow || opening || gameRunning;
    button.setAttribute('aria-pressed', String(root.classList.contains('is-compact')));
    status.textContent = message ?? (live ? modes.child : gameRunning ? modes.running :
      root.classList.contains('is-compact') ? modes.compact : modes.available);
  }

  function setCompact(enabled, message) {
    root.classList.toggle('is-compact', enabled);
    render(message);
  }

  button.addEventListener('click', () => {
    const enabling = !root.classList.contains('is-compact');
    setCompact(enabling, enabling ? modes.compact : modes.normal);
    if (gameRunning) focusGame?.();
  });

  windowButton.addEventListener('click', () => {
    if (compactWindow || gameRunning || opening) return;
    const existing = liveChild();
    if (existing) {
      try { existing.focus(); } catch { /* Some browsers decline focus requests. */ }
      render();
      return;
    }
    opening = true;
    try {
      const url = compactUrl(window.location);
      // Use a named, same-origin window with its opener handle intact. There is
      // no secret in the target URL, and untrusted URLs are never navigated.
      const name = 'pokecoop-compact' + (url.searchParams.get('sala') ?? '');
      child = window.open(url.href, name, popupFeatures);
    } catch {
      child = null;
    } finally {
      opening = false;
    }
    if (!liveChild()) setCompact(true, modes.blocked);
    else render();
  });

  window.addEventListener('focus', () => render());
  setCompact(compactWindow);
  return {
    canStart() { return !opening && !liveChild(); },
    markStarting() {
      if (gameRunning || opening || liveChild()) return false;
      gameRunning = true;
      render();
      return true;
    },
    markIdle() {
      gameRunning = false;
      render();
    },
  };
}

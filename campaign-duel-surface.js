const WIDTH = 240;
const HEIGHT = 160;
const BYTES = WIDTH * HEIGHT * 4;

const keys = new Map([
  ['KeyZ', 0], ['KeyX', 1], ['ShiftLeft', 2], ['ShiftRight', 2], ['Enter', 3],
  ['ArrowRight', 4], ['ArrowLeft', 5], ['ArrowUp', 6], ['ArrowDown', 7], ['KeyW', 8], ['KeyQ', 9],
]);
const buttons = [
  [6, '↑', 'Cima'], [7, '↓', 'Baixo'], [5, '←', 'Esquerda'], [4, '→', 'Direita'],
  [0, 'A', 'Botão A'], [1, 'B', 'Botão B'], [3, 'Start', 'Start'], [2, 'Sel', 'Select'],
  [9, 'L', 'Botão L'], [8, 'R', 'Botão R'],
];
const endMessages = {
  cancelled: 'O amistoso foi encerrado. Sua campanha foi preservada.',
  campaign_disconnect: 'O outro jogador saiu. Sua campanha foi preservada.',
  connection_lost: 'A conexão com o amistoso caiu. Você pode voltar à campanha.',
  finished: 'Duelo encerrado. Seu progresso da campanha foi preservado.',
  engine_failed: 'Não foi possível preparar a arena.',
  join_timeout: 'O convite para o duelo expirou.',
  reconnect_timeout: 'O prazo para reconectar acabou.',
  startup_timeout: 'O tempo para preparar a arena acabou.',
  match_timeout: 'O tempo do duelo acabou.',
  server_closed: 'A sala encerrou o duelo.',
};
const css = `
.campaign-duel-surface {position:absolute;inset:0;z-index:20;display:block;
  min-width:0;min-height:0;background:#070d0c;color:#edf5ef;font:inherit;overscroll-behavior:contain}
.campaign-duel-surface__bar {position:absolute;inset:auto 4% 5%;z-index:1;display:flex;align-items:center;
  justify-content:space-between;gap:.4rem;padding:.38rem .6rem;color:#172f2a;background:#f7f1df;
  border:2px solid #325b54;box-shadow:0 0 0 2px #fcf9ef,0 2px 8px #0008;border-radius:.25rem}
.campaign-duel-surface[data-phase="running"] .campaign-duel-surface__bar {position:absolute;
  width:1px;height:1px;overflow:hidden;clip-path:inset(50%);padding:0;border:0;white-space:nowrap}
.campaign-duel-surface__bar p {margin:0;max-width:100%;font-size:clamp(.74rem,2vw,.9rem);line-height:1.3}
.campaign-duel-surface__canvas {display:block;min-width:0;min-height:0;width:100%;height:100%;object-fit:contain;
  margin:auto;background:#070d0c;image-rendering:pixelated}
.campaign-duel-surface__canvas:focus-visible,.campaign-duel-surface button:focus-visible {outline:2px solid #bbf9cb;outline-offset:-2px}
.campaign-duel-surface__hint {position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
.campaign-duel-surface__touch-exit {display:none}
.campaign-duel-surface__touch {display:none;grid-template-columns:repeat(10,minmax(0,1fr));gap:.18rem;touch-action:none}
.campaign-duel-surface button {max-width:100%;min-width:0}
.campaign-duel-surface__touch button {padding:.25rem .12rem;min-height:44px;touch-action:none;font-size:.72rem}
.campaign-duel-surface__touch button[data-held] {color:#13291b;background:#a5efb7;border-color:#a5efb7}
@media (pointer:coarse), (max-width:520px) {
  .campaign-duel-surface__hint {display:none}
  .campaign-duel-surface[data-phase="running"] .campaign-duel-surface__touch-exit:not([hidden]) {
    display:block;position:absolute;inset:3% 2% auto auto;z-index:3;min-height:44px;
    padding:.25rem .55rem;background:#14211efa;color:#f2faf4;font-size:.75rem;touch-action:manipulation
  }
  .campaign-duel-surface[data-phase="running"] .campaign-duel-surface__touch {display:grid;position:absolute;
  inset:auto 2% 3%;grid-template-columns:repeat(10,minmax(0,1fr));z-index:2}
.campaign-duel-surface__touch button {min-height:34px;background:#101d18da;color:#f2faf4;padding:.18rem 0}
  .campaign-duel-surface__bar button {font-size:.75rem;min-height:38px}
}
`;

function gamepadMask(win) {
  let pad;
  try {
    pad = Array.from(win.navigator?.getGamepads?.() || []).find(entry =>
      entry?.connected !== false && entry?.mapping === 'standard');
  } catch { return 0; }
  if (!pad) return 0;
  const down = index => pad.buttons[index]?.pressed;
  const x = pad.axes[0] ?? 0, y = pad.axes[1] ?? 0;
  const state = [down(0), down(1), down(8), down(9), down(15) || x > .55,
    down(14) || x < -.55, down(12) || y < -.55, down(13) || y > .55, down(5), down(4)];
  return state.reduce((mask, value, bit) => value ? mask | (1 << bit) : mask, 0);
}

function node(doc, tag, className, content) {
  const element = doc.createElement(tag);
  if (className) element.className = className;
  if (content) element.textContent = content;
  return element;
}

function frameBytes(frame) {
  if (frame instanceof ArrayBuffer) return frame.byteLength === BYTES ? new Uint8ClampedArray(frame) : null;
  if (ArrayBuffer.isView(frame) && frame.byteLength === BYTES) {
    return new Uint8ClampedArray(frame.buffer, frame.byteOffset, BYTES);
  }
  return null;
}

// The adapter owns connection and authentication; admission is never stored in the DOM.
export function attachCampaignDuelSurface({
  host, connect, suspendCampaign, resumeCampaign,
  document = globalThis.document, window = globalThis.window,
}) {
  let current, gate, destroyed = false;
  const active = match => current === match && !match.ended;

  function restore(match) {
    if (!match.suspended) return;
    match.suspended = false;
    gate = match;
    let resumed;
    try { resumed = resumeCampaign(match.lease); } catch { /* The caller owns recovery UI. */ }
    Promise.resolve(resumed).catch(() => {}).finally(() => { if (gate === match) gate = undefined; });
  }
  function status(match, message) {
    if (match.feedback.textContent !== message) match.feedback.textContent = message;
  }
  function send(match, next) {
    if (next === match.sent) return;
    match.sent = next;
    try { match.transport?.sendMask(next); } catch { /* Connection state belongs to the adapter. */ }
  }
  function compose(match) {
    if (!match.running) return;
    let mask = match.pad;
    for (const code of match.pressed) mask |= 1 << keys.get(code);
    for (const {bit} of match.pointers.values()) mask |= 1 << bit;
    send(match, mask);
  }
  function release(match, force = false) {
    match.pressed.clear();
    for (const {button} of match.pointers.values()) button.removeAttribute('data-held');
    match.pointers.clear();
    match.pad = 0;
    match.neutralPad = true;
    if (force && match.transport && match.sent === 0) {
      try { match.transport.sendMask(0); } catch { /* Already closing. */ }
    } else send(match, 0);
  }
  function closeTransport(match) {
    const transport = match.transport;
    match.transport = undefined;
    try { transport?.close(); } catch { /* Closing an already lost transport is harmless. */ }
  }
  function close() {
    const match = current;
    if (!match) return;
    current = undefined;
    match.running = false;
    release(match, true);
    closeTransport(match);
    match.cleanup();
    const restoreFocus = match.surface.contains(document.activeElement);
    match.surface.remove();
    if (restoreFocus && match.opener?.isConnected) match.opener.focus?.();
    if (match.suspended) restore(match);
  }
  function finish(match, reason) {
    if (!active(match)) return;
    match.running = false;
    match.ended = true;
    match.surface.dataset.phase = "ended";
    match.exit.hidden = false;
    match.touchExit.hidden = true;
    release(match);
    closeTransport(match);
    status(match, Object.hasOwn(endMessages, reason) ? endMessages[reason] : 'O duelo foi encerrado. Volte à campanha para continuar.');
  }
  function open(admission) {
    if (destroyed || current || gate || admission === undefined || admission === null) return false;
    const surface = node(document, 'section', 'campaign-duel-surface');
    surface.setAttribute('aria-label', 'Arena do duelo');
    surface.dataset.phase = "waiting";
    const style = node(document, 'style', '', css);
    const bar = node(document, 'div', 'campaign-duel-surface__bar');
    const feedback = node(document, 'p');
    feedback.setAttribute('role', 'status');
    const button = node(document, 'button', '', 'Voltar à campanha');
    button.type = 'button';
    bar.append(feedback, button);
    const canvas = node(document, 'canvas', 'campaign-duel-surface__canvas');
    canvas.width = WIDTH; canvas.height = HEIGHT; canvas.tabIndex = 0;
    canvas.setAttribute('aria-label', 'Tela do seu jogador na arena');
    const touch = node(document, 'div', 'campaign-duel-surface__touch');
    touch.setAttribute('role', 'group');
    touch.setAttribute('aria-label', 'Controles do duelo');
    const touchExit = node(document, 'button', 'campaign-duel-surface__touch-exit', 'Sair do duelo');
    touchExit.type = 'button';
    touchExit.hidden = true;
    const hint = node(document, 'p', 'campaign-duel-surface__hint',
      'Setas movem · Z: A · X: B · Enter: Start · Shift: Select · Q/W: L/R · Esc: sair do duelo');
    surface.append(style, bar, canvas, touch, hint, touchExit);
    const context = canvas.getContext('2d');
    if (!context || typeof window.ImageData !== 'function') return false;
    const match = {surface, feedback, canvas, exit:button, touchExit, opener:document.activeElement,
      pressed:new Set(), pointers:new Map(), sent:0, pad:0, neutralPad:true,
      running:false, focused:false, played:false, ended:false, inputFocused:document.hasFocus?.() ?? true,
    };
    current = gate = match;
    button.addEventListener('click', close);
    touchExit.addEventListener('click', () => { if (active(match) && match.running) close(); });
    host.append(surface);
    status(match, 'Guardando sua posição antes do duelo.');
    canvas.addEventListener('focusout', event => { if (!surface.contains(event.relatedTarget)) release(match); });
    for (const [bit, text, label] of buttons) {
      const control = node(document, 'button', '', text);
      control.type = 'button'; control.dataset.gbaKey = String(bit);
      control.setAttribute('aria-label', label);
      const down = event => {
        if (!active(match) || !match.running || (event.button !== 0 && event.button !== -1)) return;
        event.preventDefault();
        control.focus();
        try { control.setPointerCapture?.(event.pointerId); } catch { /* A released pointer may disappear. */ }
        match.pointers.set(event.pointerId, {bit, button:control});
        control.setAttribute('data-held', '');
        compose(match);
      };
      const up = event => {
        if (!match.pointers.delete(event.pointerId)) return;
        if (![...match.pointers.values()].some(value=>value.button===control)) control.removeAttribute('data-held');
        compose(match);
      };
      control.addEventListener('pointerdown', down);
      for (const type of ['pointerup','pointercancel','lostpointercapture']) control.addEventListener(type, up);
      touch.append(control);
    }

    const keyboard = event => {
      if (current !== match || !match.inputFocused) return;
      if (event.type === 'keydown' && !event.repeat && !event.metaKey && !event.ctrlKey && !event.altKey &&
          (event.code === 'Escape' || (match.ended && ['KeyZ','KeyX','Enter'].includes(event.code)))) {
        event.preventDefault();
        event.stopImmediatePropagation();
        close();
        return;
      }
      if (!active(match) || !keys.has(event.code)) return;
      const edited = event.target?.closest?.('button,a,input,select,textarea,[contenteditable=true]');
      if (event.type === 'keydown' && (event.metaKey || event.ctrlKey || event.altKey ||
          (edited && (!touch.contains(edited) || event.code === 'Enter')))) return;
      if (event.type === 'keyup' && edited && !match.pressed.has(event.code)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.type === 'keyup') match.pressed.delete(event.code);
      else if (match.running && !event.repeat) match.pressed.add(event.code);
      compose(match);
    };
    const blur = () => { match.inputFocused = false; release(match); };
    const focus = () => { match.inputFocused = true; };
    const visibility = () => { if (document.hidden) release(match); };
    const unload = () => close();
    window.addEventListener('keydown', keyboard, true);
    window.addEventListener('keyup', keyboard, true);
    window.addEventListener('blur', blur);
    window.addEventListener('focus', focus);
    window.addEventListener('pagehide', unload);
    document.addEventListener('visibilitychange', visibility);
    let raf;
    function poll() {
      if (current !== match) return;
      if (match.ended && match.inputFocused && !document.hidden) {
        const sampled = gamepadMask(window);
        if (!sampled) match.neutralPad = false;
        if (!match.neutralPad && (sampled & 3)) { close(); return; }
      } else if (match.running && match.inputFocused && !document.hidden) {
        const sampled = gamepadMask(window);
        if (!sampled) match.neutralPad = false;
        match.pad = match.neutralPad ? 0 : sampled;
        compose(match);
      }
      raf = window.requestAnimationFrame?.(poll);
    }
    raf = window.requestAnimationFrame?.(poll);
    match.cleanup = () => {
      window.cancelAnimationFrame?.(raf);
      window.removeEventListener('keydown', keyboard, true);
      window.removeEventListener('keyup', keyboard, true);
      window.removeEventListener('blur', blur);
      window.removeEventListener('focus', focus);
      window.removeEventListener('pagehide', unload);
      document.removeEventListener('visibilitychange', visibility);
    };

    function onState(state) {
      if (!active(match) || !state) return;
      match.running = state.running === true;
      match.surface.dataset.phase = match.running ? "running" : "waiting";
      match.exit.hidden = match.running;
      match.touchExit.hidden = !match.running;
      if (!match.running) release(match);
      if (match.running) {
        match.played = true;
        status(match, 'Duelo em andamento. Cada jogador controla o seu time.');
        if (!match.focused) {
          match.focused = true;
          canvas.focus({preventScroll:true});
        }
      } else if (['connection', 'reconnect', 'reconnecting'].includes(state.waiting)) {
        status(match, 'Conexão perdida. Tentando reconectar.');
      } else if (state.waiting === 'engine') {
        status(match, 'Preparando a arena do FireRed.');
      } else if (match.played) {
        status(match, 'Duelo pausado. Aguardando o parceiro voltar.');
      } else {
        status(match, 'Aguardando o parceiro na arena.');
      }
    }
    function onFrame(frame) {
      if (!active(match) || !match.running) return;
      const bytes = frameBytes(frame);
      if (bytes) context.putImageData(new window.ImageData(bytes, WIDTH, HEIGHT), 0, 0);
    }
    function connected(lease) {
      match.suspended = true;
      match.lease = lease;
      if (current !== match) { restore(match); return; }
      if (gate === match) gate = undefined;
      status(match, 'Conectando à arena.');
      try {
        const transport = connect({
          admission, onState, onFrame,
          onEnd: detail => finish(match, typeof detail === 'string' ? detail : detail?.reason),
        });
        if (!transport || typeof transport.sendMask !== 'function' || typeof transport.close !== 'function') {
          throw new TypeError('Invalid duel transport');
        }
        match.transport = transport;
        if (!active(match)) closeTransport(match);
      } catch { finish(match, 'engine_failed'); }
    }
    function suspendFailed() {
      if (gate === match) gate = undefined;
      if (!active(match)) return;
      match.ended = true;
      match.surface.dataset.phase = "ended";
      match.exit.hidden = false;
      status(match, 'Não foi possível preparar a campanha para o duelo.');
    }
    try { Promise.resolve(suspendCampaign()).then(connected, suspendFailed); }
    catch { suspendFailed(); }
    return true;
  }

  return {
    open, close,
    get active() { return Boolean(current); },
    destroy() { destroyed = true; close(); },
  };
}

const messages = {
  unsupported: 'Seu navegador não oferece janela flutuante para este jogo.',
  waiting: 'Abra o jogo para usar a janela flutuante.',
  ready: 'Na janela flutuante só aparece a imagem. Continue usando os controles nesta aba.',
  opening: 'Preparando a imagem da janela flutuante…',
  active: 'Janela flutuante aberta. Os controles continuam nesta aba.',
  timeout: 'A imagem não ficou pronta. Volte ao jogo e tente novamente.',
  failed: 'Não foi possível abrir a janela flutuante. Continue jogando nesta aba.',
  closeFailed: 'Não foi possível fechar a janela flutuante por aqui. Feche pela própria janela.',
};

function stopTracks(stream) {
  for (const track of stream?.getTracks() ?? []) track.stop();
}

export function attachEmulatorPip({
  button, status, getCanvas, document = globalThis.document, window = globalThis.window,
}) {
  let session = null;
  let destroyed = false;

  const browserSupportsPip = () => document.pictureInPictureEnabled === true &&
    typeof document.exitPictureInPicture === 'function';
  const currentCanvas = (canvas = getCanvas()) => {
    return canvas?.width > 0 && canvas.height > 0 &&
      typeof canvas.captureStream === 'function' ? canvas : null;
  };
  function render(message) {
    const source=getCanvas();
    const browserReady=browserSupportsPip() && (!source || typeof source.captureStream === 'function');
    button.disabled = destroyed || !browserReady || !currentCanvas(source) ||
      Boolean(session && session.phase !== 'open');
    button.setAttribute('aria-pressed', String(session?.phase === 'open'));
    status.textContent = message ?? (session?.phase === 'open' ? messages.active :
      session ? messages.opening : !browserReady ? messages.unsupported :
      currentCanvas(source) ? messages.ready : messages.waiting);
  }
  function release(candidate) {
    if (candidate.released) return;
    candidate.released = true;
    candidate.cancelReady?.();
    candidate.video.removeEventListener('leavepictureinpicture', candidate.onLeave);
    stopTracks(candidate.stream);
    candidate.video.pause();
    candidate.video.srcObject = null;
    candidate.video.remove();
  }
  async function exitIfOwned(candidate) {
    if (document.pictureInPictureElement === candidate.video) {
      await document.exitPictureInPicture();
    }
  }
  function clear(candidate, message) {
    if (session === candidate) session = null;
    release(candidate);
    render(message);
  }
  function abandon(candidate) {
    clear(candidate);
    // A stale in-flight request can resolve after this; open() also checks ownership.
    void exitIfOwned(candidate).catch(() => {});
  }
  function refresh() {
    if (destroyed) return;
    if (session && currentCanvas() !== session.canvas) {
      abandon(session);
      return;
    }
    render();
  }
  function readyVideo(candidate) {
    const {video} = candidate;
    return new Promise((resolve, reject) => {
      let done = false;
      let timeout;
      function finish(error) {
        if (done) return;
        done = true;
        window.clearTimeout(timeout);
        video.removeEventListener('loadedmetadata', onReady);
        video.removeEventListener('loadeddata', onReady);
        video.removeEventListener('error', onError);
        candidate.cancelReady = null;
        if (error) reject(error);
        else resolve();
      }
      function onReady() {
        if (video.readyState >= 1 && video.videoWidth > 0) finish();
      }
      function onError() { finish(new Error('Captured video could not be played')); }
      candidate.cancelReady = () => finish();
      video.addEventListener('loadedmetadata', onReady);
      video.addEventListener('loadeddata', onReady);
      video.addEventListener('error', onError);
      timeout = window.setTimeout(() => finish(new Error('PiP frame timeout')), 1700);
      // Start immediately in the click handler to retain transient browser activation.
      try { Promise.resolve(video.play()).then(onReady, onError); } catch { onError(); }
      onReady();
    });
  }

  async function open(canvas) {
    const video = document.createElement('video');
    if (typeof video.requestPictureInPicture !== 'function') {
      render(messages.unsupported);
      button.disabled = true;
      return;
    }
    video.muted = true;
    video.playsInline = true;
    video.setAttribute('aria-hidden', 'true');
    Object.assign(video.style, {position: 'fixed', width: '1px', height: '1px',
      left: '-10000px', top: '0', pointerEvents: 'none'});
    const candidate = {canvas, video, phase: 'opening', released: false, stream: null};
    candidate.onLeave = () => {
      if (session === candidate) clear(candidate);
    };
    video.addEventListener('leavepictureinpicture', candidate.onLeave);
    session = candidate;
    render();
    try {
      candidate.stream = canvas.captureStream(30);
      video.srcObject = candidate.stream;
      document.body.append(video);
      await readyVideo(candidate);
      if (session !== candidate || destroyed) return;
      await video.requestPictureInPicture();
      if (session !== candidate || destroyed) {
        await exitIfOwned(candidate);
        return;
      }
      candidate.phase = 'open';
      render();
    } catch (error) {
      if (session === candidate) clear(candidate,
        error?.message === 'PiP frame timeout' ? messages.timeout : messages.failed);
    }
  }

  async function click() {
    if (destroyed || !browserSupportsPip()) return;
    if (session?.phase === 'open') {
      const candidate = session;
      candidate.phase = 'closing';
      render();
      try {
        await exitIfOwned(candidate);
        if (session === candidate) clear(candidate);
      } catch {
        if (session === candidate) {
          candidate.phase = 'open';
          render(messages.closeFailed);
        }
      }
    } else if (!session) {
      const canvas = currentCanvas();
      if (canvas) await open(canvas);
    }
  }
  function pagehide() {
    if (session) abandon(session);
  }
  button.addEventListener('click', click);
  window.addEventListener('pagehide', pagehide);
  refresh();
  return {
    refresh,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      button.removeEventListener('click', click);
      window.removeEventListener('pagehide', pagehide);
      pagehide();
      render();
    },
  };
}

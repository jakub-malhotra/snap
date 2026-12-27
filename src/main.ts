import './ui/styles.css';
import { Engine } from './engine/Engine';

function renderStartupError(container: HTMLElement | null, error: unknown): void {
  const host = container ?? document.body;
  if (!host) return;

  const message =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : 'Unknown initialization error.';

  host.textContent = '';

  const wrap = document.createElement('div');
  wrap.className = 'snap-fatal';
  wrap.setAttribute('role', 'alert');

  const card = document.createElement('div');
  card.className = 'snap-fatal__card';

  const eyebrow = document.createElement('div');
  eyebrow.className = 'snap-fatal__eyebrow';
  eyebrow.textContent = 'STARTUP ERROR';

  const title = document.createElement('h1');
  title.className = 'snap-fatal__title';
  title.textContent = 'SNAP — RENDERER UNAVAILABLE';

  const desc = document.createElement('p');
  desc.className = 'snap-fatal__desc';
  desc.textContent =
    'SNAP could not initialize a WebGL rendering context. Please ensure hardware acceleration or WebGL is enabled in your browser and try again.';

  const detail = document.createElement('pre');
  detail.className = 'snap-fatal__detail';
  detail.textContent = message;

  const reloadBtn = document.createElement('button');
  reloadBtn.type = 'button';
  reloadBtn.className = 'snap-btn snap-btn--primary snap-fatal__btn';
  reloadBtn.textContent = 'Reload';
  reloadBtn.addEventListener('click', () => {
    window.location.reload();
  });

  card.append(eyebrow, title, desc, detail, reloadBtn);
  wrap.appendChild(card);
  host.appendChild(wrap);
}

const canvas = document.getElementById('game-canvas') as HTMLCanvasElement | null;
const uiRoot = document.getElementById('ui-root');

try {
  if (!canvas || !uiRoot) {
    throw new Error('SNAP failed to mount: missing #game-canvas or #ui-root');
  }

  const engine = new Engine(canvas, uiRoot);
  engine.start();

  window.addEventListener('beforeunload', () => {
    engine.dispose();
  });
} catch (err) {
  console.error('SNAP initialization failed:', err);
  renderStartupError(uiRoot, err);
}

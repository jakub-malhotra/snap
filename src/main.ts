import './ui/styles.css';
import { Engine } from './engine/Engine';

const canvas = document.getElementById('game-canvas') as HTMLCanvasElement | null;
const uiRoot = document.getElementById('ui-root');

if (!canvas || !uiRoot) {
  throw new Error('SNAP failed to mount: missing #game-canvas or #ui-root');
}

const engine = new Engine(canvas, uiRoot);
engine.start();

window.addEventListener('beforeunload', () => {
  engine.dispose();
});

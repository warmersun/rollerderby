import './style.css';
import { RollerDerbyGame } from './game';

const container = document.getElementById('game-container');
const hudRoot = document.getElementById('hud-root');

if (!container || !hudRoot) {
  throw new Error('Missing #game-container or #hud-root in index.html');
}

const game = new RollerDerbyGame(container, hudRoot);

window.addEventListener('beforeunload', () => {
  game.dispose();
});

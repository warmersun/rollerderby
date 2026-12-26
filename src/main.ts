import './style.css';
import { RollerDerbyGame } from './game';
import { mountClerkGate, type ClerkGateHandle } from './auth/clerkGate';

const container = document.getElementById('game-container');
const hudRoot = document.getElementById('hud-root');
const gateRoot = document.getElementById('auth-gate-root');
const userBadgeRoot = document.getElementById('clerk-user-badge');

if (!container || !hudRoot || !gateRoot || !userBadgeRoot) {
  throw new Error('Missing required root elements in index.html');
}

let game: RollerDerbyGame | null = null;
let gateHandle: ClerkGateHandle | null = null;

function mountGame(): void {
  if (game || !container || !hudRoot) return;
  game = new RollerDerbyGame(container, hudRoot);
}

function disposeGame(): void {
  if (!game) return;
  game.dispose();
  game = null;
}

void mountClerkGate({
  gateRoot,
  userBadgeRoot,
  onUnlocked: mountGame,
  onLocked: disposeGame,
}).then((handle) => {
  gateHandle = handle;
});

window.addEventListener('beforeunload', () => {
  gateHandle?.dispose();
  gateHandle = null;
  disposeGame();
});

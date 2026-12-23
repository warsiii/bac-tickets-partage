// Le panneau flottant du bac, posé sur la page de l'outil. Il ne lit rien de la page : il affiche le bac
// (une page de l'extension) dans un cadre de taille fixe, que tu déplaces ou réduis en pastille.
(() => {
  if (globalThis.__bacOverlay) return;

  const KEY = 'overlay';
  /** Taille fixe : la vue du panneau est dessinée pour elle. Plus petite seulement si l'écran l'est. */
  // Le logo : un bac de tri avec trois fiches rangées.
  const LOGO = `<svg class="logo" aria-hidden="true" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#14212b"/><rect x="15" y="14" width="12" height="9" rx="2" fill="#6b7a84"/><rect x="13" y="19" width="38" height="24" rx="3" fill="#6b7a84"/><rect x="26" y="20" width="12" height="9" rx="2" fill="#aab6bc"/><rect x="13" y="25" width="38" height="18" rx="3" fill="#aab6bc"/><rect x="37" y="26" width="12" height="9" rx="2" fill="#e9ede8"/><rect x="13" y="31" width="38" height="12" rx="3" fill="#e9ede8"/><path d="M8 37h48l-4.2 14.2A3 3 0 0 1 48.9 53H15.1a3 3 0 0 1-2.9-1.8z" fill="#f0b429"/></svg>`;
  const W = 360;
  const H = 420;
  const DEFAULT = { open: false, min: false, x: null, y: 80 };
  let state = { ...DEFAULT };
  /** Un ticket en cours : le bac se réduit à un bandeau de cette hauteur. null : taille normale. */
  const SMALL = 'overlaySmall';
  let small = null;

  // Un panneau d'avant la mise à jour reste sur la page : le nouveau prend sa place.
  document.querySelectorAll('[data-bac-tickets]').forEach((old) => old.remove());
  const host = document.createElement('div');
  host.setAttribute('data-bac-tickets', '');
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `
    <style>
      :host { all: initial; }
      .box { box-sizing: border-box; position: fixed; z-index: 2147483647; display: flex; flex-direction: column; background: #f4f6f7;
        border: 1px solid #b9c4cc; border-radius: 12px; box-shadow: 0 12px 32px rgba(20, 33, 43, 0.28);
        overflow: hidden; }
      .bar { display: flex; align-items: center; gap: 6px; padding: 6px 8px 6px 12px; background: #14212b; color: #fff;
        font: 600 13px/1.2 system-ui, sans-serif; cursor: grab; user-select: none; touch-action: none; }
      .bar.dragging { cursor: grabbing; }
      .title { flex: 1; display: flex; align-items: center; gap: 8px; }
      .logo { width: 20px; height: 20px; flex-shrink: 0; display: block; }
      .bar button { all: unset; cursor: pointer; width: 26px; height: 24px; border-radius: 6px; text-align: center;
        font: 600 16px/24px system-ui, sans-serif; color: #fff; }
      .bar button:hover, .bar button:focus-visible { background: rgba(255, 255, 255, 0.16); outline: none; }
      iframe { flex: 1; min-height: 0; width: 100%; border: 0; background: #f4f6f7; }
      .box.dragging iframe { pointer-events: none; }
      .bubble { all: unset; position: fixed; z-index: 2147483647; cursor: pointer; display: flex; align-items: center; gap: 7px; padding: 6px 13px 6px 7px; border-radius: 999px;
        background: #14212b; color: #fff; font: 600 13px/1 system-ui, sans-serif; box-shadow: 0 6px 18px rgba(20, 33, 43, 0.3); }
      .bubble:focus-visible { outline: 3px solid #f2b705; }
      .stale { margin: 0; padding: 16px; font: 14px/1.45 system-ui, sans-serif; color: #14212b; }
      [hidden] { display: none !important; }
    </style>
    <div class="box" role="dialog" aria-label="Bac de tickets" hidden>
      <div class="bar"><span class="title">${LOGO}Bac de tickets</span>
        <button class="min" type="button" aria-label="Réduire le bac" title="Réduire">–</button>
        <button class="close" type="button" aria-label="Fermer le bac" title="Fermer">×</button>
      </div>
      <iframe title="Bac de tickets"></iframe>
    </div>
    <button class="bubble" type="button" hidden>${LOGO}Bac</button>`;
  const box = root.querySelector('.box');
  const bar = root.querySelector('.bar');
  const frame = root.querySelector('iframe');
  const bubble = root.querySelector('.bubble');

  // Après une mise à jour de l'extension, ce panneau-ci n'a plus accès à elle : il le dit au lieu de planter.
  const alive = () => {
    try { return !!chrome.runtime?.id; } catch { return false; }
  };
  let stale = false;
  function goStale() {
    if (stale) return;
    stale = true;
    const note = document.createElement('p');
    note.className = 'stale';
    note.textContent = 'Le bac a été mis à jour. Recharge la page (F5) pour le retrouver.';
    frame.replaceWith(note);
    state.min = false;
    small = null;
    apply();
  }
  // Le panneau le voit tout seul, sans attendre un clic.
  const watch = setInterval(() => {
    if (!alive()) {
      clearInterval(watch);
      goStale();
    }
  }, 2000);
  const save = () => {
    if (!alive()) return goStale();
    chrome.storage.local.set({ [KEY]: state }).catch(goStale);
  };
  const clamp = (v, max) => Math.max(0, Math.min(v, Math.max(0, max)));

  function place() {
    const w = Math.min(W, innerWidth - 16);
    // 2 : le trait du cadre, en haut et en bas.
    const h = Math.min(small ? bar.offsetHeight + small + 2 : H, innerHeight - 16);
    const x = clamp(state.x ?? innerWidth - w - 16, innerWidth - w);
    const y = clamp(state.y, innerHeight - h);
    Object.assign(box.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` });
    Object.assign(bubble.style, { left: `${clamp(x + w - 70, innerWidth - 70)}px`, top: `${y}px` });
  }

  function apply() {
    if (state.open && !host.isConnected) document.documentElement.append(host);
    // Le bac ne se charge qu'une fois ouvert, puis reste chargé quand il est réduit.
    if (stale) {
      box.hidden = !state.open;
      bubble.hidden = true;
      return place();
    }
    if (state.open && !frame.src) frame.src = chrome.runtime.getURL('index.html?compact');
    box.hidden = !state.open || state.min;
    bubble.hidden = !state.open || !state.min;
    place();
  }

  // Déplacer : on tire la barre du haut.
  bar.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    const start = { px: e.clientX, py: e.clientY, x: box.offsetLeft, y: box.offsetTop };
    bar.setPointerCapture(e.pointerId);
    box.classList.add('dragging');
    bar.classList.add('dragging');
    const move = (ev) => {
      state.x = clamp(start.x + ev.clientX - start.px, innerWidth - box.offsetWidth);
      state.y = clamp(start.y + ev.clientY - start.py, innerHeight - box.offsetHeight);
      place();
    };
    const up = () => {
      bar.removeEventListener('pointermove', move);
      box.classList.remove('dragging');
      bar.classList.remove('dragging');
      save();
    };
    bar.addEventListener('pointermove', move);
    bar.addEventListener('pointerup', up, { once: true });
    bar.addEventListener('pointercancel', up, { once: true });
  });

  root.querySelector('.min').addEventListener('click', () => { state.min = true; save(); apply(); bubble.focus(); });
  bubble.addEventListener('click', () => { state.min = false; save(); apply(); });
  root.querySelector('.close').addEventListener('click', () => { state.open = false; save(); apply(); });
  addEventListener('resize', place);
  // Seul le cadre du bac peut changer la hauteur, pas la page.
  addEventListener('message', (e) => {
    if (stale || e.source !== frame.contentWindow || !e.data || !('bacHeight' in e.data)) return;
    const next = Number.isFinite(e.data.bacHeight) && e.data.bacHeight >= 40 ? Math.min(H, Math.round(e.data.bacHeight)) : null;
    if (next === small) return;
    small = next;
    place();
    // Retenu pour la page suivante : le bac s'y ouvre tout de suite à la bonne taille.
    if (alive()) chrome.storage.local.set({ [SMALL]: small }).catch(goStale);
  });

  // Un autre onglet ouvre, ferme ou déplace le bac : celui-ci suit.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (!alive()) return goStale();
    if (area !== 'local' || !changes[KEY]) return;
    const next = { ...DEFAULT, ...changes[KEY].newValue };
    // Son propre enregistrement revient ici aussi : on ne repose rien s'il n'a pas changé.
    if (JSON.stringify(next) === JSON.stringify(state)) return;
    state = next;
    apply();
  });

  // L'état retenu (ouvert, place, taille) se lit d'abord ; un clic sur l'icône passe ensuite.
  const ready = chrome.storage.local.get([KEY, SMALL]).then((saved) => {
    const { w, h, ...kept } = saved[KEY] ?? {};
    state = { ...DEFAULT, ...kept };
    small = saved[SMALL] ?? null;
    apply();
  });

  globalThis.__bacOverlay = {
    show: () => ready.then(() => { state.open = true; state.min = false; save(); apply(); }),
    toggle: () => ready.then(() => { state.open = !state.open || state.min; state.min = false; save(); apply(); }),
  };
})();

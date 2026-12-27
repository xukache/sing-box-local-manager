(() => {
  const THEME_KEY = 'sing-box-manager-theme';
  const SKIN_KEY = 'sing-box-manager-skin';
  const FONT_KEY = 'sing-box-manager-font';
  const SKINS = [
    { id: 'newyear', name: '暖窗新岁', en: 'New Year', note: '治愈毛玻璃 · 同窗昼夜壁纸', noteEn: 'Frosted glass · Day and night scenes', swatches: ['#fbe9dc', '#c9523b', '#f2c572'], font: "'LXGW WenKai','Segoe UI','Microsoft YaHei UI',sans-serif" },
    { id: 'paper', name: '宣纸', en: 'Paper', note: '宋体标题 · 直角 · 纸感', noteEn: 'Square corners · Paper texture', swatches: ['#fcfaf5', '#24211c', '#a9432e'], font: "'Songti SC','Source Han Serif SC','LXGW WenKai',SimSun,serif" },
    { id: 'nord', name: '极夜', en: 'Nord', note: '冷灰蓝 · 浮动侧栏 · 柔角', noteEn: 'Cool blues · Floating sidebar', swatches: ['#eef2f6', '#2e3440', '#4c7397'], font: "'LXGW WenKai','Segoe UI Variable','Segoe UI',sans-serif" },
    { id: 'solar', name: '纸草', en: 'Solarized', note: '暖米纸 · 青绿 · 等宽细节', noteEn: 'Warm paper · Teal accents', swatches: ['#fdf6e3', '#10323a', '#1f7f76'], font: "'LXGW WenKai','Segoe UI',sans-serif" },
    { id: 'tokyo', name: '夜行', en: 'Tokyo Night', note: '深蓝夜 · 微光 · 大圆角', noteEn: 'Midnight blue · Soft glow', swatches: ['#1a1b26', '#7aa2f7', '#bb9af7'], font: "'LXGW WenKai','Segoe UI Variable','Segoe UI',sans-serif" },
    { id: 'catppuccin', name: '奶油', en: 'Catppuccin', note: '奶油底 · 紫调 · 圆润卡片', noteEn: 'Pastels · Rounded cards', swatches: ['#eff1f5', '#8839ef', '#40a02b'], font: "'LXGW WenKai','Segoe UI',sans-serif" },
    { id: 'rose', name: '玫瑰灰', en: 'Rosé Pine', note: '雾玫瑰 · 衬线 · 编辑留白', noteEn: 'Dusty rose · Open spacing', swatches: ['#faf4ed', '#575279', '#907aa9'], font: "Georgia,'Songti SC','LXGW WenKai',serif" },
    { id: 'clay', name: '陶土', en: 'Clay', note: '暖陶土 · 无边框 · 宽留白', noteEn: 'Warm clay · Open spacing', swatches: ['#f4eee6', '#a14c36', '#6f7f63'], font: "'LXGW WenKai','Segoe UI','Microsoft YaHei UI',sans-serif" },
    { id: 'classic', name: '经典', en: 'Classic', note: '原版绿 · 紧凑 · 霞鹜文楷', noteEn: 'Original green · Compact layout', swatches: ['#ffffff', '#237858', '#f6f8f7'], font: "'LXGW WenKai','Segoe UI','Microsoft YaHei UI',sans-serif" },
  ];
  const ids = new Set(SKINS.map(skin => skin.id));
  const root = document.documentElement;
  const query = window.matchMedia('(prefers-color-scheme: dark)');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const read = key => { try { return localStorage.getItem(key); } catch { return null; } };
  const write = (key, value) => { try { if (value == null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch {} };
  const sanitizeFont = value => String(value ?? '').replace(/["'\\;{}<>]/g, '').trim().slice(0, 60);
  const effective = preference => preference === 'system' ? (query.matches ? 'dark' : 'light') : preference;
  let preference = ['light', 'dark'].includes(read(THEME_KEY)) ? read(THEME_KEY) : 'system';
  let skin = ids.has(read(SKIN_KEY)) ? read(SKIN_KEY) : 'classic';
  let font = sanitizeFont(read(FONT_KEY));
  let activeTransition = null;
  let fallbackTimer = 0;

  const applyMode = () => {
    const mode = effective(preference);
    root.dataset.theme = mode;
    const meta = document.querySelector('meta[name="color-scheme"]');
    if (meta) meta.content = mode;
    return mode;
  };
  const applySkin = () => { root.dataset.skin = skin; };
  const applyFont = () => {
    if (font) {
      const stack = `"${font}", var(--font-default)`;
      root.style.setProperty('--font-ui', stack);
      root.style.setProperty('--font-heading', stack);
    } else {
      root.style.removeProperty('--font-ui');
      root.style.removeProperty('--font-heading');
    }
  };
  const notify = () => window.dispatchEvent(new CustomEvent('themechange'));

  const resolveOrigin = source => {
    if (source && typeof source.getBoundingClientRect === 'function') {
      const rect = source.getBoundingClientRect();
      if (rect.width > 0 || rect.height > 0) {
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      }
    }
    if (source && typeof source.x === 'number' && typeof source.y === 'number') {
      return { x: source.x, y: source.y };
    }
    return { x: window.innerWidth / 2, y: window.innerHeight / 2 };
  };

  const runTransition = (commit, source) => {
    const canViewTransition = typeof document.startViewTransition === 'function' && document.visibilityState === 'visible';
    if (!canViewTransition) {
      clearTimeout(fallbackTimer);
      root.classList.add('theme-switching');
      commit();
      fallbackTimer = window.setTimeout(() => { root.classList.remove('theme-switching'); }, reducedMotion.matches ? 180 : 360);
      return;
    }
    if (activeTransition && typeof activeTransition.skipTransition === 'function') {
      try { activeTransition.skipTransition(); } catch {}
    }
    const reduced = reducedMotion.matches;
    root.dataset.themeTransition = reduced ? 'fade' : 'radial';
    let transition;
    try {
      transition = document.startViewTransition(() => { commit(); });
    } catch {
      delete root.dataset.themeTransition;
      commit();
      return;
    }
    activeTransition = transition;
    if (!reduced) {
      const { x, y } = resolveOrigin(source);
      const endRadius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
      transition.ready.then(() => {
        if (activeTransition !== transition) return;
        root.animate(
          { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${endRadius}px at ${x}px ${y}px)`] },
          { duration: 520, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', pseudoElement: '::view-transition-new(root)' }
        );
      }).catch(() => {});
    }
    transition.finished.finally(() => {
      if (activeTransition === transition) {
        activeTransition = null;
        delete root.dataset.themeTransition;
      }
    });
  };

  applyMode();
  applySkin();
  applyFont();
  query.addEventListener('change', () => {
    if (preference === 'system') runTransition(() => { applyMode(); notify(); });
  });

  window.managerTheme = {
    skins: SKINS,
    get preference() { return preference; },
    get effective() { return effective(preference); },
    get skin() { return skin; },
    get font() { return font; },
    fontOf(id) { return root.lang === 'en' ? 'var(--font-default)' : SKINS.find(item => item.id === id)?.font ?? ''; },
    set(next, source) {
      const prevEffective = effective(preference);
      preference = ['light', 'dark'].includes(next) ? next : 'system';
      write(THEME_KEY, preference === 'system' ? null : preference);
      if (effective(preference) === prevEffective) { applyMode(); notify(); return; }
      runTransition(() => { applyMode(); notify(); }, source);
    },
    setSkin(next, source) {
      if (!ids.has(next) || next === skin) return;
      skin = next;
      write(SKIN_KEY, skin === 'classic' ? null : skin);
      runTransition(() => { applySkin(); notify(); }, source);
    },
    setFont(next) {
      font = sanitizeFont(next);
      write(FONT_KEY, font || null);
      applyFont(); notify();
    },
    toggle(source) { this.set(effective(this.preference) === 'dark' ? 'light' : 'dark', source); },
  };
})();

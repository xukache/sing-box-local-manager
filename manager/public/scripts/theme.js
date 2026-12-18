(() => {
  const THEME_KEY = 'sing-box-manager-theme';
  const SKIN_KEY = 'sing-box-manager-skin';
  const FONT_KEY = 'sing-box-manager-font';
  const SKINS = [
    { id: 'paper', name: '宣纸', en: 'Paper', note: '宋体标题 · 直角 · 纸感', swatches: ['#fcfaf5', '#24211c', '#a9432e'], font: "'Songti SC','Source Han Serif SC',SimSun,serif" },
    { id: 'nord', name: '极夜', en: 'Nord', note: '冷灰蓝 · 浮动侧栏 · 柔角', swatches: ['#eef2f6', '#2e3440', '#4c7397'], font: "'Segoe UI Variable','Segoe UI',sans-serif" },
    { id: 'solar', name: '纸草', en: 'Solarized', note: '暖米纸 · 青绿 · 等宽细节', swatches: ['#fdf6e3', '#10323a', '#1f7f76'], font: "'Segoe UI',sans-serif" },
    { id: 'tokyo', name: '夜行', en: 'Tokyo Night', note: '深蓝夜 · 微光 · 大圆角', swatches: ['#1a1b26', '#7aa2f7', '#bb9af7'], font: "'Segoe UI Variable','Segoe UI',sans-serif" },
    { id: 'catppuccin', name: '奶油', en: 'Catppuccin', note: '奶油底 · 紫调 · 圆润卡片', swatches: ['#eff1f5', '#8839ef', '#40a02b'], font: "'Segoe UI',sans-serif" },
    { id: 'rose', name: '玫瑰灰', en: 'Rosé Pine', note: '雾玫瑰 · 衬线 · 编辑留白', swatches: ['#faf4ed', '#575279', '#907aa9'], font: "Georgia,'Songti SC',serif" },
    { id: 'clay', name: '陶土', en: 'Clay', note: '暖陶土 · 无边框 · 宽留白', swatches: ['#f4eee6', '#a14c36', '#6f7f63'], font: "'Segoe UI','Microsoft YaHei UI',sans-serif" },
    { id: 'classic', name: '经典', en: 'Classic', note: '原版绿 · 紧凑 · 系统无衬线', swatches: ['#ffffff', '#237858', '#f6f8f7'], font: "'Segoe UI','Microsoft YaHei UI',sans-serif" },
  ];
  const ids = new Set(SKINS.map(skin => skin.id));
  const root = document.documentElement;
  const query = window.matchMedia('(prefers-color-scheme: dark)');
  const read = key => { try { return localStorage.getItem(key); } catch { return null; } };
  const write = (key, value) => { try { if (value == null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch {} };
  const sanitizeFont = value => String(value ?? '').replace(/["'\\;{}<>]/g, '').trim().slice(0, 60);
  const effective = preference => preference === 'system' ? (query.matches ? 'dark' : 'light') : preference;
  let preference = ['light', 'dark'].includes(read(THEME_KEY)) ? read(THEME_KEY) : 'system';
  let skin = ids.has(read(SKIN_KEY)) ? read(SKIN_KEY) : 'classic';
  let font = sanitizeFont(read(FONT_KEY));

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
      const stack = `"${font}", "Microsoft YaHei UI", sans-serif`;
      root.style.setProperty('--font-ui', stack);
      root.style.setProperty('--font-heading', stack);
    } else {
      root.style.removeProperty('--font-ui');
      root.style.removeProperty('--font-heading');
    }
  };
  const notify = () => window.dispatchEvent(new CustomEvent('themechange'));

  applyMode();
  applySkin();
  applyFont();
  query.addEventListener('change', () => { if (preference === 'system') { applyMode(); notify(); } });

  window.managerTheme = {
    skins: SKINS,
    get preference() { return preference; },
    get effective() { return effective(preference); },
    get skin() { return skin; },
    get font() { return font; },
    fontOf(id) { return SKINS.find(item => item.id === id)?.font ?? ''; },
    set(next) {
      preference = ['light', 'dark'].includes(next) ? next : 'system';
      write(THEME_KEY, preference === 'system' ? null : preference);
      applyMode(); notify();
    },
    setSkin(next) {
      if (!ids.has(next)) return;
      skin = next;
      write(SKIN_KEY, skin === 'classic' ? null : skin);
      applySkin(); notify();
    },
    setFont(next) {
      font = sanitizeFont(next);
      write(FONT_KEY, font || null);
      applyFont(); notify();
    },
    toggle() { this.set(effective(this.preference) === 'dark' ? 'light' : 'dark'); },
  };
})();

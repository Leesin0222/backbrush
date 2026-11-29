import { CATEGORY_LABELS, ALGORITHMS, ALGORITHM_MAP, algorithmParams } from '../engine/dither';
import { EFFECTS, EFFECT_MAP } from '../engine/effects';
import { BUILTIN_PALETTES, extractPalette, paletteToHexFile, parsePalette, sortByLuma } from '../engine/palette';
import { DEFAULT_ADJUST } from '../engine/adjust';
import { DEFAULT_ANIMATION, type Settings } from '../engine/settings';
import { EASES, pathLabel, type Ease } from '../engine/keyframes';
import type { ParamDef, ParamValue, Params } from '../engine/params';
import type { App } from './app';
import { paramControl, rangeRow, segmented, selectRow, toggleRow } from './controls';
import { paletteAse, paletteGpl } from '../engine/palette-files';
import { baseName, download, h, pickFiles, popupMenu, toast } from './dom';
import { FORMATS } from './exporter';
import { t } from './i18n';
import { fx } from './presets';

type Section = { id: string; title: string; badge?: string; body: () => (HTMLElement | null)[] };

export function buildSidebar(app: App): HTMLElement[] {
  const tracks = Object.keys(app.s.keyframes).length;
  const sections: Section[] = [
    { id: 'source', title: 'Source', body: () => sourceSection(app) },
    { id: 'adjust', title: 'Adjust', body: () => adjustSection(app) },
    { id: 'dither', title: 'Dither', badge: ALGORITHM_MAP.get(app.s.dither.algorithm)?.name, body: () => ditherSection(app) },
    { id: 'palette', title: 'Palette', badge: t('{n} colors', { n: app.s.palette.colors.length }), body: () => paletteSection(app) },
    { id: 'mask', title: 'Mask', badge: app.mask.active ? t('on') : undefined, body: () => maskSection(app) },
    { id: 'effects', title: 'Effects', badge: app.s.effects.length ? String(app.s.effects.length) : undefined, body: () => effectsSection(app) },
    { id: 'animation', title: 'Animation', badge: app.animated ? t('live') : undefined, body: () => animationSection(app) },
    { id: 'keyframes', title: 'Keyframes', badge: tracks ? t('{n} tracks', { n: tracks }) : undefined, body: () => keyframesSection(app) },
    { id: 'export', title: 'Export', body: () => exportSection(app) },
  ];
  return sections.map((sec) => {
    const d = h(
      'details',
      { class: 'section', open: app.ui.open.has(sec.id), 'data-id': sec.id },
      h('summary', {}, h('span', { class: 'title' }, t(sec.title)), sec.badge ? h('span', { class: 'badge' }, sec.badge) : null),
      h('div', { class: 'section-body' }, ...sec.body()),
    );
    d.addEventListener('toggle', () => (d.open ? app.ui.open.add(sec.id) : app.ui.open.delete(sec.id)));
    return d;
  });
}

const set = (app: App, fn: (s: Settings) => void, structural = false) => app.store.update(fn, structural ? 'structure' : 'value');
const hint = (text: string, cls = 'hint') => h('p', { class: cls }, t(text));
const compact = (list: (HTMLElement | null | false)[]) => list.filter(Boolean) as HTMLElement[];

/** Range control bound to a keyframeable settings path. */
function kfRange(
  app: App,
  path: string,
  o: { label: string; value: number; min: number; max: number; step: number; def?: number; unit?: string; hint?: string },
  setStatic: (s: Settings, v: number) => void,
): HTMLElement {
  return rangeRow({
    ...o,
    value: app.kf.display(path, o.value),
    kf: app.kf.hooks(path),
    onInput: (v) => app.kf.set(path, v, (s) => setStatic(s, v)),
  });
}

/** ParamDef control; numeric ranges are keyframeable through `path`. Hidden when `showIf` says so. */
function param(
  app: App,
  path: string,
  def: ParamDef,
  all: Params,
  write: (s: Settings, v: ParamValue) => void,
  structural = false,
): HTMLElement | null {
  if (def.showIf && !def.showIf(all)) return null;
  const value = all[def.key];
  if (def.type === 'range') {
    const v = typeof value === 'number' ? value : def.default;
    return paramControl(def, app.kf.display(path, v), (nv) => app.kf.set(path, nv as number, (s) => write(s, nv)), app.kf.hooks(path));
  }
  // selects can reveal other params (showIf), so they rebuild the panel
  return paramControl(def, value, (nv) => set(app, (s) => write(s, nv), structural || def.type === 'select'));
}

function sourceSection(app: App): HTMLElement[] {
  const src = app.source;
  const proc = src.processSize(app.s.pixelSize, app.ui.maxSize);
  return compact([
    h(
      'div',
      { class: 'btn-row' },
      h('button', { class: 'btn', onclick: () => app.openFile() }, t('Open…')),
      h('button', { class: 'btn', onclick: () => app.startCamera() }, t('Camera')),
      h('button', { class: 'btn ghost', onclick: () => app.loadDemo() }, t('Demo')),
    ),
    h('button', { class: 'btn ghost small', title: t('Save settings + source as a .backbrush file (⌘S)'), onclick: () => app.project.save() }, t('Save project…')),
    h(
      'div',
      { class: 'info' },
      h('div', {}, h('span', {}, t(src.kind.toUpperCase())), ' ', h('b', { title: src.name }, src.name)),
      h('div', {}, `${src.width}×${src.height} → ${proc.width}×${proc.height}${src.fps ? ` · ${src.fps} fps` : ''}`),
    ),
    rangeRow({ label: 'Pixel size', value: app.s.pixelSize, min: 1, max: 16, step: 1, def: 2, unit: '×', onInput: (v) => set(app, (s) => (s.pixelSize = v)) }),
    selectRow(
      'Max resolution',
      String(app.ui.maxSize),
      [512, 1024, 2048, 4096].map((v) => ({ value: String(v), label: `${v} px` })),
      (v) => {
        app.ui.maxSize = +v;
        app.refresh(true);
      },
    ),
    toggleRow('Keep transparency', app.s.transparency, (v) => set(app, (s) => (s.transparency = v), true)),
    app.s.transparency && hint('Transparent areas stay transparent (1-bit alpha) in PNG, WebP, GIF and SVG.'),
    app.gpuSupported && toggleRow('GPU preview (WebGL)', app.ui.gpu, (v) => app.setGpu(v)),
    app.gpuSupported && app.ui.gpu && hint('Ordered, noise and pattern dithers preview on the GPU. Exports always use the exact CPU renderer.'),
  ]);
}

function adjustSection(app: App): HTMLElement[] {
  const a = app.s.adjust;
  const row = (key: keyof typeof a, label: string, min: number, max: number, step: number) =>
    kfRange(app, `adjust.${key}`, { label, value: a[key] as number, min, max, step, def: DEFAULT_ADJUST[key] as number }, (s, v) => {
      (s.adjust[key] as number) = v;
    });
  return [
    row('brightness', 'Brightness', -1, 1, 0.01),
    row('contrast', 'Contrast', -1, 1, 0.01),
    row('gamma', 'Gamma', 0.2, 3, 0.01),
    row('saturation', 'Saturation', 0, 2, 0.01),
    row('hue', 'Hue shift', -180, 180, 1),
    row('blackPoint', 'Black point', 0, 1, 0.01),
    row('whitePoint', 'White point', 0, 1, 0.01),
    row('blur', 'Blur', 0, 20, 0.5),
    row('sharpen', 'Sharpen', 0, 3, 0.05),
    toggleRow('Invert', a.invert, (v) => set(app, (s) => (s.adjust.invert = v))),
    h('button', { class: 'btn ghost small', onclick: () => set(app, (s) => (s.adjust = { ...DEFAULT_ADJUST }), true) }, t('Reset adjustments')),
  ];
}

function ditherSection(app: App): HTMLElement[] {
  const d = app.s.dither;
  const def = ALGORITHM_MAP.get(d.algorithm) ?? ALGORITHMS[0];
  const params = algorithmParams(d);
  const step = (dir: number) => {
    const i = ALGORITHMS.findIndex((a) => a.id === d.algorithm);
    const next = ALGORITHMS[(i + dir + ALGORITHMS.length) % ALGORITHMS.length];
    set(app, (s) => (s.dither.algorithm = next.id), true);
  };
  const isDiffusion = def.category === 'diffusion';
  const out: (HTMLElement | null | false)[] = [
    h(
      'div',
      { class: 'algo-picker' },
      h('button', { class: 'btn icon', title: t('Previous ( , )'), 'aria-label': t('Previous algorithm'), onclick: () => step(-1) }, '‹'),
      selectRow(
        '',
        d.algorithm,
        ALGORITHMS.map((a) => ({ value: a.id, label: a.name, group: CATEGORY_LABELS[a.category] })),
        (v) => set(app, (s) => (s.dither.algorithm = v), true),
        t('Algorithm'),
      ),
      h('button', { class: 'btn icon', title: t('Next ( . )'), 'aria-label': t('Next algorithm'), onclick: () => step(1) }, '›'),
      h('button', { class: 'btn icon', title: t('Browse all algorithms (G)'), 'aria-label': t('Browse all algorithms'), onclick: () => app.openGallery() }, '▦'),
    ),
  ];
  // CMYK uses fixed inks; ASCII picks glyphs per cell, so the per-pixel controls don't apply
  const perPixel = def.id !== 'cmyk' && def.id !== 'ascii';
  if (perPixel)
    out.push(
      h(
        'div',
        { class: 'row' },
        h('span', { class: 'label' }, t('Color mapping')),
        segmented(d.colorMode, [['ramp', 'Tone ramp'], ['rgb', 'Nearest color']], (v) =>
          set(app, (s) => (s.dither.colorMode = v as 'ramp' | 'rgb'), true),
        ),
      ),
      hint(
        d.colorMode === 'ramp'
          ? 'Maps brightness onto the palette from dark to light, like a gradient map.'
          : 'Picks the closest palette color for each pixel. Best for full-color palettes.',
      ),
    );
  if (def.id !== 'cmyk')
    out.push(
      toggleRow('Gamma-correct (linear light)', d.linear, (v) => set(app, (s) => (s.dither.linear = v), true)),
      hint(
        d.linear
          ? 'Mixes pixels by real brightness, so dithered areas keep the source’s tone. Off = classic sRGB look (lighter midtones).'
          : 'Classic sRGB dithering: midtones come out lighter than the source.',
      ),
    );
  if (perPixel) {
    if (def.id !== 'threshold')
      out.push(
        kfRange(app, 'dither.spread', { label: isDiffusion ? 'Diffusion' : 'Spread', value: d.spread, min: 0, max: 1.5, step: 0.01, def: 1 }, (s, v) => {
          s.dither.spread = v;
        }),
      );
    out.push(
      kfRange(app, 'dither.bias', { label: 'Bias', value: d.bias, min: -1, max: 1, step: 0.01, def: 0 }, (s, v) => {
        s.dither.bias = v;
      }),
    );
    if (isDiffusion && def.id !== 'riemersma') out.push(toggleRow('Serpentine scan', d.serpentine, (v) => set(app, (s) => (s.dither.serpentine = v))));
  }
  for (const p of def.params) {
    out.push(
      param(app, `dither.params.${def.id}.${p.key}`, p, params, (s, v) => {
        s.dither.params[def.id] = { ...(s.dither.params[def.id] ?? {}), [p.key]: v };
      }),
    );
  }
  return compact(out);
}

function paletteSection(app: App): HTMLElement[] {
  const p = app.s.palette;
  const match = BUILTIN_PALETTES.find((b) => b.colors.join() === p.colors.join());
  const setColors = (colors: string[], name = 'Custom') =>
    set(app, (s) => {
      s.palette.colors = colors.length ? colors : ['#000000', '#ffffff'];
      s.palette.name = name;
    }, true);

  const swatches = h('div', { class: 'swatches' });
  p.colors.forEach((c, i) => {
    const input = h('input', { type: 'color', value: c, 'aria-label': t('Color {n}: {c}', { n: i + 1, c }), 'aria-keyshortcuts': 'Delete' });
    const sw = h('label', { class: 'swatch', style: `background:${c}`, title: t('{c} · click to edit, right-click or Delete to remove', { c }) }, input);
    input.addEventListener('input', () => {
      sw.style.background = input.value;
      set(app, (s) => {
        s.palette.colors[i] = input.value;
        s.palette.name = 'Custom';
      });
    });
    input.addEventListener('change', () => app.refresh(true));
    const remove = () => {
      if (p.colors.length <= 1) return;
      setColors(p.colors.filter((_, j) => j !== i));
      // keep keyboard focus in the palette after the rebuild
      requestAnimationFrame(() => {
        const left = document.querySelectorAll<HTMLInputElement>('#sidebar .swatch input');
        left[Math.min(i, left.length - 1)]?.focus();
      });
    };
    sw.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      remove();
    });
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Delete' && e.key !== 'Backspace') return;
      e.preventDefault();
      remove();
    });
    swatches.append(sw);
  });
  if (p.colors.length < 256)
    swatches.append(
      h('button', { class: 'swatch add', title: t('Add color'), 'aria-label': t('Add color'), onclick: () => setColors([...p.colors, p.colors.length ? mixLast(p.colors) : '#808080']) }, '+'),
    );

  const out: (HTMLElement | null | false)[] = [
    app.s.dither.algorithm === 'cmyk' && hint('CMYK Halftone uses process inks and ignores the palette.', 'hint warn'),
    selectRow(
      'Palette',
      match?.id ?? '__custom',
      [
        ...(match ? [] : [{ value: '__custom', label: p.name === 'Custom' || !p.name ? 'Custom' : p.name }]),
        ...BUILTIN_PALETTES.map((b) => ({ value: b.id, label: `${b.name} (${b.colors.length})` })),
      ],
      (v) => {
        const b = BUILTIN_PALETTES.find((x) => x.id === v);
        if (b) setColors([...b.colors], b.name);
      },
    ),
    swatches,
    h('button', { class: 'btn small library-btn', onclick: () => app.palettes.open() }, t('Palette library…')),
    h(
      'div',
      { class: 'btn-row wrap' },
      h('button', { class: 'btn small', onclick: () => setColors([...p.colors].reverse(), p.name) }, t('Reverse')),
      h('button', { class: 'btn small', onclick: () => setColors(sortByLuma(p.colors), p.name) }, t('Sort')),
      h('button', {
        class: 'btn small',
        onclick: async () => {
          const [file] = await pickFiles('.hex,.txt,.gpl,.json');
          if (!file) return;
          const colors = parsePalette(await file.text());
          if (!colors.length) return toast(t('No colors found in that file'), 'error');
          setColors(colors, baseName(file.name));
        },
      }, t('Import')),
      h('button', {
        class: 'btn small',
        'aria-haspopup': 'menu',
        'aria-expanded': 'false',
        onclick: (e: Event) => {
          const file = baseName(p.name || 'palette');
          popupMenu(
            e.currentTarget as HTMLElement,
            [
              { label: t('Lospec / plain list (.hex)'), run: () => download(new Blob([paletteToHexFile(p.colors)], { type: 'text/plain' }), `${file}.hex`) },
              { label: t('GIMP, Krita, Inkscape (.gpl)'), run: () => download(new Blob([paletteGpl(p.colors, p.name || 'Backbrush')], { type: 'text/plain' }), `${file}.gpl`) },
              { label: t('Adobe swatches (.ase)'), run: () => download(new Blob([paletteAse(p.colors, p.name || 'Backbrush') as BlobPart], { type: 'application/octet-stream' }), `${file}.ase`) },
            ],
            t('Save palette'),
          );
        },
      }, t('Save…')),
    ),
    h(
      'div',
      { class: 'extract' },
      rangeRow({ label: 'Extract colors', value: app.ui.extractCount, min: 2, max: 32, step: 1, onInput: (v) => (app.ui.extractCount = v) }),
      h('button', {
        class: 'btn accent small',
        onclick: () => {
          const g = app.source.grab(Math.max(1, app.s.pixelSize), 256);
          if (!g) return;
          setColors(extractPalette(g.data, app.ui.extractCount, 7), 'Extracted');
          toast(t('Extracted {n} colors from the image', { n: app.ui.extractCount }));
        },
      }, t('Extract from image')),
    ),
  ];
  if (app.s.dither.colorMode === 'rgb' && app.s.dither.algorithm !== 'cmyk' && app.s.dither.linear) out.push(hint('Gamma-correct mode matches colors in linear RGB.'));
  else if (app.s.dither.colorMode === 'rgb' && app.s.dither.algorithm !== 'cmyk')
    out.push(
      selectRow(
        'Color distance',
        p.distance,
        [
          { value: 'oklab', label: 'Perceptual (OKLab)' },
          { value: 'redmean', label: 'Weighted RGB' },
          { value: 'rgb', label: 'Euclidean RGB' },
        ],
        (v) => set(app, (s) => (s.palette.distance = v as Settings['palette']['distance'])),
      ),
    );
  return compact(out);
}

function mixLast(colors: string[]): string {
  const last = colors[colors.length - 1];
  const n = parseInt(last.slice(1), 16);
  return '#' + (0xffffff ^ n).toString(16).padStart(6, '0');
}

function maskSection(app: App): HTMLElement[] {
  const m = app.mask;
  const range = { low: 0.6, high: 1 };
  return compact([
    hint('Choose where the dither applies. Outside the mask you see the original image, or nothing.'),
    h(
      'button',
      { class: `btn ${m.painting ? 'on' : 'accent'}`, title: t('Toggle mask painting (M)'), onclick: () => m.setPainting(!m.painting) },
      m.painting ? t('Done painting') : m.active ? t('Edit mask') : t('Paint mask'),
    ),
    m.painting &&
      h(
        'div',
        { class: 'row' },
        h('span', { class: 'label' }, t('Tool')),
        segmented(m.tool, [['brush', 'Brush'], ['wand', 'Magic wand']], (v) => {
          m.tool = v as 'brush' | 'wand';
          app.refresh(true);
        }),
      ),
    m.painting &&
      h(
        'div',
        { class: 'row' },
        h('span', { class: 'label' }, t('Paints')),
        segmented(m.mode, [['keep', 'Keep original'], ['dither', 'Dither']], (v) => {
          m.mode = v as 'keep' | 'dither';
        }),
      ),
    m.painting && m.tool === 'brush' &&
      rangeRow({ label: 'Brush size', value: m.brush, min: 4, max: 300, step: 1, unit: 'px', onInput: (v) => {
        m.brush = v;
        app.viewer.requestDraw();
      } }),
    m.painting && m.tool === 'brush' &&
      rangeRow({ label: 'Hardness', value: m.hardness, min: 0, max: 1, step: 0.05, onInput: (v) => (m.hardness = v) }),
    m.painting && m.tool === 'wand' &&
      rangeRow({ label: 'Tolerance', value: m.tolerance, min: 0.01, max: 0.5, step: 0.01, onInput: (v) => (m.tolerance = v) }),
    m.painting && m.tool === 'wand' && hint('Click the image to select an area of similar colour.'),
    m.painting &&
      h(
        'div',
        { class: 'btn-row' },
        h('button', { class: 'btn small', disabled: !m.canUndo, title: t('Undo mask edit (⌘Z while painting)'), onclick: () => m.undo() }, t('Undo')),
        h('button', { class: 'btn small', disabled: !m.canRedo, onclick: () => m.redo() }, t('Redo')),
      ),
    m.active && rangeRow({ label: 'Feather', value: m.feather, min: 0, max: 80, step: 1, unit: 'px', onInput: (v) => m.setFeather(v) }),
    m.active && toggleRow('Invert mask', m.invert, (v) => m.setInvert(v)),
    m.active &&
      selectRow(
        'Outside the mask',
        m.outside,
        [
          { value: 'original', label: 'Original image' },
          { value: 'transparent', label: 'Transparent' },
        ],
        (v) => {
          m.outside = v as 'original' | 'transparent';
          app.requestRender();
        },
      ),
    h(
      'details',
      { class: 'subsection' },
      h('summary', {}, t('Select by brightness')),
      rangeRow({ label: 'From', value: range.low, min: 0, max: 1, step: 0.01, onInput: (v) => (range.low = v) }),
      rangeRow({ label: 'To', value: range.high, min: 0, max: 1, step: 0.01, onInput: (v) => (range.high = v) }),
      h('button', { class: 'btn small', onclick: () => m.selectBrightness(Math.min(range.low, range.high), Math.max(range.low, range.high)) }, t('Make mask')),
    ),
    m.active &&
      h(
        'div',
        { class: 'btn-row' },
        h('button', { class: 'btn small', onclick: () => m.fill(true) }, t('Dither all')),
        h('button', { class: 'btn small', onclick: () => m.fill(false) }, t('Keep all')),
        h('button', { class: 'btn small ghost danger', onclick: () => m.clear() }, t('Remove mask')),
      ),
  ]);
}

function effectsSection(app: App): HTMLElement[] {
  const list = app.s.effects;
  const groups: Record<string, string> = { light: 'Light', glitch: 'Glitch', display: 'Display', shape: 'Shape' };
  const add = h(
    'select',
    {
      class: 'add-effect',
      'aria-label': t('Add effect'),
      onchange: () => {
        const type = add.value;
        add.value = '';
        if (!type) return;
        set(app, (s) => s.effects.push(fx(type)), true);
      },
    },
    h('option', { value: '' }, t('+ Add effect…')),
    ...Object.entries(groups).map(([g, label]) =>
      h('optgroup', { label: t(label) }, ...EFFECTS.filter((e) => e.group === g).map((e) => h('option', { value: e.id }, t(e.name)))),
    ),
  );

  const cards = list.map((inst, i) => {
    const def = EFFECT_MAP.get(inst.type);
    if (!def) return null;
    const collapsed = app.ui.fxCollapsed.has(inst.uid);
    const move = (dir: number) =>
      set(app, (s) => {
        const j = i + dir;
        if (j < 0 || j >= s.effects.length) return;
        [s.effects[i], s.effects[j]] = [s.effects[j], s.effects[i]];
      }, true);
    const enabled = h('input', {
      type: 'checkbox',
      checked: inst.enabled,
      title: t('Enable'),
      'aria-label': t('Enable'),
      onchange: () => set(app, (s) => (s.effects[i].enabled = enabled.checked), true),
    });
    const head = h(
      'div',
      { class: 'fx-head', draggable: 'true' },
      h('span', { class: 'grip', title: t('Drag to reorder') }, '⋮⋮'),
      enabled,
      h('button', {
        class: 'fx-name',
        onclick: () => {
          if (collapsed) app.ui.fxCollapsed.delete(inst.uid);
          else app.ui.fxCollapsed.add(inst.uid);
          app.refresh(true);
        },
      }, t(def.name), h('span', { class: 'chev' }, collapsed ? '▸' : '▾')),
      h('button', { class: 'btn icon tiny', title: t('Move up'), 'aria-label': t('Move up'), onclick: () => move(-1), disabled: i === 0 }, '↑'),
      h('button', { class: 'btn icon tiny', title: t('Move down'), 'aria-label': t('Move down'), onclick: () => move(1), disabled: i === list.length - 1 }, '↓'),
      h('button', {
        class: 'btn icon tiny',
        title: t('Duplicate'),
        'aria-label': t('Duplicate'),
        onclick: () => set(app, (s) => s.effects.splice(i + 1, 0, { ...fx(inst.type), params: { ...inst.params }, enabled: inst.enabled }), true),
      }, '⧉'),
      h('button', {
        class: 'btn icon tiny danger',
        title: t('Remove'),
        'aria-label': t('Remove'),
        onclick: () =>
          set(app, (s) => {
            s.effects.splice(i, 1);
            app.kf.prune(s);
          }, true),
      }, '×'),
    );
    const all = { ...Object.fromEntries(def.params.map((pd) => [pd.key, pd.default])), ...inst.params };
    const body = collapsed
      ? null
      : h(
          'div',
          { class: 'fx-body' },
          ...compact(
            def.params.map((pd) =>
              param(app, `effects.${inst.uid}.${pd.key}`, pd, all, (s, v) => {
                const target = s.effects.find((e) => e.uid === inst.uid);
                if (target) target.params = { ...target.params, [pd.key]: v };
              }),
            ),
          ),
        );
    const card = h('div', { class: `fx-card${inst.enabled ? '' : ' off'}`, 'data-index': String(i) }, head, body);
    head.addEventListener('dragstart', (e) => {
      e.dataTransfer?.setData('text/x-fx', String(i));
      card.classList.add('dragging');
    });
    head.addEventListener('dragend', () => card.classList.remove('dragging'));
    card.addEventListener('dragover', (e) => {
      if (!e.dataTransfer?.types.includes('text/x-fx')) return;
      e.preventDefault();
      card.classList.add('drop');
    });
    card.addEventListener('dragleave', () => card.classList.remove('drop'));
    card.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      card.classList.remove('drop');
      const from = Number(e.dataTransfer?.getData('text/x-fx'));
      if (!Number.isInteger(from) || from === i) return;
      set(app, (s) => {
        const [m] = s.effects.splice(from, 1);
        s.effects.splice(i, 0, m);
      }, true);
    });
    return card;
  });

  return compact([
    add,
    list.length > 0 && toggleRow('Effects at source resolution', app.s.effectsHiRes, (v) => set(app, (s) => (s.effectsHiRes = v), true)),
    list.length > 0 && app.s.effectsHiRes && hint('Effects run after upscaling, so scanlines and CRT masks stay fine at large pixel sizes. Slower.'),
    ...cards,
    list.length
      ? h('button', {
          class: 'btn ghost small',
          onclick: () =>
            set(app, (s) => {
              s.effects = [];
              app.kf.prune(s);
            }, true),
        }, t('Clear all effects'))
      : hint('Stack effects on top of the dither. They run top to bottom; drag to reorder.'),
  ]);
}

function animationSection(app: App): HTMLElement[] {
  const a = app.s.animation;
  const row = (key: keyof typeof a, label: string, min: number, max: number, step: number, unit?: string, hintText?: string) =>
    rangeRow({ label, value: a[key], min, max, step, unit, hint: hintText, def: DEFAULT_ANIMATION[key], onInput: (v) => set(app, (s) => (s.animation[key] = v)) });
  return compact([
    hint('Animate the dither itself. Works on stills (as a loop), video and camera. Press Space to play.'),
    row('fps', 'Frame rate', 1, 60, 1, ' fps'),
    app.source.kind === 'image' && row('duration', 'Loop length', 0.5, 20, 0.1, ' s'),
    row('boil', 'Noise boil', 0, 30, 0.5, '/s', 'How often the noise reseeds. Gives a hand-drawn “boiling” look.'),
    row('jitter', 'Jitter', 0, 1, 0.01, '', 'Random noise added before quantization each frame.'),
    row('scrollX', 'Scroll X', -200, 200, 1, ' px/s'),
    row('scrollY', 'Scroll Y', -200, 200, 1, ' px/s'),
    row('rotate', 'Rotate pattern', -180, 180, 1, '°/s'),
    row('pulse', 'Tone pulse', 0, 1, 0.01),
    row('zoomPulse', 'Scale pulse', 0, 0.9, 0.01),
    row('pulseSpeed', 'Pulse speed', 0.05, 4, 0.05, ' Hz'),
    h(
      'div',
      { class: 'btn-row' },
      h('button', { class: 'btn', onclick: () => app.togglePlay() }, app.ui.playing ? t('Pause') : t('Play')),
      h('button', { class: 'btn ghost', onclick: () => set(app, (s) => (s.animation = { ...DEFAULT_ANIMATION }), true) }, t('Reset')),
    ),
  ]);
}

function rangeControls(app: App): HTMLElement[] {
  const dur = app.source.duration;
  const { start, end } = app.exports.span();
  const edit = (which: 'start' | 'end', v: number) => {
    app.ui.range = { ...app.exports.span(), [which]: v };
    app.chrome.updateMarkers();
  };
  return [
    rangeRow({ label: 'Start', value: start, min: 0, max: dur, step: 0.01, unit: 's', onInput: (v) => edit('start', Math.min(v, end - 0.05)) }),
    rangeRow({ label: 'End', value: end, min: 0, max: dur, step: 0.01, unit: 's', onInput: (v) => edit('end', Math.max(v, start + 0.05)) }),
    h(
      'div',
      { class: 'btn-row' },
      h('button', { class: 'btn small', title: t('Set start at the playhead (I)'), onclick: () => app.setRangePoint('start') }, t('In at playhead')),
      h('button', { class: 'btn small', title: t('Set end at the playhead (O)'), onclick: () => app.setRangePoint('end') }, t('Out at playhead')),
      h('button', {
        class: 'btn small ghost',
        onclick: () => {
          app.ui.range = { start: 0, end: dur };
          app.chrome.updateMarkers();
          app.refresh(true);
        },
      }, t('Full')),
    ),
  ];
}

function exportSection(app: App): HTMLElement[] {
  const o = app.ui.exportOpts;
  const fmt = FORMATS.find((f) => f.value === o.format)!;
  const proc = app.source.processSize(app.s.pixelSize, app.ui.maxSize);
  const scale = app.exports.scale();
  const isVideo = o.format === 'mp4' || o.format === 'webm';
  const platesFit = app.s.dither.algorithm !== 'cmyk' && app.s.dither.algorithm !== 'ascii';
  const short = fmt.label.replace(/ \(.*\)$/, '');
  return compact([
    selectRow('Format', o.format, FORMATS.map((f) => ({
      value: f.value,
      label: f.label,
      disabled:
        ((f.value === 'mp4' || f.value === 'webm') && !app.videoFormats[f.value]) ||
        (f.value === 'webpanim' && !app.webpAnim) ||
        (f.value === 'plates' && !platesFit),
    })), (v) => {
      o.format = v as typeof o.format;
      app.refresh(true);
    }),
    selectRow(
      'Scale',
      String(o.scale),
      [{ value: '0', label: t('Match source ({n}×)', { n: app.s.pixelSize }) }, ...[1, 2, 3, 4, 6, 8].map((v) => ({ value: String(v), label: `${v}×` }))],
      (v) => {
        o.scale = +v;
        app.refresh(true);
      },
    ),
    (o.format === 'jpg' || o.format === 'webp') && rangeRow({ label: 'Quality', value: o.quality, min: 0.3, max: 1, step: 0.01, onInput: (v) => (o.quality = v) }),
    o.format === 'svg' && toggleRow('Transparent background', o.svgTransparent, (v) => (o.svgTransparent = v)),
    o.format === 'svg' && toggleRow('Darkest color only (plotter / embroidery)', o.svgDarkestOnly, (v) => (o.svgDarkestOnly = v)),
    o.format === 'plates' && hint('One black-on-white PNG per ink, in a ZIP with a preview. The lightest colour is the paper, so it gets no plate.'),
    o.format === 'plates' && !platesFit && hint('CMYK and ASCII mix inks in ways one plate per colour can’t describe. Pick another dither for plates.', 'hint warn'),
    o.format === 'sheet' && hint('All frames on one PNG, with a JSON file of their positions for game engines.'),
    isVideo && !app.videoFormats[o.format as 'mp4' | 'webm'] && hint('This browser can’t encode this video format. Try GIF, or another browser.', 'hint warn'),
    isVideo && app.source.kind === 'video' && toggleRow('Include source audio', o.audio !== false, (v) => (o.audio = v)),
    ...(fmt.animated && app.source.kind === 'video' ? rangeControls(app) : []),
    h(
      'div',
      { class: 'info' },
      `${proc.width * (o.format === 'svg' ? 1 : scale)}×${proc.height * (o.format === 'svg' ? 1 : scale)} px`,
      fmt.animated ? t(' · {n} frames @ {fps} fps', { n: app.exports.frameCount(), fps: app.s.animation.fps }) : '',
    ),
    fmt.animated && !app.animated && app.source.kind === 'image' && hint('Nothing is animated yet: turn on noise boil, scroll or an animated effect.', 'hint warn'),
    h(
      'div',
      { class: 'btn-row' },
      h('button', { class: 'btn accent', onclick: () => app.exports.exportCurrent() }, t('Export {fmt}', { fmt: t(short) })),
      h('button', { class: 'btn', title: t('Copy PNG to clipboard'), onclick: () => app.exports.copyImage() }, t('Copy')),
    ),
    app.exports.canShareFiles() &&
      h('button', { class: 'btn share-btn', title: t('Send to another app'), onclick: () => app.exports.share() }, t('Share…')),
    h('button', { class: 'btn ghost small', onclick: () => app.exports.batch() }, t('Batch process images → ZIP…')),
  ]);
}

function keyframesSection(app: App): HTMLElement[] {
  const tracks = Object.entries(app.s.keyframes);
  const intro = hint('Hover a slider and click ◇ to keyframe it at the playhead. Move the playhead and change the value to add more keys. ◆ on the timeline jumps to a key.');
  if (!tracks.length) return [intro];
  const fmt = (v: number) => (Math.abs(v) >= 10 ? v.toFixed(0) : v.toFixed(2));
  const rows = tracks.map(([path, keys]) => {
    const ease = keys.every((k) => k.ease === keys[0].ease) ? keys[0].ease : '';
    const sel = h(
      'select',
      {
        class: 'small-select',
        title: t('Interpolation'),
        'aria-label': t('Interpolation'),
        onchange: () =>
          set(app, (s) => {
            s.keyframes[path] = s.keyframes[path].map((k) => ({ ...k, ease: sel.value as Ease }));
          }, true),
      },
      ease ? null : h('option', { value: '' }, t('Mixed')),
      ...EASES.map(([v, l]) => h('option', { value: v }, t(l))),
    );
    sel.value = ease;
    return h(
      'div',
      { class: 'kf-track' },
      h(
        'div',
        { class: 'kf-track-head' },
        h('span', { class: 'kf-name', title: path }, pathLabel(app.s, path)),
        sel,
        h('button', {
          class: 'btn icon tiny danger',
          title: t('Delete track'),
          'aria-label': t('Delete track'),
          onclick: () =>
            set(app, (s) => {
              delete s.keyframes[path];
            }, true),
        }, '×'),
      ),
      h(
        'div',
        { class: 'kf-keys' },
        ...keys.map((k) =>
          h('button', {
            class: 'kf-chip',
            title: t('Jump to key · right-click to delete'),
            onclick: () => void app.seek(k.t),
            oncontextmenu: (e: Event) => {
              e.preventDefault();
              set(app, (s) => {
                const rest = s.keyframes[path].filter((x) => x.t !== k.t);
                if (rest.length) s.keyframes[path] = rest;
                else delete s.keyframes[path];
              }, true);
            },
          }, `${k.t.toFixed(2)}s · ${fmt(k.v)}`),
        ),
      ),
    );
  });
  return [
    intro,
    ...rows,
    h(
      'div',
      { class: 'btn-row' },
      h('button', { class: 'btn small', title: t('Keyframe curves (K)'), onclick: () => app.curves.toggle(true) }, t('Edit curves')),
      h('button', { class: 'btn ghost small', onclick: () => set(app, (s) => (s.keyframes = {}), true) }, t('Clear all keyframes')),
    ),
  ];
}

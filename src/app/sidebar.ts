import { CATEGORY_LABELS, ALGORITHMS, ALGORITHM_MAP, algorithmParams } from '../engine/dither';
import { EFFECTS, EFFECT_MAP } from '../engine/effects';
import { BUILTIN_PALETTES, extractPalette, paletteToHexFile, parsePalette, sortByLuma } from '../engine/palette';
import { DEFAULT_ADJUST } from '../engine/adjust';
import { DEFAULT_ANIMATION, type Settings } from '../engine/settings';
import { EASES, pathLabel, type Ease } from '../engine/keyframes';
import type { App } from './app';
import { paramControl, rangeRow, segmented, selectRow, toggleRow } from './controls';
import { baseName, download, h, pickFiles, toast } from './dom';
import { FORMATS } from './exporter';
import { fx } from './presets';
import type { ParamDef, ParamValue } from '../engine/params';

type Section = { id: string; title: string; badge?: string; body: () => (HTMLElement | null)[] };

export function buildSidebar(app: App): HTMLElement[] {
  const sections: Section[] = [
    { id: 'source', title: 'Source', body: () => sourceSection(app) },
    { id: 'adjust', title: 'Adjust', body: () => adjustSection(app) },
    { id: 'dither', title: 'Dither', badge: ALGORITHM_MAP.get(app.s.dither.algorithm)?.name, body: () => ditherSection(app) },
    { id: 'palette', title: 'Palette', badge: `${app.s.palette.colors.length} colors`, body: () => paletteSection(app) },
    { id: 'effects', title: 'Effects', badge: app.s.effects.length ? String(app.s.effects.length) : undefined, body: () => effectsSection(app) },
    { id: 'animation', title: 'Animation', badge: app.animated ? 'live' : undefined, body: () => animationSection(app) },
    {
      id: 'keyframes',
      title: 'Keyframes',
      badge: Object.keys(app.s.keyframes).length ? `${Object.keys(app.s.keyframes).length} tracks` : undefined,
      body: () => keyframesSection(app),
    },
    { id: 'export', title: 'Export', body: () => exportSection(app) },
  ];
  return sections.map((sec) => {
    const d = h(
      'details',
      { class: 'section', open: app.ui.open.has(sec.id), 'data-id': sec.id },
      h('summary', {}, h('span', { class: 'title' }, sec.title), sec.badge ? h('span', { class: 'badge' }, sec.badge) : null),
      h('div', { class: 'section-body' }, ...sec.body()),
    );
    d.addEventListener('toggle', () => (d.open ? app.ui.open.add(sec.id) : app.ui.open.delete(sec.id)));
    return d;
  });
}

const set = (app: App, fn: (s: Settings) => void, structural = false) => app.store.update(fn, structural ? 'structure' : 'value');

/** Range control bound to a keyframeable settings path. */
function kfRange(
  app: App,
  path: string,
  o: { label: string; value: number; min: number; max: number; step: number; def?: number; unit?: string; hint?: string },
  setStatic: (s: Settings, v: number) => void,
): HTMLElement {
  return rangeRow({
    ...o,
    value: app.displayValue(path, o.value),
    kf: app.keyframeHooks(path),
    onInput: (v) => app.setParam(path, v, (s) => setStatic(s, v)),
  });
}

/** ParamDef control; numeric ranges are keyframeable through `path`. */
function param(
  app: App,
  path: string,
  def: ParamDef,
  value: ParamValue | undefined,
  write: (s: Settings, v: ParamValue) => void,
): HTMLElement {
  if (def.type === 'range') {
    const v = typeof value === 'number' ? value : def.default;
    return paramControl(
      def,
      app.displayValue(path, v),
      (nv) => app.setParam(path, nv as number, (s) => write(s, nv)),
      app.keyframeHooks(path),
    );
  }
  return paramControl(def, value, (nv) => set(app, (s) => write(s, nv)));
}

function sourceSection(app: App): HTMLElement[] {
  const src = app.source;
  const proc = src.processSize(app.s.pixelSize, app.ui.maxSize);
  return [
    h(
      'div',
      { class: 'btn-row' },
      h('button', { class: 'btn', onclick: () => app.openFile() }, 'Open…'),
      h('button', { class: 'btn', onclick: () => app.startCamera() }, 'Camera'),
      h('button', { class: 'btn ghost', onclick: () => app.loadDemo() }, 'Demo'),
    ),
    h(
      'button',
      { class: 'btn ghost small', title: 'Save settings + source as a .backbrush file (⌘S)', onclick: () => app.saveProject() },
      'Save project…',
    ),
    h(
      'div',
      { class: 'info' },
      h('div', {}, h('span', {}, src.kind.toUpperCase()), ' ', h('b', { title: src.name }, src.name)),
      h('div', {}, `${src.width}×${src.height} → ${proc.width}×${proc.height}`),
    ),
    rangeRow({
      label: 'Pixel size',
      value: app.s.pixelSize,
      min: 1,
      max: 16,
      step: 1,
      def: 2,
      unit: '×',
      onInput: (v) => set(app, (s) => (s.pixelSize = v)),
    }),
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
    app.s.transparency ? h('p', { class: 'hint' }, 'Transparent areas stay transparent (1-bit alpha) in PNG, WebP, GIF and SVG.') : null,
  ].filter(Boolean) as HTMLElement[];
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
    h('button', { class: 'btn ghost small', onclick: () => set(app, (s) => (s.adjust = { ...DEFAULT_ADJUST }), true) }, 'Reset adjustments'),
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
  const out: (HTMLElement | null)[] = [
    h(
      'div',
      { class: 'algo-picker' },
      h('button', { class: 'btn icon', title: 'Previous ( , )', onclick: () => step(-1) }, '‹'),
      selectRow(
        '',
        d.algorithm,
        ALGORITHMS.map((a) => ({ value: a.id, label: a.name, group: CATEGORY_LABELS[a.category] })),
        (v) => set(app, (s) => (s.dither.algorithm = v), true),
      ),
      h('button', { class: 'btn icon', title: 'Next ( . )', onclick: () => step(1) }, '›'),
      h('button', { class: 'btn icon', title: 'Browse all algorithms (G)', onclick: () => app.openGallery() }, '▦'),
    ),
  ];
  // CMYK uses fixed inks; ASCII picks glyphs per cell, so the per-pixel controls don't apply
  const perPixel = def.id !== 'cmyk' && def.id !== 'ascii';
  if (perPixel)
    out.push(
      h(
        'div',
        { class: 'row' },
        h('span', { class: 'label' }, 'Color mapping'),
        segmented(d.colorMode, [['ramp', 'Tone ramp'], ['rgb', 'Nearest color']], (v) =>
          set(app, (s) => (s.dither.colorMode = v as 'ramp' | 'rgb'), true),
        ),
      ),
      h(
        'p',
        { class: 'hint' },
        d.colorMode === 'ramp'
          ? 'Maps brightness onto the palette from dark to light, like a gradient map.'
          : 'Picks the closest palette color for each pixel. Best for full-color palettes.',
      ),
    );
  if (def.id !== 'cmyk')
    out.push(
      toggleRow('Gamma-correct (linear light)', d.linear, (v) => set(app, (s) => (s.dither.linear = v), true)),
      h(
        'p',
        { class: 'hint' },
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
    if (isDiffusion && def.id !== 'riemersma')
      out.push(toggleRow('Serpentine scan', d.serpentine, (v) => set(app, (s) => (s.dither.serpentine = v))));
  }
  for (const p of def.params) {
    const write = (s: Settings, v: number | string | boolean) => {
      s.dither.params[def.id] = { ...(s.dither.params[def.id] ?? {}), [p.key]: v };
    };
    out.push(param(app, `dither.params.${def.id}.${p.key}`, p, params[p.key], write));
  }
  return out.filter(Boolean) as HTMLElement[];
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
    const input = h('input', { type: 'color', value: c });
    const sw = h('label', { class: 'swatch', style: `background:${c}`, title: `${c} — click to edit, right-click to remove` }, input);
    input.addEventListener('input', () => {
      sw.style.background = input.value;
      set(app, (s) => {
        s.palette.colors[i] = input.value;
        s.palette.name = 'Custom';
      });
    });
    input.addEventListener('change', () => app.refresh(true));
    sw.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (p.colors.length <= 1) return;
      setColors(p.colors.filter((_, j) => j !== i));
    });
    swatches.append(sw);
  });
  if (p.colors.length < 256)
    swatches.append(
      h('button', {
        class: 'swatch add',
        title: 'Add color',
        onclick: () => setColors([...p.colors, p.colors.length ? mixLast(p.colors) : '#808080']),
      }, '+'),
    );

  const out: HTMLElement[] = [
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
    h(
      'div',
      { class: 'btn-row wrap' },
      h('button', { class: 'btn small', onclick: () => setColors([...p.colors].reverse(), p.name) }, 'Reverse'),
      h('button', { class: 'btn small', onclick: () => setColors(sortByLuma(p.colors), p.name) }, 'Sort'),
      h('button', {
        class: 'btn small',
        onclick: async () => {
          const [file] = await pickFiles('.hex,.txt,.gpl,.json');
          if (!file) return;
          const colors = parsePalette(await file.text());
          if (!colors.length) return toast('No colors found in that file', 'error');
          setColors(colors, baseName(file.name));
        },
      }, 'Import'),
      h('button', {
        class: 'btn small',
        onclick: () => download(new Blob([paletteToHexFile(p.colors)], { type: 'text/plain' }), `${baseName(p.name || 'palette')}.hex`),
      }, 'Save .hex'),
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
          toast(`Extracted ${app.ui.extractCount} colors from the image`);
        },
      }, 'Extract from image'),
    ),
  ];
  if (app.s.dither.colorMode === 'rgb' && app.s.dither.algorithm !== 'cmyk' && app.s.dither.linear)
    out.push(h('p', { class: 'hint' }, 'Gamma-correct mode matches colors in linear RGB.'));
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
  if (app.s.dither.algorithm === 'cmyk') out.unshift(h('p', { class: 'hint warn' }, 'CMYK Halftone uses process inks and ignores the palette.'));
  return out;
}

function mixLast(colors: string[]): string {
  const last = colors[colors.length - 1];
  const n = parseInt(last.slice(1), 16);
  const inv = (0xffffff ^ n).toString(16).padStart(6, '0');
  return '#' + inv;
}

function effectsSection(app: App): HTMLElement[] {
  const list = app.s.effects;
  const groups: Record<string, string> = { light: 'Light', glitch: 'Glitch', display: 'Display', shape: 'Shape' };
  const add = h(
    'select',
    {
      class: 'add-effect',
      onchange: () => {
        const type = add.value;
        add.value = '';
        if (!type) return;
        set(app, (s) => s.effects.push(fx(type)), true);
      },
    },
    h('option', { value: '' }, '+ Add effect…'),
    ...Object.entries(groups).map(([g, label]) =>
      h('optgroup', { label }, ...EFFECTS.filter((e) => e.group === g).map((e) => h('option', { value: e.id }, e.name))),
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
      title: 'Enable',
      onchange: () => set(app, (s) => (s.effects[i].enabled = enabled.checked), true),
    });
    const head = h(
      'div',
      { class: 'fx-head', draggable: 'true' },
      h('span', { class: 'grip', title: 'Drag to reorder' }, '⋮⋮'),
      enabled,
      h('button', {
        class: 'fx-name',
        onclick: () => {
          if (collapsed) app.ui.fxCollapsed.delete(inst.uid);
          else app.ui.fxCollapsed.add(inst.uid);
          app.refresh(true);
        },
      }, def.name, h('span', { class: 'chev' }, collapsed ? '▸' : '▾')),
      h('button', { class: 'btn icon tiny', title: 'Move up', onclick: () => move(-1), disabled: i === 0 }, '↑'),
      h('button', { class: 'btn icon tiny', title: 'Move down', onclick: () => move(1), disabled: i === list.length - 1 }, '↓'),
      h('button', {
        class: 'btn icon tiny',
        title: 'Duplicate',
        onclick: () => set(app, (s) => s.effects.splice(i + 1, 0, { ...fx(inst.type), params: { ...inst.params }, enabled: inst.enabled }), true),
      }, '⧉'),
      h('button', { class: 'btn icon tiny danger', title: 'Remove', onclick: () =>
          set(app, (s) => {
            s.effects.splice(i, 1);
            app.pruneKeyframes(s);
          }, true),
      }, '×'),
    );
    const body = collapsed
      ? null
      : h(
          'div',
          { class: 'fx-body' },
          ...def.params.map((pd) =>
            param(app, `effects.${inst.uid}.${pd.key}`, pd, inst.params[pd.key], (s, v) => {
              const fx = s.effects.find((e) => e.uid === inst.uid);
              if (fx) fx.params = { ...fx.params, [pd.key]: v };
            }),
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

  return [
    add,
    list.length
      ? toggleRow('Effects at source resolution', app.s.effectsHiRes, (v) => set(app, (s) => (s.effectsHiRes = v), true))
      : null,
    list.length && app.s.effectsHiRes
      ? h('p', { class: 'hint' }, 'Effects run after upscaling, so scanlines and CRT masks stay fine at large pixel sizes. Slower.')
      : null,
    ...(cards.filter(Boolean) as HTMLElement[]),
    list.length
      ? h('button', { class: 'btn ghost small', onclick: () =>
            set(app, (s) => {
              s.effects = [];
              app.pruneKeyframes(s);
            }, true),
        }, 'Clear all effects')
      : h('p', { class: 'hint' }, 'Stack effects on top of the dither. They run top to bottom; drag to reorder.'),
  ].filter(Boolean) as HTMLElement[];
}

function animationSection(app: App): HTMLElement[] {
  const a = app.s.animation;
  const row = (key: keyof typeof a, label: string, min: number, max: number, step: number, unit?: string, hint?: string) =>
    rangeRow({
      label,
      value: a[key],
      min,
      max,
      step,
      unit,
      hint,
      def: DEFAULT_ANIMATION[key],
      onInput: (v) => set(app, (s) => (s.animation[key] = v)),
    });
  return [
    h('p', { class: 'hint' }, 'Animate the dither itself — works on stills (as a loop), video and camera. Press Space to play.'),
    row('fps', 'Frame rate', 1, 60, 1, ' fps'),
    app.source.kind === 'image' ? row('duration', 'Loop length', 0.5, 20, 0.1, ' s') : null,
    row('boil', 'Noise boil', 0, 30, 0.5, '/s', 'How often the noise reseeds. Gives a hand-drawn “boiling” look.'),
    row('jitter', 'Jitter', 0, 1, 0.01, '', 'Random noise added before quantization each frame.'),
    row('scrollX', 'Scroll X', -200, 200, 1, ' px/s'),
    row('scrollY', 'Scroll Y', -200, 200, 1, ' px/s'),
    row('rotate', 'Rotate pattern', -180, 180, 1, '°/s'),
    row('pulse', 'Tone pulse', 0, 1, 0.01),
    row('zoomPulse', 'Scale pulse', 0, 0.9, 0.01),
    row('pulseSpeed', 'Pulse speed', 0.05, 4, 0.05, ' Hz'),
    h('div', { class: 'btn-row' },
      h('button', { class: 'btn', onclick: () => app.togglePlay() }, app.ui.playing ? 'Pause' : 'Play'),
      h('button', { class: 'btn ghost', onclick: () => set(app, (s) => (s.animation = { ...DEFAULT_ANIMATION }), true) }, 'Reset'),
    ),
  ].filter(Boolean) as HTMLElement[];
}

function exportSection(app: App): HTMLElement[] {
  const o = app.ui.exportOpts;
  const fmt = FORMATS.find((f) => f.value === o.format)!;
  const proc = app.source.processSize(app.s.pixelSize, app.ui.maxSize);
  const scale = app.exportScale();
  const out: (HTMLElement | null)[] = [
    selectRow('Format', o.format, FORMATS.map((f) => ({ value: f.value, label: f.label })), (v) => {
      o.format = v as typeof o.format;
      app.refresh(true);
    }),
    selectRow(
      'Scale',
      String(o.scale),
      [
        { value: '0', label: `Match source (${app.s.pixelSize}×)` },
        ...[1, 2, 3, 4, 6, 8].map((v) => ({ value: String(v), label: `${v}×` })),
      ],
      (v) => {
        o.scale = +v;
        app.refresh(true);
      },
    ),
    o.format === 'jpg' || o.format === 'webp'
      ? rangeRow({ label: 'Quality', value: o.quality, min: 0.3, max: 1, step: 0.01, onInput: (v) => (o.quality = v) })
      : null,
    o.format === 'svg' ? toggleRow('Transparent background', o.svgTransparent, (v) => (o.svgTransparent = v)) : null,
    o.format === 'mp4' && app.source.kind === 'video' ? toggleRow('Include source audio', o.audio !== false, (v) => (o.audio = v)) : null,
    o.format === 'svg' ? toggleRow('Darkest color only (plotter / embroidery)', o.svgDarkestOnly, (v) => (o.svgDarkestOnly = v)) : null,
    h(
      'div',
      { class: 'info' },
      `${proc.width * (o.format === 'svg' ? 1 : scale)}×${proc.height * (o.format === 'svg' ? 1 : scale)} px`,
      fmt.animated ? ` · ${app.exportFrameCount()} frames @ ${app.s.animation.fps} fps` : '',
    ),
    fmt.animated && !app.animated && app.source.kind === 'image'
      ? h('p', { class: 'hint warn' }, 'Nothing is animated yet: turn on noise boil, scroll or an animated effect.')
      : null,
    h(
      'div',
      { class: 'btn-row' },
      h('button', { class: 'btn accent', onclick: () => app.exportCurrent() }, `Export ${fmt.label.split(' ')[0]}`),
      h('button', { class: 'btn', title: 'Copy PNG to clipboard', onclick: () => app.copyImage() }, 'Copy'),
    ),
    h('button', { class: 'btn ghost small', onclick: () => app.batch() }, 'Batch process images → ZIP…'),
  ];
  return out.filter(Boolean) as HTMLElement[];
}

function keyframesSection(app: App): HTMLElement[] {
  const tracks = Object.entries(app.s.keyframes);
  const intro = h(
    'p',
    { class: 'hint' },
    'Hover a slider and click ◇ to keyframe it at the playhead. Move the playhead and change the value to add more keys. ◆ on the timeline jumps to a key.',
  );
  if (!tracks.length) return [intro];
  const fmt = (v: number) => (Math.abs(v) >= 10 ? v.toFixed(0) : v.toFixed(2));
  const rows = tracks.map(([path, keys]) => {
    const ease = keys.every((k) => k.ease === keys[0].ease) ? keys[0].ease : '';
    const sel = h(
      'select',
      {
        class: 'small-select',
        title: 'Interpolation',
        onchange: () =>
          set(app, (s) => {
            s.keyframes[path] = s.keyframes[path].map((k) => ({ ...k, ease: sel.value as Ease }));
          }, true),
      },
      ease ? null : h('option', { value: '' }, 'Mixed'),
      ...EASES.map(([v, l]) => h('option', { value: v }, l)),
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
          title: 'Delete track',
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
            title: 'Jump to key · right-click to delete',
            onclick: () => void app.seek(k.t),
            oncontextmenu: (e: Event) => {
              e.preventDefault();
              set(app, (s) => {
                const rest = s.keyframes[path].filter((x) => x !== s.keyframes[path].find((y) => y.t === k.t));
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
    h('button', { class: 'btn ghost small', onclick: () => set(app, (s) => (s.keyframes = {}), true) }, 'Clear all keyframes'),
  ];
}

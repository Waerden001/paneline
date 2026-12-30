// Colour presets. A preset is a terminal palette; the app chrome (sidebar, header, dialogs)
// is derived from it by `chromeVars`, so the whole window follows the preset. Ids are lowercase
// slugs persisted in settings.json via api.setTerminalTheme; `null` there means the default.
// Palettes are the published ones of each theme: the 16 ANSI colours, background, foreground
// and cursor as the theme ships them for terminals (One Light and Everforest map their editor
// palettes onto ANSI). Selection colours are translucent so text stays readable under them.
// A removed preset id (e.g. "github-light", "nord") falls back to the default through presetById.
import type { ITheme } from "@xterm/xterm";

export interface TerminalPreset {
  id: string;
  name: string;
  isDark: boolean;
  theme: ITheme;
}

export const DEFAULT_THEME_ID = "paneline-light";

export const PRESETS: readonly TerminalPreset[] = [
  // ---------- Light ----------
  {
    id: "paneline-light",
    name: "PaneLine Light",
    isDark: false,
    theme: {
      background: "#ffffff",
      foreground: "#1f2328",
      cursor: "#1f2328",
      cursorAccent: "#ffffff",
      selectionBackground: "rgba(37, 99, 235, 0.18)",
      selectionInactiveBackground: "rgba(110, 119, 129, 0.16)",
      black: "#1f2328",
      red: "#c4314b",
      green: "#1a7f37",
      yellow: "#9a6700",
      blue: "#0969da",
      magenta: "#8250df",
      cyan: "#1b7c83",
      white: "#6e7781",
      brightBlack: "#57606a",
      brightRed: "#a40e26",
      brightGreen: "#116329",
      brightYellow: "#7d4e00",
      brightBlue: "#0550ae",
      brightMagenta: "#6639ba",
      brightCyan: "#136061",
      brightWhite: "#8c959f",
    },
  },
  {
    // Atom One Light (atom/one-light-syntax) palette mapped onto ANSI.
    id: "one-light",
    name: "One Light",
    isDark: false,
    theme: {
      background: "#fafafa",
      foreground: "#383a42",
      cursor: "#526fff",
      cursorAccent: "#fafafa",
      selectionBackground: "rgba(56, 58, 66, 0.12)",
      selectionInactiveBackground: "rgba(56, 58, 66, 0.07)",
      black: "#383a42",
      red: "#e45649",
      green: "#50a14f",
      yellow: "#c18401",
      blue: "#4078f2",
      magenta: "#a626a4",
      cyan: "#0184bc",
      white: "#a0a1a7",
      brightBlack: "#696c77",
      brightRed: "#ca1243",
      brightGreen: "#50a14f",
      brightYellow: "#986801",
      brightBlue: "#4078f2",
      brightMagenta: "#a626a4",
      brightCyan: "#0184bc",
      brightWhite: "#d3d4d7",
    },
  },
  {
    // Solarized (Ethan Schoonover), light background: base3 / base00, standard ANSI mapping.
    id: "solarized-light",
    name: "Solarized Light",
    isDark: false,
    theme: {
      background: "#fdf6e3",
      foreground: "#657b83",
      cursor: "#586e75",
      cursorAccent: "#fdf6e3",
      selectionBackground: "rgba(7, 54, 66, 0.14)",
      selectionInactiveBackground: "rgba(7, 54, 66, 0.08)",
      black: "#073642",
      red: "#dc322f",
      green: "#859900",
      yellow: "#b58900",
      blue: "#268bd2",
      magenta: "#d33682",
      cyan: "#2aa198",
      white: "#eee8d5",
      brightBlack: "#002b36",
      brightRed: "#cb4b16",
      brightGreen: "#586e75",
      brightYellow: "#657b83",
      brightBlue: "#839496",
      brightMagenta: "#6c71c4",
      brightCyan: "#93a1a1",
      brightWhite: "#fdf6e3",
    },
  },
  {
    // Catppuccin Latte (catppuccin/catppuccin terminal ports).
    id: "catppuccin-latte",
    name: "Catppuccin Latte",
    isDark: false,
    theme: {
      background: "#eff1f5",
      foreground: "#4c4f69",
      cursor: "#dc8a78",
      cursorAccent: "#eff1f5",
      selectionBackground: "rgba(124, 127, 147, 0.22)",
      selectionInactiveBackground: "rgba(124, 127, 147, 0.12)",
      black: "#5c5f77",
      red: "#d20f39",
      green: "#40a02b",
      yellow: "#df8e1d",
      blue: "#1e66f5",
      magenta: "#ea76cb",
      cyan: "#179299",
      white: "#acb0be",
      brightBlack: "#6c6f85",
      brightRed: "#d20f39",
      brightGreen: "#40a02b",
      brightYellow: "#df8e1d",
      brightBlue: "#1e66f5",
      brightMagenta: "#ea76cb",
      brightCyan: "#179299",
      brightWhite: "#bcc0cc",
    },
  },
  {
    // Gruvbox (morhetz/gruvbox), light, medium contrast.
    id: "gruvbox-light",
    name: "Gruvbox Light",
    isDark: false,
    theme: {
      background: "#fbf1c7",
      foreground: "#3c3836",
      cursor: "#3c3836",
      cursorAccent: "#fbf1c7",
      selectionBackground: "rgba(60, 56, 54, 0.14)",
      selectionInactiveBackground: "rgba(60, 56, 54, 0.08)",
      black: "#fbf1c7",
      red: "#cc241d",
      green: "#98971a",
      yellow: "#d79921",
      blue: "#458588",
      magenta: "#b16286",
      cyan: "#689d6a",
      white: "#7c6f64",
      brightBlack: "#928374",
      brightRed: "#9d0006",
      brightGreen: "#79740e",
      brightYellow: "#b57614",
      brightBlue: "#076678",
      brightMagenta: "#8f3f71",
      brightCyan: "#427b58",
      brightWhite: "#3c3836",
    },
  },
  {
    // Rosé Pine Dawn (rose-pine terminal ports).
    id: "rose-pine-dawn",
    name: "Rosé Pine Dawn",
    isDark: false,
    theme: {
      background: "#faf4ed",
      foreground: "#575279",
      cursor: "#cecacd",
      cursorAccent: "#575279",
      selectionBackground: "rgba(87, 82, 121, 0.14)",
      selectionInactiveBackground: "rgba(87, 82, 121, 0.08)",
      black: "#f2e9e1",
      red: "#b4637a",
      green: "#286983",
      yellow: "#ea9d34",
      blue: "#56949f",
      magenta: "#907aa9",
      cyan: "#d7827e",
      white: "#575279",
      brightBlack: "#9893a5",
      brightRed: "#b4637a",
      brightGreen: "#286983",
      brightYellow: "#ea9d34",
      brightBlue: "#56949f",
      brightMagenta: "#907aa9",
      brightCyan: "#d7827e",
      brightWhite: "#575279",
    },
  },
  {
    // Tokyo Night (folke/tokyonight.nvim, "day" style, extras/xterm).
    id: "tokyo-night-day",
    name: "Tokyo Night Day",
    isDark: false,
    theme: {
      background: "#e1e2e7",
      foreground: "#3760bf",
      cursor: "#3760bf",
      cursorAccent: "#e1e2e7",
      selectionBackground: "rgba(55, 96, 191, 0.16)",
      selectionInactiveBackground: "rgba(55, 96, 191, 0.09)",
      black: "#b4b5b9",
      red: "#f52a65",
      green: "#587539",
      yellow: "#8c6c3e",
      blue: "#2e7de9",
      magenta: "#9854f1",
      cyan: "#007197",
      white: "#6172b0",
      brightBlack: "#a1a6c5",
      brightRed: "#ff4774",
      brightGreen: "#5c8524",
      brightYellow: "#a27629",
      brightBlue: "#358aff",
      brightMagenta: "#a463ff",
      brightCyan: "#007ea8",
      brightWhite: "#3760bf",
    },
  },
  {
    // Everforest (sainnhe/everforest), light, medium contrast; palette mapped onto ANSI.
    id: "everforest-light",
    name: "Everforest Light",
    isDark: false,
    theme: {
      background: "#fdf6e3",
      foreground: "#5c6a72",
      cursor: "#5c6a72",
      cursorAccent: "#fdf6e3",
      selectionBackground: "rgba(92, 106, 114, 0.14)",
      selectionInactiveBackground: "rgba(92, 106, 114, 0.08)",
      black: "#5c6a72",
      red: "#f85552",
      green: "#8da101",
      yellow: "#dfa000",
      blue: "#3a94c5",
      magenta: "#df69ba",
      cyan: "#35a77c",
      white: "#a6b0a0",
      brightBlack: "#829181",
      brightRed: "#e66868",
      brightGreen: "#93b259",
      brightYellow: "#dfa000",
      brightBlue: "#3a94c5",
      brightMagenta: "#df69ba",
      brightCyan: "#35a77c",
      brightWhite: "#939f91",
    },
  },

  // ---------- Dark ----------
  {
    // One Dark Pro (Binaryify/OneDark-Pro) terminal colours.
    id: "one-dark",
    name: "One Dark",
    isDark: true,
    theme: {
      background: "#282c34",
      foreground: "#abb2bf",
      cursor: "#528bff",
      cursorAccent: "#282c34",
      selectionBackground: "rgba(103, 118, 150, 0.38)",
      selectionInactiveBackground: "rgba(103, 118, 150, 0.22)",
      black: "#3f4451",
      red: "#e05561",
      green: "#8cc265",
      yellow: "#d18f52",
      blue: "#4aa5f0",
      magenta: "#c162de",
      cyan: "#42b3c2",
      white: "#d7dae0",
      brightBlack: "#4f5666",
      brightRed: "#ff616e",
      brightGreen: "#a5e075",
      brightYellow: "#f0a45d",
      brightBlue: "#4dc4ff",
      brightMagenta: "#de73ff",
      brightCyan: "#4cd1e0",
      brightWhite: "#e6e6e6",
    },
  },
  {
    // Solarized (Ethan Schoonover), dark background: base03 / base0, standard ANSI mapping.
    id: "solarized-dark",
    name: "Solarized Dark",
    isDark: true,
    theme: {
      background: "#002b36",
      foreground: "#839496",
      cursor: "#93a1a1",
      cursorAccent: "#002b36",
      selectionBackground: "rgba(147, 161, 161, 0.22)",
      selectionInactiveBackground: "rgba(147, 161, 161, 0.12)",
      black: "#073642",
      red: "#dc322f",
      green: "#859900",
      yellow: "#b58900",
      blue: "#268bd2",
      magenta: "#d33682",
      cyan: "#2aa198",
      white: "#eee8d5",
      brightBlack: "#002b36",
      brightRed: "#cb4b16",
      brightGreen: "#586e75",
      brightYellow: "#657b83",
      brightBlue: "#839496",
      brightMagenta: "#6c71c4",
      brightCyan: "#93a1a1",
      brightWhite: "#fdf6e3",
    },
  },
  {
    // Catppuccin Mocha (catppuccin/catppuccin terminal ports).
    id: "catppuccin-mocha",
    name: "Catppuccin Mocha",
    isDark: true,
    theme: {
      background: "#1e1e2e",
      foreground: "#cdd6f4",
      cursor: "#f5e0dc",
      cursorAccent: "#1e1e2e",
      selectionBackground: "rgba(147, 153, 178, 0.3)",
      selectionInactiveBackground: "rgba(147, 153, 178, 0.18)",
      black: "#45475a",
      red: "#f38ba8",
      green: "#a6e3a1",
      yellow: "#f9e2af",
      blue: "#89b4fa",
      magenta: "#f5c2e7",
      cyan: "#94e2d5",
      white: "#bac2de",
      brightBlack: "#585b70",
      brightRed: "#f38ba8",
      brightGreen: "#a6e3a1",
      brightYellow: "#f9e2af",
      brightBlue: "#89b4fa",
      brightMagenta: "#f5c2e7",
      brightCyan: "#94e2d5",
      brightWhite: "#a6adc8",
    },
  },
  {
    // Gruvbox (morhetz/gruvbox), dark, medium contrast.
    id: "gruvbox-dark",
    name: "Gruvbox Dark",
    isDark: true,
    theme: {
      background: "#282828",
      foreground: "#ebdbb2",
      cursor: "#ebdbb2",
      cursorAccent: "#282828",
      selectionBackground: "rgba(235, 219, 178, 0.2)",
      selectionInactiveBackground: "rgba(235, 219, 178, 0.12)",
      black: "#282828",
      red: "#cc241d",
      green: "#98971a",
      yellow: "#d79921",
      blue: "#458588",
      magenta: "#b16286",
      cyan: "#689d6a",
      white: "#a89984",
      brightBlack: "#928374",
      brightRed: "#fb4934",
      brightGreen: "#b8bb26",
      brightYellow: "#fabd2f",
      brightBlue: "#83a598",
      brightMagenta: "#d3869b",
      brightCyan: "#8ec07c",
      brightWhite: "#ebdbb2",
    },
  },
  {
    // Rosé Pine (rose-pine terminal ports).
    id: "rose-pine",
    name: "Rosé Pine",
    isDark: true,
    theme: {
      background: "#191724",
      foreground: "#e0def4",
      cursor: "#524f67",
      cursorAccent: "#e0def4",
      selectionBackground: "rgba(110, 106, 134, 0.35)",
      selectionInactiveBackground: "rgba(110, 106, 134, 0.2)",
      black: "#26233a",
      red: "#eb6f92",
      green: "#31748f",
      yellow: "#f6c177",
      blue: "#9ccfd8",
      magenta: "#c4a7e7",
      cyan: "#ebbcba",
      white: "#e0def4",
      brightBlack: "#6e6a86",
      brightRed: "#eb6f92",
      brightGreen: "#31748f",
      brightYellow: "#f6c177",
      brightBlue: "#9ccfd8",
      brightMagenta: "#c4a7e7",
      brightCyan: "#ebbcba",
      brightWhite: "#e0def4",
    },
  },
  {
    // Tokyo Night (folke/tokyonight.nvim, "night" style, extras/xterm).
    id: "tokyo-night",
    name: "Tokyo Night",
    isDark: true,
    theme: {
      background: "#1a1b26",
      foreground: "#c0caf5",
      cursor: "#c0caf5",
      cursorAccent: "#1a1b26",
      selectionBackground: "rgba(51, 70, 124, 0.7)",
      selectionInactiveBackground: "rgba(51, 70, 124, 0.4)",
      black: "#15161e",
      red: "#f7768e",
      green: "#9ece6a",
      yellow: "#e0af68",
      blue: "#7aa2f7",
      magenta: "#bb9af7",
      cyan: "#7dcfff",
      white: "#a9b1d6",
      brightBlack: "#414868",
      brightRed: "#f7768e",
      brightGreen: "#9ece6a",
      brightYellow: "#e0af68",
      brightBlue: "#7aa2f7",
      brightMagenta: "#bb9af7",
      brightCyan: "#7dcfff",
      brightWhite: "#c0caf5",
    },
  },
  {
    // Dracula (draculatheme.com spec).
    id: "dracula",
    name: "Dracula",
    isDark: true,
    theme: {
      background: "#282a36",
      foreground: "#f8f8f2",
      cursor: "#f8f8f2",
      cursorAccent: "#282a36",
      selectionBackground: "rgba(68, 71, 90, 0.85)",
      selectionInactiveBackground: "rgba(68, 71, 90, 0.5)",
      black: "#21222c",
      red: "#ff5555",
      green: "#50fa7b",
      yellow: "#f1fa8c",
      blue: "#bd93f9",
      magenta: "#ff79c6",
      cyan: "#8be9fd",
      white: "#f8f8f2",
      brightBlack: "#6272a4",
      brightRed: "#ff6e6e",
      brightGreen: "#69ff94",
      brightYellow: "#ffffa5",
      brightBlue: "#d6acff",
      brightMagenta: "#ff92df",
      brightCyan: "#a4ffff",
      brightWhite: "#ffffff",
    },
  },
  {
    // Ubuntu's terminal: aubergine background, Tango palette (iTerm2-Color-Schemes "Ubuntu").
    id: "ubuntu",
    name: "Ubuntu",
    isDark: true,
    theme: {
      background: "#300a24",
      foreground: "#eeeeec",
      cursor: "#ffffff",
      cursorAccent: "#300a24",
      selectionBackground: "rgba(238, 238, 236, 0.22)",
      selectionInactiveBackground: "rgba(238, 238, 236, 0.12)",
      black: "#2e3436",
      red: "#cc0000",
      green: "#4e9a06",
      yellow: "#c4a000",
      blue: "#3465a4",
      magenta: "#75507b",
      cyan: "#06989a",
      white: "#d3d7cf",
      brightBlack: "#555753",
      brightRed: "#ef2929",
      brightGreen: "#8ae234",
      brightYellow: "#fce94f",
      brightBlue: "#729fcf",
      brightMagenta: "#ad7fa8",
      brightCyan: "#34e2e2",
      brightWhite: "#eeeeec",
    },
  },
];

const DEFAULT_PRESET = PRESETS.find((p) => p.id === DEFAULT_THEME_ID)!;

/** The preset for a saved id; `null`, unknown or removed ids fall back to the default. */
export function presetById(id: string | null | undefined): TerminalPreset {
  return PRESETS.find((p) => p.id === id) ?? DEFAULT_PRESET;
}

// ---------- app chrome derived from a preset ----------

type Rgb = [number, number, number];

function parse(color: string | undefined, fallback: Rgb): Rgb {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec((color ?? "").trim());
  if (!m) return fallback;
  const h =
    m[1].length === 3
      ? m[1]
          .split("")
          .map((c) => c + c)
          .join("")
      : m[1];
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb;
}

const hex = (c: Rgb) =>
  "#" +
  c
    .map((v) =>
      Math.max(0, Math.min(255, Math.round(v)))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("");

/** `a` with `share` (0..1) of `b` mixed in, in sRGB. */
const mix = (a: Rgb, b: Rgb, share: number): Rgb =>
  a.map((v, i) => v + (b[i] - v) * share) as Rgb;

const rgba = (c: Rgb, alpha: number) =>
  `rgba(${c.map((v) => Math.round(v)).join(", ")}, ${alpha})`;

function luminance(c: Rgb): number {
  const [r, g, b] = c.map((v) => {
    const x = v / 255;
    return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio between two colours (1..21). */
export function contrast(a: string, b: string): number {
  const la = luminance(parse(a, [0, 0, 0]));
  const lb = luminance(parse(b, [255, 255, 255]));
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Move `c` towards `to` until it reaches `ratio` against `bg` (or `to` itself). */
function readable(c: Rgb, bg: Rgb, to: Rgb, ratio: number): Rgb {
  let out = c;
  for (let i = 0; i <= 20; i++) {
    out = mix(c, to, i / 20);
    if (contrast(hex(out), hex(bg)) >= ratio) break;
  }
  return out;
}

const WHITE: Rgb = [255, 255, 255];
const BLACK: Rgb = [0, 0, 0];

/**
 * The default preset keeps the app's own accent and status colours rather than taking them
 * from its palette: [accent, green, amber, red].
 */
const OWN_COLOURS: Record<string, [string, string, string, string]> = {
  [DEFAULT_THEME_ID]: ["#2563eb", "#22a559", "#e0a106", "#d93a3a"],
};

/** Of white and near-black, the one that reads better on `fill`. */
function textOn(fill: string): string {
  return contrast("#ffffff", fill) >= contrast("#10131a", fill)
    ? "#ffffff"
    : "#10131a";
}

/**
 * CSS variables of the app chrome for a preset (see app.css for what each is used for). The
 * greys and text colours are mixes of the preset's background and foreground, so the chrome is
 * a quieter relative of the terminal: white and near-black for the default preset, cream for
 * Solarized Light, aubergine for Ubuntu. The accent is the palette's blue, the status colours
 * its green, yellow and red, each nudged until it is readable on the background.
 * Mixed here rather than with CSS `color-mix()`, which older macOS WebKit lacks.
 */
export function chromeVars(preset: TerminalPreset): Record<string, string> {
  const th = preset.theme;
  const dark = preset.isDark;
  const bg = parse(th.background, dark ? [30, 30, 34] : WHITE);
  const fg = parse(th.foreground, dark ? [220, 222, 228] : [31, 35, 40]);
  /** Background with `share` of the foreground: the greys. */
  const g = (share: number) => hex(mix(bg, fg, share));
  const far = dark ? WHITE : BLACK; // the direction that adds contrast

  const own = OWN_COLOURS[preset.id];
  /** HSV saturation: how far a colour is from grey. */
  const vividness = (c: Rgb) => {
    const max = Math.max(...c);
    return max === 0 ? 0 : (max - Math.min(...c)) / max;
  };
  // A dark preset's bright variant usually reads better on its background, but some palettes
  // (Solarized) fill the bright slots with greys: take the bright one only if it is a colour.
  const pick = (
    i: number,
    normal: string | undefined,
    bright: string | undefined,
    fallback: Rgb,
    ratio: number,
  ) => {
    if (own) return parse(own[i], fallback);
    const n = parse(normal, fallback);
    const b = parse(bright, n);
    const base = dark && vividness(b) >= vividness(n) * 0.7 ? b : n;
    return readable(base, bg, far, ratio);
  };
  const accent = pick(
    0,
    th.blue,
    th.brightBlue,
    [37, 99, 235],
    dark ? 5.5 : 4.5,
  );
  const green = pick(1, th.green, th.brightGreen, [34, 165, 89], 3);
  const amber = pick(
    2,
    th.yellow,
    th.brightYellow,
    [224, 161, 6],
    dark ? 3 : 2.4,
  );
  const red = pick(3, th.red, th.brightRed, [217, 58, 58], 3.6);
  // Text on a tinted banner: the status colour pushed well towards the text colour.
  const onTint = (c: Rgb) => hex(readable(mix(c, fg, 0.35), bg, far, 6));
  const tint = (c: Rgb, share: number) => hex(mix(bg, c, share));
  const accentHex = hex(accent);

  return {
    "--surface": hex(bg),
    "--surface-2": g(dark ? 0.035 : 0.02),
    "--sidebar-bg": dark ? hex(mix(bg, BLACK, 0.16)) : g(0.04),
    "--grey-100": g(dark ? 0.07 : 0.05),
    "--grey-150": g(dark ? 0.11 : 0.08),
    "--grey-200": g(dark ? 0.16 : 0.12),
    "--grey-400": g(dark ? 0.42 : 0.33),
    "--border": g(dark ? 0.13 : 0.11),
    "--border-strong": g(dark ? 0.22 : 0.18),
    "--selected-bg": g(dark ? 0.14 : 0.105),
    // Text: the preset's foreground and two fainter steps of it, each kept readable (some
    // palettes, Solarized for one, have a foreground that is faint to begin with).
    "--text-1": hex(readable(dark ? mix(fg, WHITE, 0.25) : fg, bg, far, 9)),
    "--text-2": hex(readable(mix(fg, bg, dark ? 0.14 : 0.2), bg, far, 5.5)),
    "--text-3": hex(readable(mix(fg, bg, dark ? 0.4 : 0.48), bg, far, 3.1)),

    "--accent": accentHex,
    "--accent-strong": hex(mix(accent, far, dark ? 0.22 : 0.16)),
    "--accent-soft": rgba(accent, dark ? 0.2 : 0.1),
    "--focus-ring": rgba(accent, dark ? 0.6 : 0.45),
    // Text on an accent / red fill (primary and destructive buttons, a hovered menu item).
    "--on-accent": textOn(accentHex),

    "--green": hex(green),
    "--amber": hex(amber),
    "--red": hex(red),
    "--red-strong": hex(mix(red, far, dark ? 0.2 : 0.14)),
    "--on-red": textOn(hex(red)),

    "--warn-bg": tint(amber, dark ? 0.16 : 0.1),
    "--warn-border": tint(amber, dark ? 0.36 : 0.3),
    "--warn-text": onTint(amber),
    "--err-bg": tint(red, dark ? 0.16 : 0.07),
    "--err-border": tint(red, dark ? 0.4 : 0.24),
    "--err-text": onTint(red),
    "--ok-bg": tint(green, dark ? 0.16 : 0.08),
    "--ok-border": tint(green, dark ? 0.4 : 0.3),
    "--ok-text": onTint(green),

    // Floating things (menus, dialogs, popovers): a little lifted off a dark background.
    "--float-bg": dark ? g(0.06) : hex(bg),
    "--shadow-color": dark ? "rgba(0, 0, 0, 0.55)" : "rgba(15, 18, 25, 0.16)",
    "--overlay": dark ? "rgba(0, 0, 0, 0.5)" : "rgba(20, 22, 28, 0.28)",
    "--hover-veil": dark ? "rgba(255, 255, 255, 0.07)" : "rgba(0, 0, 0, 0.06)",
  };
}

/** Put a preset's chrome on the document: variables, `data-theme` and the native colour scheme. */
export function applyChrome(preset: TerminalPreset): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  for (const [k, v] of Object.entries(chromeVars(preset)))
    root.style.setProperty(k, v);
  root.dataset.theme = preset.isDark ? "dark" : "light";
  root.style.colorScheme = preset.isDark ? "dark" : "light";
}

import {
  REQUIRED_THEME_COLORS,
  THEME_PRESET_IDS,
  type Template,
  type ThemePresetId,
} from '../../schema/layout.ts';

export { THEME_PRESET_IDS, type ThemePresetId };

/**
 * PPTX 主题配色方案与 WCAG 对比度校验。
 *
 * 为不同学段与学科提供经过 WCAG AA 对比度验证的语义色板，
 * 并供 `ppt/theme/theme1.xml` 主题色槽（clrScheme）重写使用。
 */

export type ThemeColorRole = (typeof REQUIRED_THEME_COLORS)[number];
export type ThemeColors = Record<ThemeColorRole, string>;

export interface ThemePalette {
  id: ThemePresetId;
  name: string;
  description: string;
  colors: ThemeColors;
}

export const THEME_PRESETS: Record<ThemePresetId, ThemePalette> = {
  default: {
    id: 'default',
    name: '深海学术蓝',
    description: '适用于数学、物理、信息科技及通用理科课堂',
    colors: {
      primary: '1F4E79',
      accent: 'B34F0B',
      text: '262626',
      muted: '595959',
      light: 'EAF1FB',
      white: 'FFFFFF',
      line: 'BFBFBF',
    },
  },
  nature: {
    id: 'nature',
    name: '苍松科学绿',
    description: '适用于生物、地理、化学及自然科学探究课堂',
    colors: {
      primary: '1B4332',
      accent: 'B45309',
      text: '1C2420',
      muted: '4A5550',
      light: 'EDF5F0',
      white: 'FFFFFF',
      line: 'B7C9BF',
    },
  },
  humanities: {
    id: 'humanities',
    name: '典雅人文绛',
    description: '适用于语文、历史、政治与中小学文科阅读课堂',
    colors: {
      primary: '2D3250',
      accent: '9E2A2B',
      text: '262322',
      muted: '5C5552',
      light: 'F9F1EE',
      white: 'FFFFFF',
      line: 'D4C4BE',
    },
  },
  elementary: {
    id: 'elementary',
    name: '明快启蒙蓝',
    description: '适用于小学阶段各学科的明快高辨识度教学课件',
    colors: {
      primary: '0F4C81',
      accent: 'C2410C',
      text: '1F2937',
      muted: '4B5563',
      light: 'EFF6FF',
      white: 'FFFFFF',
      line: 'BFDBFE',
    },
  },
};

function channelLuminance(byte: number): number {
  const srgb = byte / 255;
  return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
}

/** 计算两个 6 位 RGB 十六进制颜色之间的 WCAG 2.1 相对对比度（范围 1..21）。 */
export function contrastRatio(hexA: string, hexB: string): number {
  const parse = (hex: string): [number, number, number] => {
    const clean = hex.replace(/^#/, '');
    if (!/^[0-9A-Fa-f]{6}$/.test(clean)) {
      throw new Error(`无效的 6 位颜色值：${hex}`);
    }
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16),
    ];
  };
  const lum = (rgb: [number, number, number]): number =>
    0.2126 * channelLuminance(rgb[0]) +
    0.7152 * channelLuminance(rgb[1]) +
    0.0722 * channelLuminance(rgb[2]);

  const l1 = lum(parse(hexA));
  const l2 = lum(parse(hexB));
  const brighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (brighter + 0.05) / (darker + 0.05);
}

/**
 * 解析最终用于渲染的模板色表：
 * 未指定 `themePreset` 时保留模板自身颜色，指定后按预设覆盖语义主色。
 */
export function resolveDeckPalette(
  template: Template,
  themePreset?: ThemePresetId,
): Record<string, string> {
  if (!themePreset) {
    return { ...template.theme.colors };
  }
  const preset = THEME_PRESETS[themePreset];
  return {
    ...template.theme.colors,
    ...preset.colors,
  };
}

/** 根据教案学段与学科自动挑选最合适的主题预设。 */
export function selectThemePresetForLesson(stage: string, subject: string): ThemePresetId {
  if (/小学/.test(stage)) {
    return 'elementary';
  }
  if (/语文|历史|政治|道法|道德与法治|英语|外语|文学/.test(subject)) {
    return 'humanities';
  }
  if (/生物|地理|化学|科学|自然|生态|环境/.test(subject)) {
    return 'nature';
  }
  return 'default';
}

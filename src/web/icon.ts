/**
 * 应用图标单一信源（Meta / OpenAI 极简流体双环 + 启发星芒风格）。
 *
 * 同一份矢量 SVG 用于：
 * - macOS 打包时通过 `sharp` 渲染为多分辨率 `AppIcon.icns`（带 HIG 安全外边距）；
 * - Web 启动器页面 favicon 与顶部品牌图标（裁剪至圆角方形主体，保证 16–32px 清晰饱满）。
 */
export function renderAppIconSvg(options: { cropForFavicon?: boolean } = {}): string {
  const viewBox = options.cropForFavicon ? '100 100 824 824' : '0 0 1024 1024';
  const outerShadow = options.cropForFavicon
    ? ''
    : '\n  <rect x="100" y="114" width="824" height="824" rx="185" fill="#050912" opacity="0.28"/>';

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}">
  <defs>
    <linearGradient id="tdIconBg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0E1525"/>
      <stop offset="100%" stop-color="#1D2A3F"/>
    </linearGradient>
    <radialGradient id="tdIconGlow" cx="50%" cy="48%" r="48%">
      <stop offset="0%" stop-color="#38BDF8" stop-opacity="0.16"/>
      <stop offset="100%" stop-color="#38BDF8" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="tdRibbonFlow" gradientUnits="userSpaceOnUse" x1="250" y1="450" x2="774" y2="640">
      <stop offset="0%" stop-color="#FFFFFF"/>
      <stop offset="40%" stop-color="#E2E8F0"/>
      <stop offset="60%" stop-color="#38BDF8"/>
      <stop offset="100%" stop-color="#2563EB"/>
    </linearGradient>
    <linearGradient id="tdSparkAmber" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#FDE047"/>
      <stop offset="100%" stop-color="#F59E0B"/>
    </linearGradient>
  </defs>${outerShadow}
  <rect x="100" y="100" width="824" height="824" rx="185" fill="url(#tdIconBg)"/>
  <rect x="100" y="100" width="824" height="824" rx="185" fill="url(#tdIconGlow)"/>
  <rect x="104" y="104" width="816" height="816" rx="181" fill="none" stroke="#FFFFFF" stroke-opacity="0.12" stroke-width="5"/>
  <path d="M 512 545 C 568 482 612 438 680 438 C 742 438 774 484 774 545 C 774 606 742 652 680 652 C 612 652 568 608 512 545 C 456 482 412 438 344 438 C 282 438 250 484 250 545 C 250 606 282 652 344 652 C 412 652 456 608 512 545 Z" fill="none" stroke="url(#tdRibbonFlow)" stroke-width="76" stroke-linejoin="round" stroke-linecap="round"/>
  <path d="M 488 518 L 536 572" fill="none" stroke="#08101E" stroke-width="96" stroke-linecap="butt" opacity="0.28"/>
  <path d="M 430 626 C 460 600 486 574 512 545 C 538 516 564 490 594 464" fill="none" stroke="url(#tdRibbonFlow)" stroke-width="76" stroke-linecap="butt"/>
  <path d="M 512 268 C 518 314 528 324 574 330 C 528 336 518 346 512 392 C 506 346 496 336 450 330 C 496 324 506 314 512 268 Z" fill="url(#tdSparkAmber)"/>
</svg>`;
}

export const APP_ICON_SVG = renderAppIconSvg();

export const APP_FAVICON_DATA_URL = `data:image/svg+xml;base64,${Buffer.from(
  renderAppIconSvg({ cropForFavicon: true }),
  'utf8',
).toString('base64')}`;

/**
 * 图标渲染视图。
 *
 * 统一资源图标的创建逻辑，供列表页、详情页与收藏列表复用：
 * - 普通位图（.avif/.png/.webp 等）沿用 <img> 渲染，行为与旧代码一致；
 * - SVG 图标（以 .svg 结尾）异步拉取后作为**内联 SVG** 注入 DOM，
 *   使其 fill 可直接继承页面 currentColor，从而实时跟随主题的强调色
 *   （父容器加 mdui-text-color-theme-accent），背景保持透明。
 * - 条目可选提供 `iconDark`（深色版 SVG 地址）：提供时渲染明暗两个插槽
 *   （.xf-icon-slot），分别挂 mdui-visible-light-theme / mdui-visible-dark-theme，
 *   由 css/mdui.patch.css 的深浅色可见规则控制显隐——切主题零 JS 参与；
 *   未提供深色版时只渲染一个不带可见类的插槽，两种主题下都显示浅色版。
 *
 * 内联 SVG 属于远程内容，注入前经 sanitizeSvg 白名单净化，禁止脚本与外部引用。
 * 注入前还会重写 SVG 内部 id（id="…"/url(#…)/href="#…"），保证多个副本的
 * defs 不互相串引用——Chrome 不会从可见元素解析 display:none 子树里的
 * paint server（渐变/图案），重复 id 必须消除，否则暗色主题下渐变图标会变透明。
 */

import { getText } from '../http/client.js';
import { logWarn } from '../common/logger.js';
import { t } from '../common/i18n.js';

// 每份内联 SVG 副本的唯一 id 前缀。
let iconSeq = 0;

/**
 * 重写 SVG 源文本里的内部引用 id，使每个注入副本自成一体。
 * @param {string} text SVG 源文本
 * @returns {string} 重写 id 后的源文本
 */
function uniquifySvgIds(text) {
  const prefix = `xfi${++iconSeq}-`;
  return text
    .replace(/\bid="/g, `id="${prefix}`)
    .replace(/url\(#/g, `url(#${prefix}`)
    .replace(/href="#/g, `href="#${prefix}`);
}

/** 判定一个图标地址是否为 SVG。仅看扩展名，忽略 query/hash。 */
export function isSvgIcon(icon) {
  if (typeof icon !== 'string' || !icon) return false;
  const path = icon.split(/[?#]/)[0];
  return /\.svg$/i.test(path);
}

/**
 * 净化 SVG DOM：移除可执行与可外部引用的内容。
 * 只做「删除危险节点/属性」的白名单式清理，不重写其余绘制属性，
 * 保证 currentColor 等继承行为不被破坏。
 * @param {SVGElement} svg 已解析的 SVG 根元素
 * @returns {SVGElement} 同一个（原地净化后的）SVG 根元素
 */
function sanitizeSvg(svg) {
  // 1) 移除脚本、外部嵌入与动画中的脚本入口。
  svg.querySelectorAll('script, foreignObject, iframe, object, embed, use').forEach((el) => el.remove());

  // 2) 移除所有 on* 事件属性与指向外部的 href / xlink:href（允许页内 #id 引用）。
  const walk = (el) => {
    for (const attr of Array.from(el.attributes || [])) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on')) {
        el.removeAttribute(attr.name);
        continue;
      }
      if (name === 'href' || name === 'xlink:href') {
        const value = String(attr.value || '').trim();
        if (!value.startsWith('#')) el.removeAttribute(attr.name);
      }
    }
    for (const child of Array.from(el.children || [])) walk(child);
  };
  walk(svg);

  return svg;
}

/**
 * 解析 SVG 文本为已净化的 SVG 元素；失败时返回 null。
 * @param {string} text SVG 源文本
 * @returns {SVGElement|null}
 */
function parseSvg(text) {
  try {
    const parsed = new DOMParser().parseFromString(text, 'image/svg+xml');
    // 解析失败时浏览器会返回包含 <parsererror> 的文档，需显式识别。
    if (!parsed || parsed.querySelector('parsererror')) return null;
    const svg = parsed.documentElement;
    if (!svg || svg.nodeName.toLowerCase() !== 'svg') return null;
    // 跨文档节点需导入到当前文档，否则无法直接插入。
    return document.importNode(svg, true);
  } catch (error) {
    logWarn(error, t('logger.context.parseSvgIcon'), { noToast: true });
    return null;
  }
}

/**
 * 向插槽注入 SVG；失败时回退为 <img>，保证不破坏页面。
 * @param {HTMLElement} slot .xf-icon-slot 插槽元素
 * @param {string} src SVG 地址
 * @param {string} [imgClassName] 回退 <img> 的类名
 */
function renderIconSvg(slot, src, imgClassName = '') {
  if (!src) return;

  const fallback = () => {
    const img = document.createElement('img');
    img.src = src;
    img.loading = 'lazy';
    if (imgClassName) img.className = imgClassName;
    slot.replaceChildren(img);
  };

  getText(src, { cache: true })
    .then((rawText) => {
      // 先重写内部 id 再解析，保证每份副本的 defs（渐变/图案）可独立解析。
      const text = uniquifySvgIds(rawText);
      const svg = parseSvg(text);
      if (!svg) {
        logWarn(t('common.icon.parseFailed', { src }), t('logger.context.svgIcon'), { noToast: true });
        fallback();
        return;
      }
      sanitizeSvg(svg);
      // 由插槽与 CSS 控制尺寸与颜色：SVG 自身铺满并继承 currentColor。
      svg.removeAttribute('width');
      svg.removeAttribute('height');
      svg.setAttribute('width', '100%');
      svg.setAttribute('height', '100%');
      svg.setAttribute('focusable', 'false');
      svg.setAttribute('aria-hidden', 'true');
      slot.replaceChildren(svg);
    })
    .catch((error) => {
      logWarn(error, t('logger.context.loadingSvgIcon', { src }), { noToast: true });
      fallback();
    });
}

/**
 * 创建一个主题插槽。显隐由 mdui-visible-light/dark-theme 类（css/mdui.patch.css）控制。
 * @param {string} src 该插槽渲染的图标地址
 * @param {string} visibleClass 仅浅/深色可见类
 * @param {string} [imgClassName] 回退 <img> 的类名
 * @returns {HTMLElement} 插槽元素
 */
function createIconSlot(src, visibleClass, imgClassName = '') {
  const slot = document.createElement('span');
  slot.className = `xf-icon-slot ${visibleClass}`;
  renderIconSvg(slot, src, imgClassName);
  return slot;
}

/**
 * 创建图标元素。
 *
 * 非 SVG：同步返回 <img>，与旧行为完全一致。
 * SVG：同步返回一个占位 <span> 包裹层，内部是明暗两个插槽异步填入内联 SVG；
 *      失败时在插槽内回退为 <img> 指向对应地址，保证不破坏页面。
 *
 * @param {{icon?: string, iconDark?: string, name?: string, size?: number, className?: string, imgClassName?: string}} options
 * @returns {HTMLElement} 图标元素（<img> 或 <span> 包裹层）
 */
export function createIconElement({ icon, iconDark = '', name = '', size = 24, className = '', imgClassName = '' } = {}) {
  const src = icon || '/media/img/picMissing.webp';

  if (!isSvgIcon(src)) {
    const img = document.createElement('img');
    img.src = src;
    img.alt = name;
    img.width = size;
    img.height = size;
    img.loading = 'lazy';
    if (imgClassName) img.className = imgClassName;
    if (className) img.className = (img.className ? img.className + ' ' : '') + className;
    return img;
  }

  // SVG 包裹层：承载尺寸与强调色（currentColor 由这里的文字色决定），背景透明。
  // 有独立深色版时渲染明暗两个插槽、由 CSS 可见类切换显隐；
  // 没有时只渲染一个不带可见类的插槽（两种主题下都显示浅色版）——
  // 不做「深色插槽浅色兜底」的双插槽，因为隐藏的浅色插槽会让深色副本
  // 跨树引用 display:none 里的 defs，Chrome 下渐变直接画不出来（透明）。
  const wrapper = document.createElement('span');
  wrapper.className = 'xf-icon-svg mdui-text-color-theme-accent';
  if (className) wrapper.className += ' ' + className;
  wrapper.style.width = `${size}px`;
  wrapper.style.height = `${size}px`;
  wrapper.setAttribute('role', 'img');
  wrapper.setAttribute('aria-label', name);

  const darkSrc = iconDark && iconDark !== src ? iconDark : src;
  if (darkSrc !== src) {
    wrapper.append(
      createIconSlot(src, 'mdui-visible-light-theme', imgClassName),
      createIconSlot(darkSrc, 'mdui-visible-dark-theme', imgClassName),
    );
  } else {
    wrapper.append(createIconSlot(src, '', imgClassName));
  }

  return wrapper;
}

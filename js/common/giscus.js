/**
 * giscus 评论区的主题同步。
 * 初始主题由 detail.html 中 giscus 脚本前的内联脚本按本地偏好计算，
 * 这里负责后续变化：<html data-xf-theme>（由 js/domain/theme.js 维护）
 * 变化时通过 postMessage 实时同步进 giscus 的 iframe。
 */

const GISCUS_ORIGIN = 'https://giscus.app';

let initialized = false;

/**
 * 把当前解析后的主题写入 giscus iframe。iframe 尚未插入（lazy 加载）时直接跳过。
 */
function syncTheme() {
  const frame = document.querySelector('iframe.giscus-frame');
  if (!frame) return;
  const theme = document.documentElement.dataset.xfTheme === 'dark' ? 'dark' : 'light';
  frame.contentWindow.postMessage({ giscus: { setConfig: { theme } } }, GISCUS_ORIGIN);
}

/**
 * 初始化主题同步。可在任意时刻调用，重复调用只生效一次。
 */
export function initGiscusThemeSync() {
  if (initialized) return;
  initialized = true;

  // data-xf-theme 变化（手动切换或 auto 模式跟随系统）时实时同步。
  new MutationObserver(syncTheme).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-xf-theme'],
  });
}

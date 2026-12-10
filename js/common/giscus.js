/**
 * giscus 评论区的主题同步。
 * giscus 脚本以 preferred_color_scheme 初始化，只能跟随操作系统；
 * 本站允许手动切换深浅色，这里把 <html data-xf-theme>（由 js/domain/theme.js 维护）
 * 通过 postMessage 实时同步进 giscus 的 iframe。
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

  // giscus 是 lazy 加载的，iframe 插入容器后再补一次同步，纠正初始 preferred_color_scheme 与手动偏好不一致的情况。
  const container = document.getElementById('giscus-container');
  if (container) {
    new MutationObserver(() => {
      if (container.querySelector('iframe.giscus-frame')) syncTheme();
    }).observe(container, { childList: true, subtree: true });
  }
}

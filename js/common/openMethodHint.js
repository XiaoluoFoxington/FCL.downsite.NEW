import { readPreference, writePreference } from '../domain/preferences.js';

/**
 * 详情页顶部的默认打开方式提示面板（与页面其他 mdui-panel-item 风格一致）。
 * 「不再显示」写入偏好后不再出现；行为设置页的对应开关可将其重置（关闭即恢复显示）。
 * 偏好键与 data/setting.json 中「不再显示详情页打开方式提示」的 storageKey 保持一致。
 */

const OPEN_METHOD_HINT_DISMISSED_KEY = 'fdn-detail-openHintDismissed';

/**
 * 初始化提示条：未被永久关闭时展示，并绑定「不再显示」按钮。
 * @param {HTMLElement} [container] 提示条容器，默认按 ID 查找（仅详情页存在）
 */
export function initOpenMethodHint(container = document.getElementById('openMethodHint')) {
  if (!container) return;
  const dismissed = readPreference(OPEN_METHOD_HINT_DISMISSED_KEY, 'false') === 'true';
  if (dismissed) return;

  container.hidden = false;
  window.mdui?.mutation();
  container.querySelector('#openMethodHintDismiss')?.addEventListener('click', () => {
    writePreference(OPEN_METHOD_HINT_DISMISSED_KEY, 'true');
    container.remove();
    window.mdui?.mutation();
  });
}

import { getFeedbackChannels } from '../repositories/siteRepository.js';
import { renderStatus, renderMessages, renderTableStatus, setErrorTitle, setSoftwareHeader } from './commonView.js';
import { isSafeNavigationUrl, joinUrl } from '../security/content.js';
import { createExternalLink } from './uiComponents.js';
import { createIconElement } from './iconView.js';
import { isBookmarked, toggleBookmark, onBookmarkChange, offBookmarkChange } from '../domain/bookmarks.js';
import { readPreference } from '../domain/preferences.js';
import { t, tOr, translateTag } from '../common/i18n.js';
import { createStickyColumn, createStickyTableHeader } from './stickyTable.js';
import { withShowHidden } from '../domain/visibility.js';

// 反馈渠道异步请求的取消控制器：renderDetail 成功或再次进入 renderDetailError 时 abort 旧的，
// 既保护 DOM 不被旧响应写入，也取消进行中的网络请求避免无谓流量。
let feedbackAbort = null;

const stickyHeaders = new WeakMap();

function refreshTables(elements) {
  for (const body of [elements.body, elements.mirrorInfoBody]) {
    const table = body.closest('table');
    const wrapper = table.parentElement;
    createStickyColumn(table, 0);
    const header = stickyHeaders.get(table);
    if (header) header.refresh();
    else stickyHeaders.set(table, createStickyTableHeader(wrapper, {
      top: () => elements.nav.getBoundingClientRect().bottom,
      offsetElement: elements.nav,
    }));
  }
}

function resetIdentity(elements, title) {
  elements.name.textContent = title;
  elements.icon.hidden = true;
  elements.tags.hidden = true;
  elements.messageWrapper.hidden = true;
  elements.messageLink.hidden = true;
  elements.isAutoSelect.parentElement.hidden = true;
}

/**
 * 将详情表格置为加载状态，仍遵守 tbody 只能包含 tr 的 HTML 结构。
 * @param {HTMLTableElement} elements tbody 元素
 */
export function renderDetailLoading(elements) {
  feedbackAbort?.abort();
  resetIdentity(elements, t('detail.loadingDetail'));
  for (const link of [elements.download, elements.intro, elements.history]) {
    link.removeAttribute('href');
    link.setAttribute('aria-disabled', 'true');
  }
  elements.operations.replaceChildren(elements.download, elements.intro, elements.history);
  renderTableStatus(elements.body, 2, 'loading', t('detail.loadingDetail'));
  renderTableStatus(elements.mirrorInfoBody, 5, 'loading', t('detail.loadingMirror'));
  refreshTables(elements);
}

/**
 * 展示详情错误并显示反馈按钮（或反馈渠道加载状态）。
 * @param {HTMLElement} elements 挂载容器
 * @param {Error} error 错误对象
 * @param {Function} onRetry 重试回调
 */
export function renderDetailError(elements, error, onRetry) {
  // 取消上一次进行中的反馈渠道请求，避免旧响应覆盖新状态。
  if (feedbackAbort) feedbackAbort.abort();
  const ac = new AbortController();
  feedbackAbort = ac;

  setErrorTitle();
  resetIdentity(elements, t('common.error'));
  renderTableStatus(elements.body, 2, 'error', error.message, onRetry);
  renderTableStatus(elements.mirrorInfoBody, 5, 'error', error.message, onRetry);
  refreshTables(elements);

  // 清空操作区，先显示加载状态
  renderStatus(elements.operations, 'loading', { message: t('common.feedbackLoading') });

  // 异步获取反馈渠道，signal 让旧请求在新状态进入时被真正取消。
  getFeedbackChannels({ signal: ac.signal })
    .then((channels) => {
      if (ac.signal.aborted) return; // 已被新状态覆盖
      // 清除加载状态
      elements.operations.replaceChildren();
      if (channels.length > 0) {
        // 正常显示反馈按钮
        const feedBtn = document.createElement('a');
        feedBtn.href = channels[0].href;
        feedBtn.target = '_blank';
        feedBtn.rel = 'noopener noreferrer';
        feedBtn.className = 'mdui-btn mdui-btn-block mdui-btn-raised mdui-ripple';

        const icon = document.createElement('i');
        icon.className = 'mdui-icon material-icons';
        icon.textContent = 'feedback';
        feedBtn.append(icon, ` ${t('detail.feedbackHint', { name: channels[0].name })}`);
        elements.operations.appendChild(feedBtn);
      } else {
        // 无反馈渠道，显示错误状态并提供重试
        renderStatus(elements.operations, 'error', { message: t('detail.noFeedbackChannel'), onRetry });
      }
    })
    .catch((err) => {
      if (ac.signal.aborted || err.kind === 'abort') return; // 被新状态取消，不显示错误
      // 获取渠道失败，显示错误状态并提供重试
      renderStatus(elements.operations, 'error', { message: t('detail.feedbackLoadError', { message: err.message }), onRetry });
    });
}

/**
 * 渲染完整详情表。
 * basic 来自软件目录；detail.info 是可选的补充字段数组；
 * tags 用于将 basic.tagIds 从数字翻译为人可读名称；
 * mirrors 用于将 detail.download 中的 mirrorId 翻译为线路名称。
 */
export function renderDetail(elements, id, basic, detail, tags, mirrors) {
  // 成功渲染时取消任何进行中的反馈渠道请求（若上一状态是错误态）。
  if (feedbackAbort) feedbackAbort.abort();
  const container = elements.operations;
  const bookmarkBtn = createBookmarkButton(basic);
  container.replaceChildren(elements.download, elements.intro, elements.history, bookmarkBtn);

  // 收藏变更时同步按钮状态
  if (container._bookmarkSync) container._bookmarkSync();
  const syncHandler = () => {
    syncBookmarkButton(bookmarkBtn, basic);
  };
  onBookmarkChange(syncHandler);
  container._bookmarkSync = () => offBookmarkChange(syncHandler);

  setSoftwareHeader(basic, { titlePrefix: t('detail.title') });
  elements.name.textContent = basic.name;
  elements.icon.replaceChildren(createIcon(basic));
  elements.icon.hidden = false;
  const tagMap = new Map(tags.map((tag) => [tag.id, tag.name]));
  const tagNames = basic.tagIds.map((tagId) => translateTag(tagMap.get(tagId) || String(tagId)));
  elements.tags.replaceChildren(...tagNames.map((name) => {
    const tag = document.createElement('li');
    tag.textContent = name;
    return tag;
  }));
  elements.tags.hidden = tagNames.length === 0;

  // 名称、图标及标签已在首屏展示，表格聚焦其余字段。
  const rows = [
    [t('detail.basicInfoTable.id'), String(id)],
    detail.OSRequest?.length ? [t('detail.basicInfoTable.osRequest'), formatOSRequest(detail.OSRequest)] : null,
  ].filter(Boolean);
  (detail.info || []).forEach((item) => rows.push([item.name, createInfoValue(item)]));

  const fragment = document.createDocumentFragment();
  rows.forEach(([name, value]) => {
    const row = document.createElement('tr');
    const nameCell = document.createElement('th');
    nameCell.scope = 'row';
    const valueCell = document.createElement('td');
    nameCell.textContent = name;
    if (value instanceof Node) valueCell.appendChild(value);
    else valueCell.textContent = value;
    row.append(nameCell, valueCell);
    fragment.appendChild(row);
  });
  elements.body.replaceChildren(fragment);

  // 存在多条线路时自动进入自动选择，与下载页行为保持一致。
  elements.isAutoSelect.textContent = (detail.download || []).length > 1 ? t('common.yes') : t('common.no');
  elements.isAutoSelect.parentElement.hidden = false;
  const messages = (detail.message || []).map((msg, index) => ({
    ...msg,
    text: tOr(`detailMessage.${id}.${index}`, msg.text),
  }));
  renderMessages(elements.messageWrapper, elements.messageContainer, messages);
  elements.messageLink.hidden = elements.messageWrapper.hidden;
  renderMirrorInfo(elements.mirrorInfoBody, detail.download, mirrors);
  refreshTables(elements);

  // 隐藏条目进入详情页时必带 showHidden=1，跳转子页面要一并保留，否则子页面会判定为找不到软件。
  elements.download.href = withShowHidden(`/html/down.html?id=${id}`);
  elements.intro.href = withShowHidden(`/html/intro.html?id=${id}`);
  elements.history.href = withShowHidden(`/html/rh.html?id=${id}`);
  for (const link of [elements.download, elements.intro, elements.history]) {
    link.removeAttribute('aria-disabled');
  }
}

/**
 * 创建首屏图标，沿用详情图标大小偏好。
 * @param {object} basic 软件基础信息（含 icon、name）
 */
function createIcon(basic) {
  const iconSize = Number(readPreference('fdn-detail-icon-size', '64'));
  return createIconElement({
    icon: basic.icon,
    name: basic.name,
    size: iconSize,
    imgClassName: 'xf-detail-icon',
    className: 'xf-detail-icon-wrap',
  });
}

/**
 * 将 OSRequest 数组格式为 "系统 版本, 系统 版本, …" 文本。
 * @param {Array<{osName: string, osVersion?: string}>} requests
 * @returns {string}
 */
function formatOSRequest(requests) {
  return requests
    .map((r) => (r.osVersion ? `${r.osName} ${r.osVersion}` : r.osName))
    .join(', ');
}

/**
 * 创建收藏按钮。
 * @param {{id: number, name: string, icon?: string}} basic
 * @returns {HTMLButtonElement}
 */
function createBookmarkButton(basic) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'mdui-btn mdui-ripple';
  syncBookmarkButton(btn, basic);
  btn.addEventListener('click', () => {
    const nowBookmarked = toggleBookmark({ id: basic.id, name: basic.name, icon: basic.icon });
    syncBookmarkButton(btn, basic, nowBookmarked);
  });
  return btn;
}

/**
 * 同步按钮状态（图标 + 文本）。
 * @param {HTMLButtonElement} btn
 * @param {{id: number, name: string, icon?: string}} basic
 * @param {boolean} [forcedState] 强制状态，不传则自动读取
 */
function syncBookmarkButton(btn, basic, forcedState) {
  const bookmarked = forcedState !== undefined ? forcedState : isBookmarked(basic.id);
  const icon = btn.querySelector('.mdui-icon') || document.createElement('i');
  icon.className = 'mdui-icon material-icons';
  icon.setAttribute('aria-hidden', 'true');
  icon.textContent = bookmarked ? 'bookmark' : 'bookmark_border';
  if (!btn.contains(icon)) btn.prepend(icon);
  btn.textContent = ''; // 清空后重新构建
  btn.appendChild(icon);
  btn.appendChild(document.createTextNode(` ${bookmarked ? t('common.bookmarkRemove') : t('common.bookmarkAdd')}`));
}

/**
 * 将 detail.info 的一项转为纯文本或安全外链节点。
 * @param {{text?: string, href?: string}} item 信息项
 * @returns {string|HTMLAnchorElement} 文本或外链节点
 */
function createInfoValue(item) {
  // 外部信息链接经过协议校验，并明确隔离新窗口的 opener。
  if (!item.href || !isSafeNavigationUrl(item.href)) return item.text || item.href || '';
  return createExternalLink(item.href, item.text || item.href);
}

/**
 * 渲染线路预览表。
 * downloads 项结构为 { mirrorId, key }；mirrors 提供 id→name 映射，
 * 找不到时降级显示纯 ID，避免孤立的 mirrorId 让用户误以为是配置错位。
 * notJoinRandom 统一由 mirror.json 管理，表示该线路不参与自动选择中的随机选择部分。
 */
function renderMirrorInfo(body, downloads, mirrors) {
  if (!body) return;
  const list = Array.isArray(downloads) ? downloads : [];
  if (list.length === 0) {
    renderTableStatus(body, 5, 'empty', t('common.noMirrorInfo'));
    return;
  }
  const mirrorMap = new Map((mirrors || []).map((mirror) => [mirror.id, mirror]));
  const fragment = document.createDocumentFragment();
  list.forEach((download) => {
    const row = document.createElement('tr');
    const idCell = document.createElement('td');
    const nameCell = document.createElement('th');
    nameCell.scope = 'row';
    const urlCell = document.createElement('td');
    const joinAutoSelectCell = document.createElement('td');
    const mirror = mirrorMap.get(download.mirrorId);

    idCell.textContent = download.mirrorId;
    if (mirror) {
      nameCell.textContent = tOr(`mirror.${mirror.id}`, mirror.name);
      urlCell.appendChild(createExternalLink(joinUrl(mirror.baseUrl, download.key)));
    } else {
      nameCell.textContent = t('common.unknownMirror');
      urlCell.textContent = t('common.mirrorConfigMissing');
    }
    const enabledCell = document.createElement('td');
    enabledCell.textContent = mirror?.disabled ? t('common.no') : t('common.yes');
    joinAutoSelectCell.textContent = mirror?.notJoinRandom ? t('common.no') : t('common.yes');
    row.append(nameCell, idCell, enabledCell, joinAutoSelectCell, urlCell);
    fragment.appendChild(row);
  });
  body.replaceChildren(fragment);
}

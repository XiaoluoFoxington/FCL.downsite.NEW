import { logError } from '../common/logger.js';
import { readPreference } from '../domain/preferences.js';
import { getFeedbackChannels, getFriendLinks } from '../repositories/siteRepository.js';
import { isSafeNavigationUrl } from '../security/content.js';
import { createPanel, createPanelItem, createMaterialIcon } from './uiComponents.js';
import { t, tOr, escapeKeySegment } from '../common/i18n.js';
import { withShowHidden } from '../domain/visibility.js';
import { getCurrentVersion } from '../common/verWatermark.js';
import { createParagraph, createTypoContainer } from './uiComponents.js';

/** 防抖：延迟执行 fn，期间再次调用则重新计时。 */
export function debounce(fn, delay = 500) {
  let timer = null;
  return function (...args) {
    clearTimeout(timer);
    timer = setTimeout(() => fn.apply(this, args), delay);
  };
}

/** 将字节数转为可读字符串。根据用户偏好自动选择 IEC/SI 前缀。 */
export function formatBytes(bytes) {
  // Number.isNaN 必须显式检查：typeof NaN === 'number'，仅判断类型会漏掉 NaN。
  if (typeof bytes !== 'number' || Number.isNaN(bytes) || bytes < 0) return t('common.unknownSize');
  if (bytes === 0) return '0 B';

  const prefix = readPreference('fdn-default-format-prefix');

  if (prefix === 'SI') {
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    // 0 < bytes < 1 时对数商为负，索引钳制到 0，避免 units[-1] 输出 "undefined"。
    const i = Math.min(Math.max(Math.floor(Math.log(bytes) / Math.log(1000)), 0), units.length - 1);
    return (bytes / Math.pow(1000, i)).toFixed(2) + ' ' + units[i];
  }

  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  const i = Math.min(Math.max(Math.floor(Math.log(bytes) / Math.log(1024)), 0), units.length - 1);
  return (bytes / Math.pow(1024, i)).toFixed(2) + ' ' + units[i];
}

/** 清空可选容器；主要给没有复杂状态的 view 使用。 */
export function clearElement(element) {
  element?.replaceChildren();
}

/**
 * 切换筛选面板标题中"已有筛选条件"图标的显示。
 * 列表页与下载页共用：active 为 true 时显示 filter_alt（on），否则显示 filter_alt_off（off）。
 * @param {HTMLElement|null} on 激活态图标（filter_alt）
 * @param {HTMLElement|null} off 未激活态图标（filter_alt_off）
 * @param {boolean} active 筛选是否处于激活状态
 */
export function setFilterIndicator(on, off, active) {
  if (active) {
    on?.removeAttribute('hidden');
    off?.setAttribute('hidden', '');
  } else {
    on?.setAttribute('hidden', '');
    off?.removeAttribute('hidden');
  }
}

/**
 * 渲染消息面板。消息数组为空或不存在时隐藏外层容器。
 * 每条消息渲染为独立面板项，面板头标题为消息的 type 字段。
 * @param {HTMLElement} wrapper 外层容器（消息面板外套）
 * @param {HTMLElement} container 消息列表容器
 * @param {Array} messages 消息数组，每项 { type, text }
 */
export function renderMessages(wrapper, container, messages) {
  if (!wrapper || !container) return;

  const list = Array.isArray(messages) ? messages : [];
  if (list.length === 0) {
    wrapper.hidden = true;
    return;
  }

  wrapper.hidden = false;
  const fragment = document.createDocumentFragment();
  const panel = createPanel();
  list.forEach((msg) => {
    const type = msg.type || 'message';
    let icon = null
    switch (msg.type) {
      case 'info':
        icon = 'info';
        break;
      case 'error':
        icon = 'error';
        break;
      case 'danger':
        icon = 'report';
        break;
      case 'warning':
        icon = 'warning';
        break;
      case 'success':
        icon = 'check';
        break;
      default:
        break;
    }
    // 消息类型映射为可读标题：warning/info/success 等 type 直接展示时对中文用户不友好。
    const typeTitle = type === 'message'
      ? t('common.nav.message')
      : tOr(`common.${escapeKeySegment(type)}Message`, type);
    const { element, body } = createPanelItem(typeTitle, { isOpen: msg.panelOpen ?? true, icon, iconClass: 'mdui-icon' });
    element.classList.add('xf-message');
    if (msg.type) {
      element.classList.add(`xf-message-${msg.type}`);
    }
    const textSpan = document.createElement('span');
    textSpan.textContent = msg.text || '';
    body.appendChild(textSpan);
    fragment.appendChild(element);
  });
  panel.replaceChildren(fragment);
  container.appendChild(panel);
  // 页面加载失败时，消息从未被加载，所以用appendChild是可以的，不会出现“点击重试按钮后重复加载消息”的问题。（dsh-session-eff8091a-b005-4d91-8639-9c9df5912bba）
  window.mdui?.mutation();
}

/**
 * 渲染「停止更新」面板。数据来自 detail.json 顶层的 discontinued 键（独立于 message）：
 * { time?: string, notice?: string, successor?: { id?, name?, github?, website? } }
 * 文案按已提供的键组合选择翻译；按钮按已有字段逐个渲染，插入消息面板最前。
 * @param {HTMLElement} wrapper 外层容器（消息面板外套）
 * @param {HTMLElement} container 消息列表容器
 * @param {number} id 当前软件 ID（站内跳转后代项目用）
 * @param {object|undefined} item discontinued 数据
 */
export function renderDiscontinued(wrapper, container, id, item) {
  if (!wrapper || !container || !item || typeof item !== 'object') return;

  wrapper.hidden = false;
  const successor = item.successor && typeof item.successor === 'object' ? item.successor : null;
  const time = typeof item.time === 'string' && item.time ? item.time : '';
  const name = successor && typeof successor.name === 'string' ? successor.name : '';
  const textKey = time && name ? 'withBoth' : time ? 'withTime' : name ? 'withSuccessor' : 'plain';
  const text = t(`detail.discontinued.${textKey}`, { time, name });

  const { element, body } = createPanelItem(t('detail.discontinued.title'), { isOpen: true, icon: 'report', iconClass: 'mdui-icon' });
  element.classList.add('xf-message', 'xf-message-danger');
  body.appendChild(document.createTextNode(text));

  // 按钮区：按已有字段逐个生成，站内跳转保留 showHidden 参数，外链经安全校验。
  const buttons = [];
  if (successor) {
    if (Number.isInteger(successor.id) && successor.id >= 0) {
      buttons.push({ href: withShowHidden(`/html/detail.html?id=${successor.id}`), label: t('detail.discontinued.viewInSite'), external: false });
    }
    if (typeof successor.github === 'string' && isSafeNavigationUrl(successor.github)) {
      buttons.push({ href: successor.github, label: t('detail.discontinued.viewGithub'), external: true });
    }
    if (typeof successor.website === 'string' && isSafeNavigationUrl(successor.website)) {
      buttons.push({ href: successor.website, label: t('detail.discontinued.viewWebsite'), external: true });
    }
  }
  if (typeof item.notice === 'string' && isSafeNavigationUrl(item.notice)) {
    buttons.push({ href: item.notice, label: t('detail.discontinued.viewNotice'), external: true });
  }

  if (buttons.length) {
    const grid = document.createElement('div');
    grid.className = 'mdui-row';
    buttons.forEach(({ href, label, external }) => {
      const col = document.createElement('div');
      col.className = 'mdui-col-xs-12 mdui-col-sm-4';
      const link = external
        ? createExternalLink(href, label, { className: 'mdui-btn mdui-btn-block mdui-btn-raised mdui-ripple' })
        : (() => {
            const a = document.createElement('a');
            a.href = href;
            a.textContent = label;
            a.className = 'mdui-btn mdui-btn-block mdui-btn-raised mdui-ripple';
            return a;
          })();
      col.appendChild(link);
      grid.appendChild(col);
    });
    body.appendChild(grid);
  }

  const panel = createPanel();
  panel.appendChild(element);
  // 停更提示优先级高于普通消息，插入消息面板最前。
  container.insertBefore(panel, container.firstChild);
  window.mdui?.mutation();
}

/**
 * 渲染表格状态行。
 * 专为 <tbody> 设计：tbody 只能包含 <tr>，不能直接插入通用 div 状态组件。
 * @param {HTMLTableSectionElement} body 要插入状态行的 tbody 元素
 * @param {number} colspan 状态内容单元格的 colspan 属性值（包括 label 列）
 * @param {string} state 状态类型，'loading'、'error' 或 'empty'
 * @param {string} message 状态消息
 * @param {Function} [onRetry] 点击重试按钮时的回调函数
 */
export function renderTableStatus(body, colspan = 2, state, message, onRetry) {
  const row = document.createElement('tr');
  const label = document.createElement('td');
  const content = document.createElement('td');
  content.colSpan = colspan - 1;
  label.textContent = state === 'error' ? t('common.error') : t('common.status');
  row.append(label, content);
  body.replaceChildren(row);
  renderStatus(content, state, { message, onRetry });
}

/**
 * 渲染统一状态块。
 * state 约定为 idle/loading/ready/empty/error；ready 一般直接由具体 view 渲染内容，
 * 因而本函数主要使用其余四种状态。onRetry 仅在 error 时生效。
 */
export function renderStatus(container, state, { message = '', onRetry } = {}) {
  // 所有动态页统一使用这五类状态，避免不同页面分别拼接不安全的错误 HTML。
  if (!container) return;
  const wrapper = document.createElement('div');
  wrapper.className = `xf-status xf-status-${state}`;
  wrapper.setAttribute('role', state === 'error' ? 'alert' : 'status');

  if (state === 'loading') {
    // 加载态才创建 MDUI spinner，其他状态只输出可读文本。
    const spinner = document.createElement('div');
    spinner.className = 'mdui-spinner';
    wrapper.appendChild(spinner);
  }

  const text = document.createElement('p');
  text.textContent = message || ({
    idle: t('common.idle'),
    loading: t('common.loading'),
    empty: t('common.noContent'),
    error: t('common.loadingError'),
  }[state] || '');
  wrapper.appendChild(text);

  if (state === 'error' && onRetry) {
    // 重试监听器使用 once：点击后由 controller 重新渲染，旧按钮不应再响应第二次。
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'mdui-btn mdui-btn-raised mdui-ripple';
    retry.textContent = t('common.retry');
    retry.addEventListener('click', onRetry, { once: true });
    wrapper.appendChild(retry);
  }
  container.replaceChildren(wrapper);
  window.mdui?.mutation();
}

/**
 * 填充公共工具栏。
 * basic 使用目录中的 { id, name, icon }；titlePrefix 例如“下载”“介绍”；
 * detailButton 仅在下载/介绍页存在，用于保留当前软件 ID 的详情链接。
 * 这里故意不给icon和title添加href，因为空href就是刷新当前页，符合预期。
 */
export function setSoftwareHeader(basic, { titlePrefix = '', detailButton } = {}) {
  // 下载页、介绍页和详情页共用标题栏更新逻辑，减少路径和 alt 文案不一致。
  const icon = document.getElementById('icon');
  const title = document.getElementById('title');
  const pageTitle = `${titlePrefix} - ${basic.name}`;
  if (icon) {
    icon.src = basic.icon || '/media/img/picMissing.webp';
    icon.alt = basic.name;
  }
  if (title) title.textContent = pageTitle;
  document.title = pageTitle + ' - ' + t('common.siteName');
  // 当前页可能正通过 showHidden=1 访问隐藏条目，返回详情页时要保留该参数。
  if (detailButton) detailButton.href = withShowHidden(`/html/detail.html?id=${basic.id}`);
}

/** 将浏览器标题与工具栏标题切换为错误状态。 */
export function setErrorTitle() {
  const title = document.getElementById('title');
  const errorText = t('common.error');
  if (title) title.textContent = errorText;
  document.title = errorText;
}

/** 从 ?id= 读取软件 ID，非法、负数、空值一律返回 null。 */
export function getSoftwareId() {
  // 只接受非负整数字符串，拒绝 parseInt 会误接受的 "1abc" 等输入。
  const rawId = new URLSearchParams(window.location.search).get('id');
  if (rawId === null || !/^\d+$/.test(rawId)) return null;
  return Number(rawId);
}

/**
 * 将 data/feedback.json 转为外链按钮。
 * 无效 URL 会被过滤；请求失败时通过统一状态机在 drawer 面板内显示错误。
 * @param {HTMLElement} container 反馈容器
 * @returns {Promise<void>}
 */
export async function loadFeedback(container) {
  renderStatus(container, 'loading', { message: t('common.feedbackLoading') });
  try {
    const gitHash = await getCurrentVersion();
    // const typoContainer = createTypoContainer();
    // const p = createParagraph(`${t('common.commitHash')}: `);
    // const code = document.createElement('code');
    // code.textContent = gitHash;
    // p.appendChild(code);
    // typoContainer.appendChild(p);
    const drawerCommitHash = document.getElementById('drawerCommitHash');
    if (drawerCommitHash) drawerCommitHash.textContent = gitHash;
    const feedbacks = await getFeedbackChannels();
    const links = feedbacks
      .filter((feedback) => isSafeNavigationUrl(feedback.href, { allowRelative: false }))
      .map((feedback) => {
        const link = document.createElement('a');
        link.className = 'mdui-btn mdui-btn-block mdui-btn-raised mdui-ripple';
        link.href = feedback.href;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        const icon = document.createElement('i');
        icon.className = 'mdui-icon material-icons';
        icon.textContent = 'feedback';
        link.append(icon, document.createTextNode(` ${t('common.feedbackVia', { name: feedback.name })}`));
        return link;
      });
    if (links.length) {
      // container.replaceChildren(typoContainer, ...links);
      container.replaceChildren(...links);
    } else {
      renderStatus(container, 'empty', { message: t('common.noFeedbackChannels') });
    }
  } catch (error) {
    logError(error, t('logger.context.feedbackChannels'));
    renderStatus(container, 'error', { message: error.message, onRetry: () => loadFeedback(container) });
  }
}

/**
 * 渲染友链条目图标：依次尝试多个图标来源，加载成功前显示通用占位图标，
 * 全部失败则保持占位图标不替换。
 * @param {HTMLAnchorElement} linkItem 友链列表项
 * @param {string} siteUrl 站点 URL，取其主机名拼出图标地址
 * @param {string} [iconUrl] 数据源中手写的图标 URL，优先使用
 */
function mountFriendFavicon(linkItem, siteUrl, iconUrl) {
  const avatar = linkItem.querySelector('.mdui-list-item-avatar');
  if (!avatar) return;
  const candidates = [];
  if (typeof iconUrl === 'string' && iconUrl) candidates.push(iconUrl);
  let hostname;
  try {
    hostname = new URL(siteUrl).hostname;
  } catch {
    hostname = '';
  }
  if (hostname) {
    candidates.push(`https://www.google.com/s2/favicons?domain=${hostname}&sz=64`);
    candidates.push(`https://www.faviconextractor.com/favicon/${hostname}`);
  }
  if (!candidates.length) return;
  const img = document.createElement('img');
  img.alt = '';
  img.addEventListener('load', () => avatar.replaceChildren(img));
  // 逐个尝试：当前来源加载失败（含服务端报错）就换下一个，全部失败则保留占位图标。
  img.addEventListener('error', () => {
    if (candidates.length) {
      img.src = candidates.shift();
    }
  });
  img.src = candidates.shift();
}

/**
 * 加载友情链接列表到抽屉面板。
 * @param {HTMLElement} container 面板容器
 * @returns {Promise<void>}
 */
export async function loadFriendLinks(container) {
  renderStatus(container, 'loading', { message: t('common.friendsLoading') });
  try {
    const friends = await getFriendLinks();
    const links = friends
      .filter((friend) => isSafeNavigationUrl(friend.url, { allowRelative: false }))
      .map((friend) => {
        const link = document.createElement('a');
        link.className = 'mdui-list-item mdui-ripple';
        link.href = friend.url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';

        const avatar = document.createElement('div');
        avatar.className = 'mdui-list-item-avatar';
        avatar.appendChild(createMaterialIcon('public'));
        link.appendChild(avatar);

        const content = document.createElement('div');
        content.className = 'mdui-list-item-content';
        const title = document.createElement('div');
        title.className = 'mdui-list-item-title';
        title.textContent = friend.name;
        content.appendChild(title);
        const text = document.createElement('div');
        text.className = 'mdui-list-item-text';
        const extras = [friend.author, friend.desc].filter(Boolean).join(' / ');
        text.textContent = extras || friend.url;
        content.appendChild(text);
        link.appendChild(content);

        mountFriendFavicon(link, friend.url, friend.icon);
        return link;
      });
    if (links.length) {
      const list = document.createElement('ul');
      list.className = 'mdui-list';
      list.replaceChildren(...links);
      container.replaceChildren(list);
    } else {
      renderStatus(container, 'empty', { message: t('common.noFriendLinks') });
    }
  } catch (error) {
    logError(error, t('logger.context.friendLinks'));
    renderStatus(container, 'error', { message: error.message, onRetry: () => loadFriendLinks(container) });
  }
}


import { renderStatus, setFilterIndicator } from './commonView.js';
import { createStickyColumn, createStickyTableHeader } from './stickyTable.js';
import { createIconElement } from './iconView.js';
import { readPreference } from '../domain/preferences.js';
import { isBookmarked, toggleBookmark } from '../domain/bookmarks.js';
import { t, translateTag } from '../common/i18n.js';
import { withShowHidden } from '../domain/visibility.js';

/** 粘滞表头句柄：表格被状态块替换或重新渲染时同步销毁。 */
let _stickyHeader = null;

/** 销毁粘滞表头，避免表格消失后还留着页面级监听。 */
function destroyStickyHeader() {
  _stickyHeader?.destroy();
  _stickyHeader = null;
}

/**
 * 首次渲染时创建粘滞表头；后续重渲染只让它重新测量列宽。
 * 表头贴在吸顶筛选面板下方，面板高度变化由 offsetElement 自动跟随。
 */
function ensureStickyHeader(wrapper) {
  if (_stickyHeader && _stickyHeader.element.isConnected) {
    _stickyHeader.refresh();
    return;
  }
  destroyStickyHeader();
  const panel = wrapper.closest('.mdui-panel')?.querySelector('.xf-sticky-panel-item') || null;
  _stickyHeader = createStickyTableHeader(wrapper, panel
    ? { top: () => panel.getBoundingClientRect().bottom, offsetElement: panel }
    : {});
}

/** 显示目录加载状态。 */
export function renderListLoading(elements) {
  destroyStickyHeader();
  renderStatus(elements.list, 'loading', { message: t('list.loadingCatalog') });
  setFilterIndicator(elements.filterIndicatorOn, elements.filterIndicatorOff, false);
}

/** 目录加载失败时显示错误与重试按钮。 */
export function renderListError(elements, error, onRetry) {
  destroyStickyHeader();
  renderStatus(elements.list, 'error', { message: error.message, onRetry });
  setFilterIndicator(elements.filterIndicatorOn, elements.filterIndicatorOff, false);
}

/** 打开方式值到页面路径的映射。 */
const OPEN_METHOD_PAGE_MAP = {
  detail: '/html/detail.html',
  download: '/html/down.html',
  doc: '/html/intro.html',
  history: '/html/rh.html',
};

/** 直达按钮列展示的四个目标页面（顺序即按钮顺序）。 */
const PAGE_BUTTON_TARGETS = [
  { key: 'detail', icon: 'info' },
  { key: 'download', icon: 'file_download' },
  { key: 'doc', icon: 'description' },
  { key: 'history', icon: 'track_changes' },
];

/** 排序状态 */
let sortKey = 'id';
let sortDirection = 'asc';

/** 缓存当前渲染数据，避免排序时重复传参 */
let _software = [];
let _tagMap = new Map();
let _openMethod = 'detail';
let _pagePath = '';
let _container = null;

/**
 * 对软件列表进行排序（不修改原数组）。
 */
function sortSoftware() {
  if (!sortKey) return _software;
  const sorted = [..._software];
  sorted.sort((a, b) => {
    let cmp;
    if (sortKey === 'name') {
      cmp = a.name.toLowerCase().localeCompare(b.name.toLowerCase());
    } else {
      cmp = a.id - b.id;
    }
    return sortDirection === 'asc' ? cmp : -cmp;
  });
  return sorted;
}

/** 创建表头（仅首次调用）。 */
function createThead() {
  const thead = document.createElement('thead');
  const headerRow = document.createElement('tr');
  const headers = [
    { text: t('list.header.icon'), sortable: false, key: null },
    { text: t('list.header.name'), sortable: true, key: 'name' },
    { text: t('list.header.id'), sortable: true, key: 'id' },
    { text: t('list.header.tags'), sortable: false, key: null },
    { text: t('list.header.bookmark'), sortable: false, key: null },
    { text: t('list.header.pages'), sortable: false, key: null },
  ];
  headers.forEach(({ text, sortable, key }) => {
    const th = document.createElement('th');
    th.textContent = text;
    if (sortable) {
      th.className = 'xf-list-table-th-sortable';
      th.dataset.sortKey = key;
      th.tabIndex = 0;
      th.setAttribute('aria-label', t('common.sortBy', { text }));
    }
    headerRow.appendChild(th);
  });
  thead.appendChild(headerRow);
  return thead;
}

/** 更新表头排序指示符（▲/▼）。 */
function updateSortIndicators(thead) {
  thead.querySelectorAll('th[data-sort-key]').forEach((th) => {
    const isActive = th.dataset.sortKey === sortKey;
    th.classList.toggle('xf-list-table-th-sorted', isActive);
    th.setAttribute('aria-sort', isActive ? (sortDirection === 'asc' ? 'ascending' : 'descending') : 'none');
    let indicator = th.querySelector('.xf-list-table-sort-indicator');
    if (isActive) {
      if (!indicator) {
        indicator = document.createElement('span');
        indicator.className = 'xf-list-table-sort-indicator';
        th.appendChild(indicator);
      }
      indicator.textContent = sortDirection === 'asc' ? ' ▲' : ' ▼';
    } else {
      indicator?.remove();
    }
  });
}

/** 渲染 tbody 行（排序后的数据）。 */
function renderTableBody(tbody, iconSize) {
  const sorted = sortSoftware();
  const fragment = document.createDocumentFragment();
  sorted.forEach((item) => {
    const row = document.createElement('tr');
    row.className = 'xf-list-table-row';
    // 列表页在 showHidden=1 时会显示隐藏条目，行链接必须带上该参数，否则点进去会报找不到软件。
    row.dataset.href = withShowHidden(`${_pagePath}?id=${item.id}`);
    row.tabIndex = 0;
    row.setAttribute('role', 'link');

    // 图标单元格
    const iconCell = document.createElement('td');
    const img = createIconElement({
      icon: item.icon,
      iconDark: item.iconDark,
      name: item.name,
      size: iconSize,
      imgClassName: 'xf-list-table-icon',
    });
    iconCell.appendChild(img);
    iconCell.classList.add('xf-list-table-col-icon');
    row.appendChild(iconCell);

    // 名称单元格
    const nameCell = document.createElement('td');
    nameCell.textContent = item.name;
    row.appendChild(nameCell);

    // ID 单元格
    const idCell = document.createElement('td');
    idCell.textContent = item.id;
    row.appendChild(idCell);

    // 标签单元格
    const tagsCell = document.createElement('td');
    const tagNames = item.tagIds.map((id) => translateTag(_tagMap.get(id) || String(id)));
    tagsCell.textContent = tagNames.join(', ');
    row.appendChild(tagsCell);

    // 收藏单元格
    const bookmarkCell = document.createElement('td');
    bookmarkCell.dataset.bookmarkId = item.id;
    bookmarkCell.classList.add('mdui-typo');
    const bookmarkLink = document.createElement('a');
    bookmarkLink.className = 'xf-bookmark-link';
    bookmarkLink.href = 'javascript:void(0)';
    bookmarkLink.textContent = isBookmarked(item.id) ? t('common.yes') : t('common.no');
    bookmarkCell.appendChild(bookmarkLink);
    row.appendChild(bookmarkCell);

    // 直达按钮单元格：四个目标页面各一枚图标按钮，点击直达对应页面。
    const pagesCell = document.createElement('td');
    pagesCell.classList.add('xf-list-table-col-pages');
    PAGE_BUTTON_TARGETS.forEach(({ key, icon }) => {
      const pageName = t(`list.pages.${key}`);
      const btn = document.createElement('a');
      btn.className = 'xf-list-page-btn mdui-ripple';
      btn.href = withShowHidden(`${OPEN_METHOD_PAGE_MAP[key]}?id=${item.id}`);
      btn.title = pageName;
      btn.setAttribute('aria-label', pageName);
      const iconEl = document.createElement('i');
      iconEl.className = 'mdui-icon material-icons';
      iconEl.textContent = icon;
      iconEl.setAttribute('aria-hidden', 'true');
      btn.appendChild(iconEl);
      pagesCell.appendChild(btn);
    });
    row.appendChild(pagesCell);

    fragment.appendChild(row);
  });
  tbody.replaceChildren(fragment);
}

/**
 * 按最新收藏状态刷新收藏列文本。
 * 收藏在表格外被变更（清空/还原默认收藏）时调用，避免整表重建导致焦点丢失。
 */
export function refreshBookmarkColumn(container) {
  if (!container) return;
  container.querySelectorAll('[data-bookmark-id]').forEach((cell) => {
    const link = cell.querySelector('.xf-bookmark-link');
    if (!link) return;
    link.textContent = isBookmarked(Number(cell.dataset.bookmarkId)) ? t('common.yes') : t('common.no');
  });
}

/** 表格点击事件委托：排序（表头）/ 导航（数据行）/ 收藏（切换）/ 直达按钮。 */
function handleTableClick(event) {
  // 直达按钮自身是 <a>，放行默认导航即可；只拦住整行跳转，避免覆盖按钮目标。
  if (event.target.closest('.xf-list-page-btn')) {
    event.stopPropagation();
    return;
  }

  const bookmarkLink = event.target.closest('.xf-bookmark-link');
  if (bookmarkLink) {
    event.stopPropagation();
    const cell = bookmarkLink.closest('[data-bookmark-id]');
    const id = Number(cell.dataset.bookmarkId);
    const item = _software.find((s) => s.id === id);
    if (item) {
      const nowBookmarked = toggleBookmark({ id: item.id, name: item.name, icon: item.icon });
      bookmarkLink.textContent = nowBookmarked ? t('common.yes') : t('common.no');
    }
    return;
  }

  const th = event.target.closest('th[data-sort-key]');
  if (th) {
    const key = th.dataset.sortKey;
    if (sortKey === key) {
      sortDirection = sortDirection === 'asc' ? 'desc' : 'asc';
    } else {
      sortKey = key;
      sortDirection = 'asc';
    }
    renderSoftwareList(_container, _software, _tagMap, _openMethod);
    return;
  }
  const row = event.target.closest('tr[data-href]');
  if (row) {
    window.location.href = row.dataset.href;
  }
}

/** 表格键盘事件委托：Enter/Space 导航或排序。 */
function handleTableKeydown(event) {
  if (event.key === 'Enter' || event.key === ' ') {
    // 直达按钮是 <a>，交给浏览器原生激活，不能 preventDefault 吞掉。
    if (event.target.closest('.xf-list-page-btn')) return;
    // 焦点在收藏链接上时只切换收藏，不能触发整行跳转。
    const bookmarkLink = event.target.closest('.xf-bookmark-link');
    if (bookmarkLink) {
      event.preventDefault();
      bookmarkLink.click();
      return;
    }
    event.preventDefault();
    const th = event.target.closest('th[data-sort-key]');
    if (th) {
      th.click();
      return;
    }
    const row = event.target.closest('tr[data-href]');
    if (row) {
      window.location.href = row.dataset.href;
    }
  }
}

/**
 * 将 controller 已筛选好的软件目录渲染为表格。
 * 首次渲染创建完整表格，后续排序只更新 tbody 和表头指示符，避免不必要的 DOM 重建。
 * tagMap 的键为数值 tag ID，值为标签名；没有标签时保留原 ID 便于发现配置问题。
 * openMethod 控制行点击后的默认跳转页面，来自用户行为设置偏好。
 */
export function renderSoftwareList(container, software, tagMap, openMethod = 'detail') {
  _software = software;
  _tagMap = tagMap;
  _openMethod = openMethod;
  _pagePath = OPEN_METHOD_PAGE_MAP[openMethod] || OPEN_METHOD_PAGE_MAP.detail;
  _container = container;

  if (!software.length) {
    // 空结果会顶掉表格，粘滞表头必须跟着一起销毁。
    destroyStickyHeader();
    renderStatus(container, 'empty', { message: t('list.noMatch') });
    return;
  }

  let table = container.querySelector('.xf-list-table');
  if (!table) {
    // 首次：创建完整表格，事件委托绑定在 table 上，避免重复绑定
    table = document.createElement('table');
    table.className = 'mdui-table mdui-table-hoverable xf-list-table xf-nowrap';
    table.appendChild(createThead());
    table.appendChild(document.createElement('tbody'));
    container.replaceChildren(table);
    table.addEventListener('click', handleTableClick);
    table.addEventListener('keydown', handleTableKeydown);
  }

  // 后续：只更新表头指示符和 tbody
  updateSortIndicators(table.querySelector('thead'));
  const iconSize = readPreference('fdn-list-icon-size', 32);
  renderTableBody(table.querySelector('tbody'), iconSize);
  // 行每次都是重建的，粘滞首列必须在新行上重新打标记。
  createStickyColumn(table, 0);
  ensureStickyHeader(container);
}



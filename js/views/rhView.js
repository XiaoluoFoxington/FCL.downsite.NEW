import { formatBytes, renderStatus, setErrorTitle, setSoftwareHeader } from './commonView.js';
import { createSafeContent } from '../security/content.js';
import { createPanel, createPanelItem, createTypoContainer, createFluidTable, createExternalLink } from './uiComponents.js';
import { createStickyColumn, createStickyTableHeader } from './stickyTable.js';
import { withShowHidden } from '../domain/visibility.js';
import { logError } from '../common/logger.js';
import { t, getCurrentLang } from '../common/i18n.js';

/** 当前页面上全部粘滞表头句柄；重渲染前统一销毁，避免页面级滚动监听泄漏。 */
let _stickyHeaders = [];

/** 销毁全部粘滞表头。 */
function destroyStickyHeaders() {
  _stickyHeaders.forEach((handle) => handle.destroy());
  _stickyHeaders = [];
}

/** 创建粘滞表头并登记句柄，页面整体重渲染时统一销毁。 */
function registerStickyHeader(wrapper) {
  const handle = createStickyTableHeader(wrapper);
  _stickyHeaders.push(handle);
  return handle;
}

// ---------- 数据辅助 ----------

/** Release 显示名。 */
function releaseName(release) {
  return release.name || release.tag_name || t('rh.unnamedVersion');
}

/** Release 发布时间的本地化文本，解析失败时退回原始字符串。 */
function formatReleaseTime(release) {
  if (!release.published_at) return '';
  try {
    return new Date(release.published_at).toLocaleString(getCurrentLang());
  } catch (_) {
    return release.published_at;
  }
}

/** Release 发布时间的可排序时间戳，缺失时按 0 处理。 */
function releaseTimestamp(release) {
  const value = Date.parse(release.published_at);
  return Number.isNaN(value) ? 0 : value;
}

/** Release 资源总大小（字节）。 */
function releaseAssetTotalSize(release) {
  return (release.assets || []).reduce((sum, asset) => sum + (asset.size || 0), 0);
}

/** Release 详情页地址；tag 缺失时退回数组下标。 */
function releaseHref(basicId, release, index) {
  const key = release.tag_name || String(index);
  return withShowHidden(`/html/rh.html?id=${basicId}&release=${encodeURIComponent(key)}`);
}

/** 版本总览页地址。 */
function overviewHref(basicId) {
  return withShowHidden(`/html/rh.html?id=${basicId}`);
}

/** 按查询参数解析目标 Release：先精确匹配 tag，再按数字下标回退。 */
function findRelease(releases, param) {
  const key = decodeURIComponent(param);
  const byTag = releases.find((release) => release.tag_name === key);
  if (byTag) return byTag;
  if (/^\d+$/.test(key)) {
    const index = Number(key);
    if (index >= 0 && index < releases.length) return releases[index];
  }
  return null;
}

// ---------- 版本总览页 ----------

/** 总览排序状态：默认按发布时间倒序，最新版本在最上面。 */
let _overviewSortKey = 'time';
let _overviewSortDirection = 'desc';

/** 当前渲染的数据；排序后需要映射回原下标生成详情页链接。 */
let _releases = [];
let _basicId = 0;

/** 总览表列定义；key 对应 getOverviewSortValue，type 决定比较方式。 */
const OVERVIEW_COLUMNS = [
  { key: 'name', type: 'string', sortable: true },
  { key: 'tag', type: 'string', sortable: true },
  { key: 'time', type: 'number', sortable: true },
  { key: 'assets', type: 'number', sortable: true },
  { key: 'size', type: 'number', sortable: true },
  { key: 'body', type: null, sortable: false },
];

/** 总览表列的表头文案。 */
const OVERVIEW_HEADERS = {
  name: () => t('rh.versionName'),
  tag: () => t('rh.versionTag'),
  time: () => t('rh.publishedAt'),
  assets: () => t('rh.assetCount'),
  size: () => t('rh.totalSize'),
  body: () => t('rh.bodyNote'),
};

/** 取某列的排序值。 */
function getOverviewSortValue(release, key) {
  switch (key) {
    case 'name': return releaseName(release).toLowerCase();
    case 'tag': return (release.tag_name || '').toLowerCase();
    case 'time': return releaseTimestamp(release);
    case 'assets': return (release.assets || []).length;
    case 'size': return releaseAssetTotalSize(release);
    default: return null;
  }
}

/** 按当前排序状态返回排序后的 releases 副本（不修改原数组）。 */
function sortReleases() {
  const column = OVERVIEW_COLUMNS.find((col) => col.key === _overviewSortKey);
  if (!column || !column.sortable) return _releases;
  const type = column.type;
  const sorted = [..._releases];
  sorted.sort((a, b) => {
    const av = getOverviewSortValue(a, _overviewSortKey);
    const bv = getOverviewSortValue(b, _overviewSortKey);
    let cmp;
    if (type === 'string') {
      cmp = String(av).localeCompare(String(bv));
    } else {
      cmp = av - bv;
    }
    return _overviewSortDirection === 'asc' ? cmp : -cmp;
  });
  return sorted;
}

/** 渲染总览页：一个面板装下可排序的总览表。 */
function renderOverview(container, basic, releases) {
  _releases = releases;
  _basicId = basic.id;
  container.replaceChildren();

  const panel = createPanel();
  const { element: panelItem, body } = createPanelItem(t('rh.overview'), {
    isOpen: true,
    icon: 'history',
  });

  const { wrapper, table, thead, tbody } = createFluidTable();
  table.classList.add('xf-nowrap', 'xf-rh-overview-table');

  const headerRow = document.createElement('tr');
  OVERVIEW_COLUMNS.forEach(({ key, sortable }) => {
    const th = document.createElement('th');
    th.textContent = OVERVIEW_HEADERS[key]();
    if (sortable) {
      th.className = 'xf-list-table-th-sortable';
      th.dataset.sortKey = key;
      th.tabIndex = 0;
      th.setAttribute('aria-label', t('common.sortBy', { text: th.textContent }));
    }
    headerRow.appendChild(th);
  });
  thead.appendChild(headerRow);

  table.addEventListener('click', handleOverviewClick);
  table.addEventListener('keydown', handleOverviewKeydown);
  body.appendChild(wrapper);
  panel.appendChild(panelItem);
  container.appendChild(panel);

  window.mdui?.mutation();

  renderOverviewBody(tbody);
  // 粘滞处理必须在表格进入文档后做：列宽测量与克隆表头都依赖真实布局。
  createStickyColumn(table, 0);
  registerStickyHeader(wrapper);
}

/** 渲染总览表体（排序后的数据）与表头排序指示符。 */
function renderOverviewBody(tbody) {
  const table = tbody.closest('table');
  const sorted = sortReleases();
  const fragment = document.createDocumentFragment();
  sorted.forEach((release) => {
    const index = _releases.indexOf(release);
    const assets = release.assets || [];
    const row = document.createElement('tr');
    row.className = 'xf-list-table-row';
    row.dataset.href = releaseHref(_basicId, release, index);
    row.tabIndex = 0;
    row.setAttribute('role', 'link');
    row.setAttribute('aria-label', t('rh.jumpTo', { name: releaseName(release) }));

    const nameCell = document.createElement('td');
    nameCell.textContent = releaseName(release);
    row.appendChild(nameCell);

    const tagCell = document.createElement('td');
    tagCell.textContent = release.tag_name || '';
    row.appendChild(tagCell);

    const timeCell = document.createElement('td');
    timeCell.textContent = formatReleaseTime(release);
    row.appendChild(timeCell);

    const assetsCell = document.createElement('td');
    assetsCell.textContent = String(assets.length);
    row.appendChild(assetsCell);

    const sizeCell = document.createElement('td');
    sizeCell.textContent = formatBytes(releaseAssetTotalSize(release)) || '';
    row.appendChild(sizeCell);

    const bodyCell = document.createElement('td');
    bodyCell.textContent = release.body ? '✓' : t('rh.noBody');
    row.appendChild(bodyCell);

    fragment.appendChild(row);
  });
  tbody.replaceChildren(fragment);
  updateOverviewSortIndicators(table.querySelector('thead'));
}

/** 更新总览表头的排序指示符（▲/▼）。 */
function updateOverviewSortIndicators(thead) {
  thead.querySelectorAll('th[data-sort-key]').forEach((th) => {
    const isActive = th.dataset.sortKey === _overviewSortKey;
    th.classList.toggle('xf-list-table-th-sorted', isActive);
    th.setAttribute('aria-sort', isActive ? (_overviewSortDirection === 'asc' ? 'ascending' : 'descending') : 'none');
    let indicator = th.querySelector('.xf-list-table-sort-indicator');
    if (isActive) {
      if (!indicator) {
        indicator = document.createElement('span');
        indicator.className = 'xf-list-table-sort-indicator';
        th.appendChild(indicator);
      }
      indicator.textContent = _overviewSortDirection === 'asc' ? ' ▲' : ' ▼';
    } else {
      indicator?.remove();
    }
  });
}

/** 总览表点击委托：表头排序 / 数据行跳转到单版本页。 */
function handleOverviewClick(event) {
  const th = event.target.closest('th[data-sort-key]');
  if (th) {
    const key = th.dataset.sortKey;
    if (_overviewSortKey === key) {
      _overviewSortDirection = _overviewSortDirection === 'asc' ? 'desc' : 'asc';
    } else {
      _overviewSortKey = key;
      _overviewSortDirection = key === 'time' || key === 'size' || key === 'assets' ? 'desc' : 'asc';
    }
    renderOverviewBody(event.currentTarget.querySelector('tbody'));
    return;
  }
  const row = event.target.closest('tr[data-href]');
  if (row) window.location.href = row.dataset.href;
}

/** 总览表键盘委托：Enter/Space 排序或跳转。 */
function handleOverviewKeydown(event) {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  event.preventDefault();
  const th = event.target.closest('th[data-sort-key]');
  if (th) {
    th.click();
    return;
  }
  const row = event.target.closest('tr[data-href]');
  if (row) window.location.href = row.dataset.href;
}

// ---------- 单版本页 ----------

/** 渲染单版本页：返回链接 + 正文面板 + 资源面板。 */
function renderReleaseDetail(container, basic, release) {
  container.replaceChildren();

  const back = createTypoContainer();
  const backLink = document.createElement('a');
  backLink.href = overviewHref(basic.id);
  backLink.textContent = t('rh.backToOverview');
  back.appendChild(backLink);
  container.appendChild(back);

  const panel = createPanel();

  // 正文面板
  const { element: contentItem, body: contentBody } = createPanelItem(releaseName(release), {
    isOpen: true,
    icon: 'history',
    summary: [release.tag_name || '', formatReleaseTime(release)],
  });
  const typo = createTypoContainer();
  renderStatus(typo, 'loading', { message: t('rh.renderingBody') });
  contentBody.appendChild(typo);
  renderReleaseBody(typo, release.body);
  panel.appendChild(contentItem);

  // 资源面板
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const { element: assetsItem, body: assetsBody } = createPanelItem(
    t('rh.resources', { count: assets.length }),
    { icon: 'download' },
  );
  if (!assets.length) {
    const empty = createTypoContainer();
    empty.textContent = t('rh.noResources');
    assetsBody.appendChild(empty);
  } else {
    assetsBody.appendChild(buildAssetsTable(assets));
    assetsBody.appendChild(buildAllUrlsParagraph(assets));
  }
  panel.appendChild(assetsItem);

  container.appendChild(panel);
  window.mdui?.mutation();

  // 资源表的粘滞处理同样要等表格进入文档后再做。
  const assetsWrapper = assetsBody.querySelector('.mdui-table-fluid');
  const assetsTable = assetsWrapper?.querySelector('table');
  if (assetsTable) {
    createStickyColumn(assetsTable, 0);
    registerStickyHeader(assetsWrapper);
  }
}

/**
 * 构建资源表：粘滞首列（资源名）+ 粘滞表头，tfoot 汇总大小与下载计次。
 * GitHub Releases API 的 asset 对象没有 digest 字段（那是上传 API 才返回的），
 * 只有资源确实携带校验值时填充该列，其余行留空避免整列都是无意义的占位符。
 */
function buildAssetsTable(assets) {
  const { wrapper, table, thead, tbody } = createFluidTable();
  table.classList.add('xf-nowrap', 'xf-rh-assets-table');

  const headerRow = document.createElement('tr');
  [t('rh.assetName'), t('rh.assetSize'), t('rh.contentType'), t('rh.checksum'), t('rh.ghDownloadCount'), t('rh.ghDownloadUrl')]
    .forEach((text) => {
      const th = document.createElement('th');
      th.textContent = text;
      headerRow.appendChild(th);
    });
  thead.appendChild(headerRow);

  const bodyFragment = document.createDocumentFragment();
  assets.forEach((asset) => {
    const row = document.createElement('tr');

    const nameCell = document.createElement('td');
    nameCell.textContent = asset.name || '';
    row.appendChild(nameCell);

    const sizeCell = document.createElement('td');
    sizeCell.textContent = formatBytes(asset.size) || '';
    row.appendChild(sizeCell);

    const typeCell = document.createElement('td');
    typeCell.textContent = asset.content_type || '';
    row.appendChild(typeCell);

    const digestCell = document.createElement('td');
    digestCell.textContent = asset.digest || '';
    row.appendChild(digestCell);

    const countCell = document.createElement('td');
    countCell.textContent = asset.download_count ? String(asset.download_count) : '';
    row.appendChild(countCell);

    const urlCell = document.createElement('td');
    if (asset.browser_download_url) {
      urlCell.appendChild(createExternalLink(asset.browser_download_url, t('rh.download')));
    }
    row.appendChild(urlCell);

    bodyFragment.appendChild(row);
  });
  tbody.appendChild(bodyFragment);

  const totalSize = releaseAssetTotalSize({ assets });
  const totalDownloads = assets.reduce((sum, asset) => sum + (asset.download_count || 0), 0);
  const footRow = document.createElement('tr');
  const footLabel = document.createElement('td');
  footLabel.textContent = t('rh.total');
  footRow.appendChild(footLabel);
  const footSize = document.createElement('td');
  footSize.textContent = formatBytes(totalSize);
  footRow.appendChild(footSize);
  footRow.appendChild(document.createElement('td')); // 内容类型无合计
  footRow.appendChild(document.createElement('td')); // 校验无合计
  const footCount = document.createElement('td');
  footCount.textContent = String(totalDownloads);
  footRow.appendChild(footCount);
  footRow.appendChild(document.createElement('td')); // 链接无合计
  table.createTFoot().appendChild(footRow);

  return wrapper;
}

/** 资源表下方的全部下载链接列表：每行一个可点的外链，替代旧版纯文本换行展示。 */
function buildAllUrlsParagraph(assets) {
  const container = createTypoContainer();
  const label = document.createElement('p');
  label.textContent = `${t('rh.allUrls')}:`;
  container.appendChild(label);

  assets.forEach((asset) => {
    if (!asset.browser_download_url) return;
    const p = document.createElement('p');
    p.appendChild(createExternalLink(asset.browser_download_url, asset.name || asset.browser_download_url));
    container.appendChild(p);
  });
  return container;
}

/** 异步渲染 Release 正文 Markdown。 */
async function renderReleaseBody(container, body) {
  try {
    const fragment = await createSafeContent(body || t('rh.noBody'), { type: 'md' });
    // 容器可能已被移除（用户关闭/折叠面板或离开页面），避免更新游离 DOM。
    if (container.isConnected) container.replaceChildren(fragment);
  } catch (error) {
    logError(error, t('logger.context.releaseBodyRender'));
    if (!container.isConnected) return;
    renderStatus(container, 'error', {
      message: t('rh.bodyRenderError', { message: error.message }),
      onRetry: () => renderReleaseBody(container, body),
    });
  }
}

// ---------- 页面入口 ----------

/**
 * 版本历史页渲染入口，按查询参数拆成两种视图：
 * - 无 release 参数：总览页，一个面板装可排序的总览表（粘滞表头 + 粘滞首列），行点击进单版本页；
 * - 有 release 参数：单版本页，正文面板 + 资源面板（资源表粘滞表头 + 粘滞首列）。
 * @param {HTMLElement} container 挂载容器
 * @param {object} basic 软件目录项
 * @param {Array<object>} releases GitHub API 返回的 Release 数组
 * @param {string|null} releaseQuery URL 中的 release 查询参数（原始编码值）
 */
export async function renderReleases(container, basic, releases, releaseQuery = null) {
  setSoftwareHeader(basic, {
    titlePrefix: t('rh.title'),
    detailButton: document.getElementById('detailBtn'),
  });

  // 重试或重新加载时，上一轮的粘滞表头监听必须先清掉。
  destroyStickyHeaders();

  if (!releases.length) {
    renderStatus(container, 'empty', { message: t('rh.emptyHistory') });
    return;
  }

  if (releaseQuery !== null && releaseQuery !== '') {
    const release = findRelease(releases, releaseQuery);
    if (!release) {
      renderStatus(container, 'error', {
        message: t('rh.releaseNotFound'),
        onRetry: () => { window.location.href = overviewHref(basic.id); },
      });
      return;
    }
    renderReleaseDetail(container, basic, release);
    return;
  }

  renderOverview(container, basic, releases);
}

// ---------- 加载与错误状态 ----------

/** 版本历史首屏加载状态。 */
export function renderRhLoading(container) {
  renderStatus(container, 'loading', { message: t('rh.loadingHistory') });
}

/** 版本历史加载失败。 */
export function renderRhError(container, error, onRetry) {
  setErrorTitle();
  destroyStickyHeaders();
  renderStatus(container, 'error', { message: error.message, onRetry });
}

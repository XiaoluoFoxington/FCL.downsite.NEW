import { createPanel, createPanelItem, createMaterialIcon } from './uiComponents.js';
import { createStickyTableHeader } from './stickyTable.js';
import { t } from '../common/i18n.js';

/**
 * 排障页视图：只负责把结果渲染成 MDUI 面板/表格，不发起请求、不做检测。
 */

const STATUS_ICON = {
  pass: 'check_circle',
  warn: 'warning',
  fail: 'error',
  info: 'info',
  running: 'hourglass_empty',
};

const STATUS_COLOR = {
  pass: 'mdui-text-color-green',
  warn: 'mdui-text-color-orange',
  fail: 'mdui-text-color-red',
  info: 'mdui-text-color-theme-accent',
  running: 'mdui-text-color-grey',
};

/**
 * 创建状态单元格内容。
 * @param {string} status
 * @returns {HTMLElement}
 */
function createStatusCell(status) {
  const span = document.createElement('span');
  span.className = `xf-ts-status ${STATUS_COLOR[status] || ''}`;
  const icon = createMaterialIcon(STATUS_ICON[status] || 'help', { className: 'mdui-icon' });
  icon.style.fontSize = '18px';
  icon.style.verticalAlign = 'middle';
  const text = document.createElement('span');
  text.textContent = t(`troubleshoot.status.${status}`);
  span.append(icon, document.createTextNode(' '), text);
  return span;
}

/**
 * 渲染检查项表格。
 * @param {HTMLTableSectionElement} tbody 表格主体
 * @param {Array<{label: string, status: string, detail?: string}>} checks
 * @param {object} [options]
 * @param {string} [options.emptyText]
 */
export function renderCheckTable(tbody, checks, { emptyText } = {}) {
  tbody.replaceChildren();
  if (!Array.isArray(checks) || checks.length === 0) {
    const row = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 3;
    td.textContent = emptyText || t('troubleshoot.common.noData');
    row.appendChild(td);
    tbody.appendChild(row);
    return;
  }
  checks.forEach((check) => {
    const row = document.createElement('tr');
    const statusTd = document.createElement('td');
    statusTd.appendChild(createStatusCell(check.status));

    const labelTd = document.createElement('td');
    labelTd.textContent = check.label;

    const detailTd = document.createElement('td');
    detailTd.className = 'xf-ts-detail';
    if (typeof check.detail === 'string') {
      detailTd.textContent = check.detail;
    } else if (check.detail instanceof Node) {
      detailTd.appendChild(check.detail);
    }

    row.append(statusTd, labelTd, detailTd);
    tbody.appendChild(row);
  });
}

/**
 * 创建两列表格（项目 / 值）。
 * @param {string} keyHeader
 * @param {string} valueHeader
 * @returns {{wrapper: HTMLDivElement, tbody: HTMLTableSectionElement}}
 */
function createKeyValueTable(keyHeader, valueHeader) {
  const wrapper = document.createElement('div');
  wrapper.className = 'mdui-table-fluid';
  const table = document.createElement('table');
  table.className = 'mdui-table';
  const thead = document.createElement('thead');
  const headRow = document.createElement('tr');
  const th1 = document.createElement('th');
  th1.textContent = keyHeader;
  const th2 = document.createElement('th');
  th2.textContent = valueHeader;
  headRow.append(th1, th2);
  thead.appendChild(headRow);
  const tbody = document.createElement('tbody');
  table.append(thead, tbody);
  wrapper.appendChild(table);
  return { wrapper, tbody };
}

/**
 * 填充两列表格。
 * @param {HTMLTableSectionElement} tbody
 * @param {Array<{label: string, value: string}>} rows
 */
export function renderKeyValueTable(tbody, rows) {
  tbody.replaceChildren();
  if (!Array.isArray(rows) || rows.length === 0) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 2;
    td.textContent = t('troubleshoot.common.noData');
    tr.appendChild(td);
    tbody.appendChild(tr);
    return;
  }
  rows.forEach(({ label, value }) => {
    const tr = document.createElement('tr');
    const labelTd = document.createElement('td');
    labelTd.textContent = label;
    const valueTd = document.createElement('td');
    valueTd.className = 'xf-ts-detail';
    valueTd.textContent = value;
    tr.append(labelTd, valueTd);
    tbody.appendChild(tr);
  });
}

/**
 * 创建带三列表头的检查项表格。
 * @returns {{wrapper: HTMLDivElement, tbody: HTMLTableSectionElement}}
 */
function createCheckTable() {
  const wrapper = document.createElement('div');
  wrapper.className = 'mdui-table-fluid';
  const table = document.createElement('table');
  table.className = 'mdui-table';
  const thead = document.createElement('thead');
  const headRow = document.createElement('tr');
  [t('troubleshoot.table.status'), t('troubleshoot.table.item'), t('troubleshoot.table.detail')].forEach((text) => {
    const th = document.createElement('th');
    th.textContent = text;
    headRow.appendChild(th);
  });
  thead.appendChild(headRow);
  const tbody = document.createElement('tbody');
  table.append(thead, tbody);
  wrapper.appendChild(table);
  return { wrapper, tbody };
}

/**
 * 创建按钮。
 * @param {string} text
 * @param {string} icon
 * @param {Function} onClick
 * @returns {HTMLButtonElement}
 */
function createButton(text, icon, onClick) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'mdui-btn mdui-btn-raised mdui-ripple';
  if (icon) btn.appendChild(createMaterialIcon(icon, { className: 'mdui-icon' }));
  const span = document.createElement('span');
  span.textContent = text;
  btn.appendChild(span);
  btn.addEventListener('click', onClick);
  return btn;
}

/**
 * 创建排障页骨架，返回各区块容器与更新方法。
 * @param {HTMLElement} container 挂载容器
 * @param {object} handlers 交互回调
 * @returns {object}
 */
export function createTroubleshootView(container, handlers) {
  container.replaceChildren();

  const root = document.createElement('div');
  const panel = createPanel();
  root.appendChild(panel);

  // ---- 概览 ----
  const summary = createPanelItem(t('troubleshoot.section.summary'), { isOpen: true, icon: 'build', iconClass: 'mdui-icon' });
  const summaryBody = summary.body;
  const intro = document.createElement('p');
  intro.textContent = t('troubleshoot.intro');
  summaryBody.appendChild(intro);

  const summaryStatus = document.createElement('p');
  summaryStatus.textContent = t('troubleshoot.summary.idle');
  summaryBody.appendChild(summaryStatus);

  const summaryCounts = document.createElement('p');
  summaryBody.appendChild(summaryCounts);

  const actions = document.createElement('div');
  actions.className = 'xf-ts-actions';
  const runAllBtn = createButton(t('troubleshoot.runAll'), 'play_arrow', () => handlers.onRunAll?.());
  const copyReportBtn = createButton(t('troubleshoot.copyReport'), 'content_copy', () => handlers.onCopyReport?.());
  const downloadReportBtn = createButton(t('troubleshoot.downloadReport'), 'download', () => handlers.onDownloadReport?.());
  actions.append(runAllBtn, copyReportBtn, downloadReportBtn);
  summaryBody.appendChild(actions);
  panel.appendChild(summary.element);

  // ---- UA ----
  const uaPanel = createPanelItem(t('troubleshoot.section.ua'), { isOpen: true, icon: 'devices', iconClass: 'mdui-icon' });
  const uaHint = document.createElement('p');
  uaHint.textContent = t('troubleshoot.env.aiHint');
  uaPanel.body.appendChild(uaHint);

  const uaLabel = document.createElement('p');
  uaLabel.textContent = t('troubleshoot.env.uaString');
  const uaCode = document.createElement('pre');
  uaCode.className = 'xf-ts-code';
  const copyUaBtn = createButton(t('troubleshoot.copyUa'), 'content_copy', () => handlers.onCopyUa?.());
  uaPanel.body.append(uaLabel, uaCode, copyUaBtn);

  const uaParsedLabel = document.createElement('p');
  uaParsedLabel.textContent = t('troubleshoot.env.uaParsed');
  const uaParsedTable = createKeyValueTable(t('troubleshoot.table.item'), t('troubleshoot.table.value'));
  const uaJson = document.createElement('pre');
  uaJson.className = 'xf-ts-code xf-ts-scroll';
  uaPanel.body.append(uaParsedLabel, uaParsedTable.wrapper, uaJson);
  panel.appendChild(uaPanel.element);

  // ---- 运行环境 ----
  const envPanel = createPanelItem(t('troubleshoot.section.environment'), { isOpen: true, icon: 'computer', iconClass: 'mdui-icon' });
  const envTable = createKeyValueTable(t('troubleshoot.table.item'), t('troubleshoot.table.value'));
  const envViewport = document.createElement('p');
  envPanel.body.append(envViewport, envTable.wrapper);
  panel.appendChild(envPanel.element);

  // ---- 依赖与页面资源 ----
  const depPanel = createPanelItem(t('troubleshoot.section.dependencies'), { isOpen: true, icon: 'extension', iconClass: 'mdui-icon' });
  const depTable = createCheckTable();
  depPanel.body.appendChild(depTable.wrapper);
  panel.appendChild(depPanel.element);

  // ---- 本地存储与偏好 ----
  const storagePanel = createPanelItem(t('troubleshoot.section.storage'), { isOpen: true, icon: 'storage', iconClass: 'mdui-icon' });
  const storageTable = createCheckTable();
  const themeInfo = document.createElement('p');
  const langInfo = document.createElement('p');
  const prefTable = createKeyValueTable(t('troubleshoot.table.item'), t('troubleshoot.table.value'));

  // 偏好项可能很多，单独放进默认折叠的嵌套面板，展开后表格不限制高度。
  const prefNestedPanel = createPanel();
  const prefPanelItem = createPanelItem(t('troubleshoot.storage.preferences'), {
    isOpen: false,
    icon: 'tune',
    iconClass: 'mdui-icon',
  });
  prefPanelItem.body.appendChild(prefTable.wrapper);
  prefNestedPanel.appendChild(prefPanelItem.element);
  storagePanel.body.append(storageTable.wrapper, themeInfo, langInfo, prefNestedPanel);
  panel.appendChild(storagePanel.element);

  // ---- 线路探测 ----
  const netPanel = createPanelItem(t('troubleshoot.network.mirrors'), { isOpen: true, icon: 'cloud', iconClass: 'mdui-icon' });
  const mirrorHint = document.createElement('p');
  mirrorHint.textContent = t('troubleshoot.network.mirrorsHint');
  const mirrorTable = createCheckTable();
  netPanel.body.append(mirrorHint, mirrorTable.wrapper);
  panel.appendChild(netPanel.element);

  // ---- 浏览器功能检测 ----
  const featurePanel = createPanelItem(t('troubleshoot.section.features'), { isOpen: true, icon: 'verified', iconClass: 'mdui-icon' });
  const featureTable = createCheckTable();
  featurePanel.body.appendChild(featureTable.wrapper);
  panel.appendChild(featurePanel.element);

  // ---- 运行时错误 ----
  const eventsPanel = createPanelItem(t('troubleshoot.section.events'), { isOpen: true, icon: 'bug_report', iconClass: 'mdui-icon' });
  const eventsSummary = document.createElement('p');
  const eventsTable = createCheckTable();
  const clearEventsBtn = createButton(t('troubleshoot.events.clear'), 'delete_sweep', () => handlers.onClearEvents?.());
  eventsPanel.body.append(eventsSummary, clearEventsBtn, eventsTable.wrapper);
  panel.appendChild(eventsPanel.element);

  // ---- 诊断报告 ----
  const reportPanel = createPanelItem(t('troubleshoot.section.report'), { isOpen: true, icon: 'description', iconClass: 'mdui-icon' });
  const reportHint = document.createElement('p');
  reportHint.textContent = t('troubleshoot.report.hint');
  const reportArea = document.createElement('textarea');
  reportArea.className = 'xf-ts-code';
  reportArea.rows = 16;
  reportArea.readOnly = true;
  reportArea.value = t('troubleshoot.report.empty');
  reportPanel.body.append(reportHint, reportArea);
  panel.appendChild(reportPanel.element);

  container.appendChild(root);
  window.mdui?.mutation();

  // 长表格复用站点粘滞表头模块；折叠面板展开后重新测量列宽。
  const mirrorSticky = createStickyTableHeader(mirrorTable.wrapper);
  const eventsSticky = createStickyTableHeader(eventsTable.wrapper);
  const prefSticky = createStickyTableHeader(prefTable.wrapper);
  prefPanelItem.element.addEventListener('open.mdui.panel', () => {
    requestAnimationFrame(() => prefSticky.refresh());
  });

  let isRunning = false;

  return {
    setRunning(running) {
      isRunning = running;
      runAllBtn.disabled = running;
      if (running) {
        summaryStatus.textContent = t('troubleshoot.summary.running');
        summaryStatus.className = '';
        summaryCounts.textContent = t('troubleshoot.summary.runningDetail');
      }
    },
    setSummary(counts) {
      if (!isRunning) {
        summaryStatus.textContent = t('troubleshoot.summary.done');
        summaryStatus.className = '';
      }
      summaryCounts.textContent = [
        t('troubleshoot.summary.pass', { count: counts.pass || 0 }),
        t('troubleshoot.summary.warn', { count: counts.warn || 0 }),
        t('troubleshoot.summary.fail', { count: counts.fail || 0 }),
      ].join(' · ');
    },
    renderUA({ ua, result, error, rows }) {
      uaCode.textContent = ua || '';
      renderKeyValueTable(uaParsedTable.tbody, rows || []);
      uaJson.textContent = error || JSON.stringify(result, null, 2);
      uaJson.classList.toggle('mdui-text-color-orange', Boolean(error));
    },
    renderEnvironment({ rows, viewport }) {
      envViewport.textContent = viewport;
      renderKeyValueTable(envTable.tbody, rows);
    },
    renderDependencies(checks) {
      renderCheckTable(depTable.tbody, checks);
    },
    renderStorage({ checks, preferences, themeValue, languageValue }) {
      renderCheckTable(storageTable.tbody, checks);
      themeInfo.textContent = `${t('troubleshoot.storage.theme')}：${themeValue}`;
      langInfo.textContent = `${t('troubleshoot.storage.language')}：${languageValue}`;
      renderKeyValueTable(
        prefTable.tbody,
        preferences.length ? preferences.map((item) => ({ label: item.key, value: item.value })) : [],
      );
      if (!preferences.length) {
        prefTable.tbody.querySelector('td').textContent = t('troubleshoot.storage.noPreferences');
      }
      prefSticky.refresh();
    },
    renderMirrorNetwork(checks) {
      renderCheckTable(mirrorTable.tbody, checks);
      mirrorSticky.refresh();
    },
    renderFeatures(checks) {
      renderCheckTable(featureTable.tbody, checks);
    },
    renderEvents(events) {
      eventsSummary.textContent = events.length
        ? t('troubleshoot.events.count', { count: events.length })
        : t('troubleshoot.events.empty');
      renderCheckTable(
        eventsTable.tbody,
        events.map((event) => ({
          label: t(`troubleshoot.events.${event.type}`),
          status: 'fail',
          detail: `${event.time} ${event.message}${event.detail ? ` (${event.detail})` : ''}`,
        })),
      );
      eventsTable.wrapper.hidden = events.length === 0;
      eventsSticky.refresh();
    },
    setReport(text) {
      reportArea.value = text;
    },
  };
}

import { createStickyTableHeader } from './stickyTable.js';
import { t } from '../common/i18n.js';

/**
 * 排障页视图。
 * 只负责把 controller 准备好的纯数据渲染成表格/文本，不发起请求。
 */

const STATUS_LABELS = {
  pass: 'troubleshoot.statusPass',
  fail: 'troubleshoot.statusFail',
  warn: 'troubleshoot.statusWarn',
  info: 'troubleshoot.statusInfo',
};

/** 粘滞表头句柄缓存（以表格滚动容器为键）。 */
const stickyHandles = new Map();

/**
 * 创建状态徽标。
 * @param {string} status pass/fail/warn/info
 * @returns {HTMLSpanElement}
 */
export function createStatusBadge(status) {
  const key = status === 'ok' ? 'pass' : status === 'error' ? 'fail' : status;
  const badge = document.createElement('span');
  badge.className = `xf-ts-badge xf-ts-badge-${key}`;
  badge.textContent = t(STATUS_LABELS[key] || STATUS_LABELS.info);
  return badge;
}

/**
 * 渲染两列的键值表体。
 * @param {HTMLTableSectionElement} tbody
 * @param {Array<{label: string, value: string}>} rows
 */
export function renderKeyValueRows(tbody, rows) {
  const fragment = document.createDocumentFragment();
  rows.forEach(({ label, value }) => {
    const tr = document.createElement('tr');
    const th = document.createElement('td');
    th.className = 'xf-ts-key';
    th.textContent = label;
    const td = document.createElement('td');
    td.textContent = value;
    tr.append(th, td);
    fragment.appendChild(tr);
  });
  tbody.replaceChildren(fragment);
}

/**
 * 渲染功能检测表体。
 * @param {HTMLTableSectionElement} tbody
 * @param {Array<{name: string, status: string, detail: string}>} features
 */
export function renderFeatureRows(tbody, features) {
  const fragment = document.createDocumentFragment();
  features.forEach(({ name, status, detail }) => {
    const tr = document.createElement('tr');
    const nameCell = document.createElement('td');
    nameCell.className = 'xf-ts-key';
    nameCell.textContent = name;

    const statusCell = document.createElement('td');
    statusCell.className = 'xf-ts-status-cell';
    statusCell.appendChild(createStatusBadge(status));

    const detailCell = document.createElement('td');
    detailCell.textContent = detail;
    tr.append(nameCell, statusCell, detailCell);
    fragment.appendChild(tr);
  });
  tbody.replaceChildren(fragment);
}

/**
 * 渲染数据源检测表体。
 * @param {HTMLTableSectionElement} tbody
 * @param {Array<{name: string, status: string, duration: string, detail: string}>} endpoints
 */
export function renderEndpointRows(tbody, endpoints) {
  const fragment = document.createDocumentFragment();
  endpoints.forEach(({ name, status, duration, detail }) => {
    const tr = document.createElement('tr');
    const nameCell = document.createElement('td');
    nameCell.className = 'xf-ts-key';
    nameCell.textContent = name;

    const statusCell = document.createElement('td');
    statusCell.className = 'xf-ts-status-cell';
    statusCell.appendChild(createStatusBadge(status));

    const timeCell = document.createElement('td');
    timeCell.className = 'xf-ts-number';
    timeCell.textContent = duration;

    const detailCell = document.createElement('td');
    detailCell.textContent = detail;
    tr.append(nameCell, statusCell, timeCell, detailCell);
    fragment.appendChild(tr);
  });
  tbody.replaceChildren(fragment);
}

/**
 * 渲染架构规则匹配表体。
 * @param {HTMLTableSectionElement} tbody
 * @param {Array<{source: string, name: string, hit: boolean}>} rules
 */
export function renderArchRulesRows(tbody, rules) {
  const fragment = document.createDocumentFragment();
  rules.forEach(({ source, name, hit }) => {
    const tr = document.createElement('tr');
    if (hit) tr.className = 'xf-ts-row-hit';
    const ruleCell = document.createElement('td');
    ruleCell.className = 'xf-ts-code';
    ruleCell.textContent = source;
    const archCell = document.createElement('td');
    archCell.textContent = name;
    const hitCell = document.createElement('td');
    hitCell.className = 'xf-ts-status-cell';
    hitCell.appendChild(createStatusBadge(hit ? 'pass' : 'info'));
    hitCell.lastChild.textContent = t(hit ? 'troubleshoot.archRulesHit' : 'troubleshoot.archRulesMiss');
    hitCell.lastChild.className = `xf-ts-badge xf-ts-badge-${hit ? 'pass' : 'info'}`;
    tr.append(ruleCell, archCell, hitCell);
    fragment.appendChild(tr);
  });
  tbody.replaceChildren(fragment);
}

/**
 * 渲染存储快照表体。
 * @param {HTMLTableSectionElement} tbody
 * @param {Array<{area: string, key: string, value: string}>} entries
 */
export function renderStorageRows(tbody, entries) {
  if (!entries.length) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 3;
    td.className = 'xf-ts-empty';
    td.textContent = t('troubleshoot.storageEmpty');
    tr.appendChild(td);
    tbody.replaceChildren(tr);
    return;
  }
  const fragment = document.createDocumentFragment();
  entries.forEach(({ area, key, value }) => {
    const tr = document.createElement('tr');
    const areaCell = document.createElement('td');
    areaCell.className = 'xf-ts-key';
    areaCell.textContent = area;
    const keyCell = document.createElement('td');
    keyCell.className = 'xf-ts-code';
    keyCell.textContent = key;
    const valueCell = document.createElement('td');
    valueCell.className = 'xf-ts-code';
    valueCell.textContent = value;
    tr.append(areaCell, keyCell, valueCell);
    fragment.appendChild(tr);
  });
  tbody.replaceChildren(fragment);
}

/**
 * 渲染下载页风格的系统消息。
 * @param {HTMLElement} container
 * @param {Array<{type: string, text: string}>} messages
 */
export function renderArchMessages(container, messages) {
  if (!messages.length) {
    const p = document.createElement('p');
    p.textContent = t('troubleshoot.noSystemMessages');
    container.replaceChildren(p);
    return;
  }
  const list = document.createElement('ul');
  list.className = 'xf-ts-message-list';
  messages.forEach(({ type, text }) => {
    const li = document.createElement('li');
    const badge = createStatusBadge(type === 'success' ? 'pass' : type === 'warning' ? 'warn' : 'info');
    const span = document.createElement('span');
    span.textContent = text;
    li.append(badge, span);
    list.appendChild(li);
  });
  container.replaceChildren(list);
}

/**
 * 写入长文本（UA、JSON 等）。
 * @param {HTMLElement|null} element
 * @param {string} text
 */
export function renderText(element, text) {
  if (element) element.textContent = text;
}

/**
 * 为表格创建或刷新粘滞表头。
 * @param {HTMLElement} wrapper .mdui-table-fluid 容器
 * @param {object} [options] 透传给 createStickyTableHeader
 */
export function setupStickyTable(wrapper, options = {}) {
  if (!wrapper) return;
  const existing = stickyHandles.get(wrapper);
  if (existing && existing.element.isConnected) {
    existing.refresh();
    return;
  }
  existing?.destroy();
  stickyHandles.set(wrapper, createStickyTableHeader(wrapper, options));
}

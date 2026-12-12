import { createIntroController } from './controllers/introController.js';
import { getSoftwareId, renderStatus, setErrorTitle } from './views/commonView.js';
import { t } from './common/i18n.js';

/**
 * 介绍页入口。container 初始显示 spinner，随后由 introView 替换为文档折叠面板；
 * 此处不会请求正文内容，也不会加载 Marked/DOMPurify。
 */
// 介绍页的正文懒加载逻辑位于 introController；入口仅负责一次性装配。
document.addEventListener('DOMContentLoaded', () => {
  const container = document.getElementById('intro-content');
  const softwareId = getSoftwareId();
  if (softwareId === null) {
    setErrorTitle();
    renderStatus(container, 'error', { message: t('common.osNotSpecified') });
    return;
  }
  // 深链 ?doc=<下标>：指定初始展开并加载的文档；非法或不传则不自动展开。
  const rawDoc = new URLSearchParams(window.location.search).get('doc');
  const autoOpenIndex = rawDoc !== null && /^\d+$/.test(rawDoc) ? Number(rawDoc) : null;
  createIntroController(container, softwareId, { autoOpenIndex }).load();
});

import { createTroubleshootController } from './controllers/troubleshootController.js';

/**
 * 排障页面入口。
 * controller 采集环境、检测依赖/存储/网络/功能并生成诊断报告。
 */
document.addEventListener('DOMContentLoaded', () => {
  const container = document.getElementById('troubleshoot-content');
  if (!container) return;

  const controller = createTroubleshootController({ elements: { container } });
  controller.start();
});

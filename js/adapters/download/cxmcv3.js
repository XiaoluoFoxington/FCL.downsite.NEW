/**
 * 创想镜像 API v3 线路适配器。
 * 适配 GET /api/pub/v3/launcher/<id>/ 响应：
 * { id, name, version, publishedAt, files: [{ file, label, arch, kind, size, sha256, page, path, multithread }] }
 *
 * v3 的直连地址（节点 host）需先通过 CXCAPTCHA PoW 人机验证才会返回文件流，
 * 程序化获取不适合本站的纯链接下载场景；分享页地址会由页面自动完成节点测速
 * 与人机验证后开始下载，因此统一给分享页地址。
 */
import { normalizeDownloadItem } from './common.js';

/**
 * 适配创想镜像 API v3 单个启动器响应。
 * @param {object} payload /api/pub/v3/launcher/<id>/ 返回的 JSON
 * @param {{source: string}} context 线路显示名
 * @returns {Array<object>} 统一下载叶子节点数组
 */
export function adaptCxmcV3(payload, context) {
  const files = Array.isArray(payload?.files) ? payload.files : [];
  const version = typeof payload?.version === 'string' ? payload.version : '';
  return files.map((file) => normalizeDownloadItem(
    {
      name: file.file || file.label || '',
      architecture: file.arch || '',
      size: file.size ?? null,
      sha256: file.sha256 ?? '',
      // 统一使用分享页地址：页面自动完成测速与人机验证后开始下载。
      url: file.page || '',
    },
    context.source,
    version,
  ));
}

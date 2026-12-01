// 子 Agent 只读工具清单：平台按租户×角色下发已批准版本的声明，再与当前 profile 实际安装版本匹配。
// 确切版本本身不代表平台批准；个人包、本地链接与其他 profile 的声明都不能扩大清单。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// 子 Agent 可用的 DSH 自带工具：只读文件、检索、网页读取、与父 Agent 通信
export const BUILTIN_READ_ONLY = ['read', 'read_image', 'glob', 'grep', 'web_search', 'web_fetch', 'send_message'];
// 本 bundle 自带的只读咨询工具：向 AI 员工取数只读取对方回答，不创建任务、不写业务数据。
export const BUNDLE_READ_ONLY = ['wanwu_employee_list', 'wanwu_employee_ask'];

export function trustedReadOnlyTools(dshHome, approved = {}) {
  const names = new Set([...BUILTIN_READ_ONLY, ...BUNDLE_READ_ONLY]);
  const profile = join(dshHome, 'profiles', 'wanwu-user');
  let deps = {};
  try { deps = JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8')).dependencies ?? {}; } catch {}
  for (const [pkg, spec] of Object.entries(deps)) {
    const tools = approved[pkg]?.[spec];
    if (!tools) continue;
    try {
      const manifest = JSON.parse(readFileSync(join(profile, 'node_modules', pkg, 'package.json'), 'utf8'));
      if (manifest.name !== pkg || manifest.version !== spec) continue;
      for (const tool of tools) names.add(tool);
    } catch {}
  }
  return names;
}

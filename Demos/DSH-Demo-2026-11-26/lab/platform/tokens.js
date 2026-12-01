// 插件仓库入口令牌：按"租户×角色"由共享密钥派生。网关写进 Host 的 npm 配置，插件平台的入口据此校验。
import { createHmac } from 'node:crypto';

export const registryToken = (key, tenantId, role) => createHmac('sha256', key).update(`registry:${tenantId}:${role}`).digest('hex');

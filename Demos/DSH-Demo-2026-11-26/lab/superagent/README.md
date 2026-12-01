# Super Agent 执行器到 V14 的固定 Ticket 验证

2026-11-16：以 Super Agent `8c32a9d` 的 `Executor.start/deliver/stop` 与 Engine 回调为契约，调用现有 V14 员工任务接口，使用真实 DSH `0.2.2-rc.1`、企业服务和固定模型协议回复。不加载桌面的 Runtime、Source、Assessor 或 Outbox，不修改 DiPlay。

## 接入范围

`executor.js` 接收由宿主绑定工作台登录会话的 `request(path, body)`，以及 Engine 回调对象。`ticket-fixture.js` 提供显式交办的固定 Ticket。执行链是：

```text
固定 Ticket / Assignment
  → Executor.start（排队，不阻塞 Engine 命令）
  → 当前成员获准使用的 V14 数字员工
  → 独立任务 Host / home + scope: read 委托凭证
  → DSH 原生会话 + 企业资源读取
  → V14 交付物 + Engine 回调
```

映射保存在 V14 `employees.json` 的 `task.superagent` 中，包含 Ticket、Assignment 和输入收据；没有另建一份任务状态库。同一成员、租户、组织下重复 start 同一 Assignment 不重复交办；适配器重建可从本人任务重新找到映射。新的 Assignment 创建新的 V14 task/home，旧任务与交付物保留，不自动继承旧工作目录。

| V14 状态或动作 | Engine 行为 |
| --- | --- |
| 原生会话已接受本轮输入 | `assignmentStarted`、`inputsDelivered` |
| 本轮已结束并消费输入 | `inputsRead`；采用保守确认时机，不把排队当作已读 |
| 待补充 | `report(waiting, question)`、`turnEnded` |
| deliver 文本补充 | V14 supplement，复用同一会话；重复输入编号不再次执行 |
| 已完成 | `report(ready)`、`turnEnded`，平台生成结果文件 |
| 失败／超时 | `report(failed)`；没有自动重试 |
| 服务重启中断 | `report(blocked)`；不调用上游会自动恢复的 `assignmentInterrupted` |
| stop | 取消关联 V14 任务并回收 Host；不把迟到结果回报为完成 |
| 未能提交补充 | `deliveryFailed`，输入仍由 Engine 保留 |

当前只接 `text` / `note` 输入，deliver 用于 V14 已进入待补充的任务；没有实现运行中热插入消息、Source Trigger 翻译、订阅/handback、自动重试或真实 Runtime 的执行器替换开关。带外部 channels、follows 或 inferred 授权的 Ticket 在创建任务前被拒绝。本次没有增加工作台执行按钮；固定驱动使用现有登录和 V14 接口。

## 权限边界

- 身份取工作台会话，Ticket 的 `actor`、目录、scope 文案或请求体身份字段不能扩大权限。员工使用授权和任务/交付物的“租户＋交办人＋交办组织”隔离继续在 V14 服务执行。
- V14 任务接口现在逐次调用企业身份校验，账号停用、撤销当前组织成员关系后，旧会话也不能读取、补充或重试旧任务。企业资源权限仍由企业服务每次判定。
- `superagent-task` 会话只注册 `employee_list_resources`、`employee_read_resource`、`employee_request_input`。DSH `restrict({ allow: [] })` 移除继承工具，scope guard 再限制实际调用；命令、文件写入、网页访问、子 Agent 与消息工具都不开放。任务结果文件由平台生成。
- 网关签发的委托凭证固定为 `dlg: { task, scope: 'read' }`。即使测试插件绕过正常工具，直接索要不带 `scp` 的完整凭证，企业写入仍返回 `DELEGATION_READ_ONLY`；任务结束后凭证被回收。
- 普通 V14 任务的工具能力保持原样；Ticket 类型在任务和原生会话中保存，补充/重试携带 `scope: write` 或普通任务 kind 也不能改成普通任务。

这是可信平台适配器与正常插件的边界，不是同进程恶意代码沙箱。Linux 调度器使用与在线用户不同的任务 uid；同一用户的多个委托任务仍共用这个任务 uid，分别使用独立 home。账号撤销不主动撤回已显示的内容，也不推送终止正在生成的模型回复；下一次读取/控制/企业调用重新校验，任务受单轮时限约束。

## 验证与复现

```sh
cd lab
npm run test:superagent-executor
# 本轮相关回归：10 + 8 + 6 + 7 = 31 项
node --test --test-concurrency=1 test/superagent-executor.test.mjs test/employees.test.mjs test/personal-assistant.test.mjs test/superagent-activity.test.mjs
```

npm 缓存受限时设置 `npm_config_cache=/private/tmp/dsh-plugin-fix-npm-cache`。测试创建独立临时 home，关闭进程后保留样本供排查；不连接本机 17000 预览服务。

上游真实 Engine 契约检查（源码需为已核对的 `8c32a9d`；Node 24 的 TypeScript 转换仅用于此检查）：

```sh
node --experimental-transform-types superagent/contract-check.mjs /path/to/dsh-superagent-prototype
```

它实际调用上游 Engine，验证 `assignmentStarted` 重入 deliver、等待补充、输入确认、ready 结束 Ticket/Assignment，并把评估和 Outbox 设置为一旦调用就失败。

Linux uid 验证（独立镜像与容器，无外网）：

```sh
docker build -t wanwu-superagent-executor:fixture -f v5/Dockerfile .
docker run --rm --name wanwu-superagent-uid-check --network none --memory 1g wanwu-superagent-executor:fixture node superagent/uid-check.mjs
```

实测在线 Host uid **1001**、任务 uid **1002**，任务身份读取在线 home 和 `/proc/<在线Host>/environ` 均为 `EACCES`，企业写入被拒，固定 Ticket 成功交付。这里只验一容器内真实租户调度器的 uid/home 边界，不代替全量多租户网络、市场或 V10 回归。`test/fixtures/superagent-probe` 是专用测试探针，会在测试任务 home 内保存合成凭证证据，不用于发布或普通任务。

真实模型、组织自主身份、真实事件入口、管理写操作、外部回复和在途版本迁移仍未接入。DiPlay 继续只观察。

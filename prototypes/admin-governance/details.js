'use strict';

const detailSpecs = {
  runs:[['trigger','触发源快照'],['mandate','准入与授权凭证'],['attempts','历次派工'],['receipts','通知与写回']],
  logs:[['summary','请求元数据'],['steps','步骤诊断'],['dependencies','依赖状态']],
  workbenches:[['configuration','基础与协同配置'],['authorization','使用授权'],['dependencies','插件与依赖拓扑'],['changes','变更记录']],
  employees:[['release','上线闸门与正式版本'],['authorization','授权与三权职责'],['boundaries','触发渠道与执行边界'],['changes','变更记录']],
  assistants:[['configuration','设定与挂载能力'],['authorization','授权与外部侧栏嵌入'],['dependencies','依赖健康检查'],['changes','变更记录']],
  assets:[['summary','能力与开放设置'],['references','引用关系'],['changes','变更记录']],
  members:[['identity','基本信息与多端身份'],['permissions','角色与有效权限'],['handoff','负责资产与交接'],['changes','权限变更记录']],
  roles:[['permissions','能力授权'],['members','成员分配'],['changes','变更记录']],
  requests:[['summary','申请与风险'],['decision','审核与通知']],
  spaces:[['capacity','容量与状态'],['members','成员与管理员'],['changes','变更记录']],
  bundles:[['topology','交付清单与就绪'],['versions','版本与升级'],['changes','变更记录']],
  models:[['provider','供应商配置'],['model','模型规格与计价'],['dependencies','引用与检测'],['changes','变更记录']],
  connections:[['summary','参数与身份'],['actions','动作与风险'],['impact','影响范围'],['checks','检测历史'],['changes','变更记录']],
  usage:[['policy','额度与处置'],['changes','变更记录']],
  audit:[['diff','结构化变更'],['related','对象与关联']],
};

function actionBar(...actions){return `<div class="actions">${actions.filter(Boolean).join('')}</div>`;}
function detailHref(tab,leaf='') { return pagePath(route.page,route.id,tab,leaf,route.query); }
const credentialsLink = id => id?link('connections','vault',id,'credential',id):'未配置';
const mayConfigure = page => canEdit(page)&&!(persona==='manager'&&['workbenches','employees','assistants','assets'].includes(page));
const editButton = (page,row,label,action) => mayConfigure(page)?button(action,label,{id:row.id}):'';

function renderDetail() {
  const p=route.page;
  if(p==='connections'&&route.id==='vault') return credentialDetail();
  if(p==='roles'&&/^preset-[0-3]$/.test(route.id)) {
    const id=Number(route.id.slice(-1));
    const setup=data.management??{departments:['eng'],assetIds:[],restricted:false};
    const profile=['admin','manager','operator','engineer'][id];
    const grants=id===1?panel('部门组织管理员委派',facts([['管辖部门子树',setup.departments.map(deptName).map(markup).join('、')],['可分配能力',setup.restricted?number(setup.assetIds.length)+' 项指定能力':'所辖部门的全部能力']]),
      persona==='admin'?button('delegation-edit','配置部门与能力范围'):''):'';
    return screen(managementRoles[id][0],panel('管理权限与可访问页面',facts([['管理范围',markup(managementRoles[id][1])],['预设角色',badge('内置受保护')]])+
      table(['可访问区域','页面'],identities[profile].pages.filter(key=>key!=='runs'||showEmployeeRuns).map(key=>[markup(groupOf[key]),markup(labels[key])]),{paginate:false}))+'<div class="spacer"></div>'+grants,
      '',[[labels[p],pagePath(p,'','','',{view:'management'})]]);

  }
  const row=get(p==='usage'?'quotas':p,route.id);
  if(!row||!inScope(row)||(p==='requests'&&!visibleRequests().includes(row))||(p==='audit'&&persona==='engineer'&&!['bundles','models','connections'].includes(row.page))) return screen('对象不可用',empty('对象不存在或超出当前管理范围'),anchor(listBack(),'返回列表'),[[labels[p],listBack()]]);
  const tabs=detailSpecs[p];
  if(!tabs) return screen(row.name,empty('此对象暂无详情'),anchor(listBack(),'返回列表'));
  const tab=tabs.some(([id])=>id===route.tab)?route.tab:tabs[0][0];
  const title=row.name;
  const detailMode=!!(route.leaf&&['runs','bundles','employees','models','connections'].includes(p));
  const headerActions=actionBar(anchor(listBack(),'返回列表'),...(detailActions[p]?.(row,tab)??[]));
  const readinessPanel=['workbenches','employees','assistants'].includes(p)&&tab!=='changes'
    ? panel('上线就绪检查',displayChecks(row),badge(enabled(row))) : '';
  return screen(detailMode&&p==='runs'?`${title} · ${route.leaf}`:title,
    `${detailTabs(tabs,tab)}<div class="stack">${readinessPanel}${tab==='changes'?detailHistory(row):detailPanels[p](row,tab,route.leaf)}</div>`,
    headerActions,[[labels[p],listBack()],...(detailMode?[[tabs.find(([id])=>id===tab)?.[1],detailHref(tab)]]:[])]);
}
const detailActions={
  runs:row=>[row.status==='执行受阻'&&canVisit('connections')?anchor(pagePath('connections',row.connectionId,'checks'),'查看依赖检测'):null],
  workbenches:row=>[editButton('workbenches',row,row.enabled?'停用工作台':'启用工作台','toggle-workbenches')],
  employees:row=>[editButton('employees',row,row.enabled?'停用 AI 员工':'启用 AI 员工','toggle-employees')],
  assistants:row=>[editButton('assistants',row,row.enabled?'停用助理':'启用助理','toggle-assistants')],
  assets:row=>[editButton('assets',row,'编辑开放策略','asset-edit')],
  members:row=>canEdit('members')?[button('member-edit','编辑成员',{id:row.id}),button('member-state',row.status==='在职'?'停用账号':'恢复账号',{id:row.id,danger:row.status==='在职'})]:[],
  roles:row=>canEdit('roles')?[button('role-edit','编辑并预览权限变化',{id:row.id}),button('role-state',row.status==='启用'?'停用业务角色':'启用业务角色',{id:row.id})]:[],
  requests:row=>row.status==='待我审批'&&canEdit('requests')?[button('reject','驳回',{id:row.id,danger:true}),button('approve','通过',{id:row.id,main:true})]:[],
  spaces:row=>canEdit('spaces')?[button('space-edit','治理设置',{id:row.id,main:true})]:[],
  bundles:row=>canEdit('bundles')?[row.state==='待初始化'?button('bundle-resume','继续初始化',{id:row.id,main:true}):button('bundle-state',row.state==='已停用'?'启用 Bundle':'停用 Bundle',{id:row.id})]:[],
  models:row=>canEdit('models')?[button('model-test','检测模型',{id:row.id}),button('model-edit','编辑供应商',{id:row.id,main:true})]:[],
  connections:row=>canEdit('connections')?[button('connection-state',row.state==='已停用'?'启用连接':'停用连接',{id:row.id}),button('connection-test','检测连接',{id:row.id,disabled:row.state==='已停用'}),button('connection-edit','编辑连接',{id:row.id,main:true})]:[],
  usage:row=>canEdit('usage')?[button('quota-edit','编辑策略',{id:row.id}),row.scope==='AI 员工每日'?button(row.status==='已熔断'?'quota-resume':'quota-test',row.status==='已熔断'?'解除熔断':'测试额度阈值',{id:row.id,main:true}):'']:[],
};
function difference(before,after) {
  const asText = value => value&&typeof value==='object' ? JSON.stringify(value,null,2) : value??'无';
  return `<div class="diff"><div><h3>变更前</h3><pre>${markup(asText(before))}</pre></div><div><h3>变更后</h3><pre>${markup(asText(after))}</pre></div></div>`;
}
function runDetail(row,tab,leaf) {
  if(tab==='trigger') return panel('触发源快照',facts([['任务编号',markup(row.id)],['业务对象标识',markup(row.objectId)],['执行员工',objLink(row.employeeId)],
    ['触发方式',markup(row.trigger)],['发起人',markup(memberName(row.actorId))],['创建时间',time(row.at)],['执行状态',badge(row.status)],['卡点',markup(row.blocker)],['测试类型',row.simulated?'手动触发':'历史记录']]))+
    panel('相同业务对象', table(['任务与对象','状态','版本'],data.runs.filter(item=>item.objectId===row.objectId).map(item=>[cellName('runs',item),badge(item.status),markup(item.version)]),{paginate:false}));
  if(tab==='mandate') return panel('准入与授权快照',facts([['策略版本',markup(row.policyVersion)],['核准凭证',markup('MANDATE-'+row.id)],['命中规则',markup(row.trigger+' / 岗位条件校验')],
    ['授权范围',markup(row.authorized)],['生效版本',markup(row.version)],['执行连接',objLink(row.connectionId)],['责任人',objLink(get('employees',row.employeeId)?.ownerId)]]));
  if(tab==='attempts') {
    const attempts=table(['执行轮次','连接器','执行版本','耗时','状态','诊断码'],row.attempts.map((item,i)=>[
      compact(`<a href="${markup(detailHref('attempts',item.id))}">第 ${i+1} 轮 · ${markup(item.name)}</a>`,item.id),objLink(item.connectionId),markup(item.version),
      number(item.elapsed)+' ms',badge(item.status),markup(item.code)]),{paginate:false,emptyText:'任务正在排队，尚无执行轮次'});
    const attempt=row.attempts.find(item=>item.id===leaf);
    return panel('历次派工执行',attempts)+(attempt?panel('轮次诊断',facts([['轮次编号',markup(attempt.id)],['开始',time(attempt.at)],['执行版本',markup(attempt.version)],
      ['操作类别',markup(attempt.operation==='read'?'读取':'写回')],['诊断码',markup(attempt.code)],['依赖状态',badge(get('connections',attempt.connectionId)?.state??'缺失')],
      ['处置说明',markup(attempt.code==='DEP-401'?'先核对连接当前认证状态，由责任人在业务处理端确认后重试。':'本轮已记录执行元数据。')]]),canVisit('connections')?anchor(pagePath('connections',attempt.connectionId,'checks'),'打开连接检测历史'):''):'');
  }
  const receipt=row.receipts.find(item=>item.id===leaf);
  return panel('消息通知与业务写回回执',table(['回执','类型','结果','时间'],row.receipts.map(item=>[
    `<a href="${markup(detailHref('receipts',item.id))}">${markup(item.id)}</a>`,markup(item.type),badge(item.status),time(item.at)]),{paginate:false,emptyText:'暂未产生回执'}))+
    (receipt?panel('回执详情',facts([['回执编号',markup(receipt.id)],['投递通道',receipt.type==='业务写回'?objLink(row.connectionId):'企业消息通道'],['业务对象',markup(row.objectId)],['送达状态',badge(receipt.status)],['记录时间',time(receipt.at)],['任务版本',markup(row.version)]])):'');
}
function logDetail(row,tab) {
  if(tab==='summary') return panel('请求诊断元数据',facts([['流水',markup(row.id)],['触发成员',markup(memberName(row.memberId))],['部门',markup(deptName(row.dept))],['入口类型',markup(row.entry)],
    ['能力',objLink(row.targetId)],['配置版本',markup(row.version)],['时间',time(row.at)],['模型',objLink(row.modelId)||'—'],['工具调用',number(row.calls)],['输入 / 输出',`${number(row.input)} / ${number(row.output)}`],['缓存命中',number(row.cached)],['结果',badge(row.status)],['耗时',number(row.elapsed)+' ms'],['估算费用',money(row.cost)],['关联任务',row.taskId&&canVisit('runs')?link('runs',row.taskId,row.taskId):'—']]));
  if(tab==='dependencies') return panel('本次执行挂载',objectRows([['models',get('models',row.modelId)],['connections',get('connections',row.connectionId)]].filter(([,item])=>item)));
  const stepRows=[['入口与权限校验','成功','OK',35],['安全护栏',row.status==='护栏拦截'?'护栏拦截':'成功',row.status==='护栏拦截'?row.code:'OK',41]];
  if(row.status!=='护栏拦截') stepRows.push(['模型与工具执行',row.status,row.code,Math.max(0,row.elapsed-76)]);
  return panel('分步耗时与诊断',table(['步骤','状态','诊断码','耗时'],stepRows.map(([name,status,code,ms])=>[markup(name),badge(status),markup(code),ms+' ms']),{paginate:false}));
}
function grantPanel(page,row) {
  const active=effectiveMembers(row);
  const mayGrant=canEdit(page)&&delegated(row);
  const summary=facts([['开放申请',badge(row.discovered?'已开放':'仅授权可用')],['授权角色',row.roleIds.map(id=>link('roles',id,display('roles',id))).join('、')||'—'],['有效成员',number(active.length)]]);
  const list=table(['成员','部门','授权来源'],active.map(member=>[
    link('members',member.id,member.name),markup(deptName(member.dept)),markup(grantSources(member,row).join(' · '))
  ]),{paginate:false});
  return panel('使用授权',summary,mayGrant?button('grant-edit','调整授权范围',{id:row.id,extra:page}):'')+panel('有效授权名单',list);
}
function topology(page,row) {
  const refs = [row.bundleId,row.modelId,row.connectionId,...row.assetIds??[]].filter(Boolean).map(object).filter(Boolean);
  return panel('依赖拓扑',objectRows(refs))+panel('同一交付包的关联对象',
    objectRows(relatedBy('bundleId',row.bundleId).filter(([kind,item])=>kind!==page&&inScope(item))));
}
function workbenchDetail(row,tab) {
  if(tab==='authorization') return grantPanel('workbenches',row);
  if(tab==='dependencies') return topology('workbenches',row);
  return panel('组织配置',facts([['用途说明',markup(row.description)],['当前名称',markup(row.name)],['默认配对助理',objLink(row.assistantId)],
    ['联动 AI 员工',objLink(row.employeeId)],['绑定连接器',objLink(row.connectionId)],['模型',objLink(row.modelId)],['交付 Bundle',objLink(row.bundleId)]]),
    editButton('workbenches',row,'编辑协同配置','workbench-edit'))+panel('挂载能力',idsRows('assets',row.assetIds));
}
function employeeDetail(row,tab,leaf) {
  if(tab==='authorization') return grantPanel('employees',row)+panel('负责人和版本发布职责',facts([['业务责任人',objLink(row.ownerId)],['版本发布授权人',row.publishers.map(objLink).join('、')||'未分配']]),
    editButton('employees',row,'调整三权职责','employee-grant'));
  if(tab==='boundaries') return panel('正式执行边界',facts([['业务事件连接器',objLink(row.connectionId)],['消息通道',objLink(row.messageId||'CON-009')],['执行身份',credentialsLink(row.credentialId)],
    ['模型',objLink(row.modelId)],['自动槽位',number(row.slots)],['人工优先槽位',number(row.prioritySlots)],['写回边界','受全局外部写操作策略约束']]),
    editButton('employees',row,'编辑触发与执行边界','employee-boundary'))+panel('关联策略',objectRows(data.quotas.filter(item=>item.targetId===row.id).map(item=>['usage',item]),'尚未设置独立熔断额度'));
  const releases=table(['稳定版本','发布说明','发布人','发布时间','状态'],row.revisions.map(version=>[
    `<a href="${markup(detailHref('release',version.id))}">${markup(version.id)}</a>`,markup(version.change),markup(memberName(version.ownerId)),time(version.publishedAt),
    badge(row.version===version.id?'正式使用':'可审核')]),{paginate:false});
  const current=row.revisions.find(item=>item.id===row.version), picked=row.revisions.find(item=>item.id===leaf);
  return panel('主动接单与正式运行',facts([['接单模式',badge(row.mode)],['正式生效版本',markup(row.version||'待启用')],['运行状态',badge(enabled(row))],['业务责任人',objLink(row.ownerId)]]),
    mayConfigure('employees')?actionBar(button('employee-mode','调整接单模式',{id:row.id}),canVisit('runs')?button('employee-simulate','测试触发',{id:row.id,main:true}):''):'')+
    panel('门户发布的稳定版本',releases,canVisit('runs')?anchor(pagePath('runs','','','',{employee:row.id}),'查看正式运行'):'')+
    (picked?panel(`版本差异 · ${picked.id}`,difference(current?{指令:current.instructions,规则:current.policy,挂载:current.assetIds}:null,
      {指令:picked.instructions,规则:picked.policy,挂载:picked.assetIds}),row.version!==picked.id&&mayConfigure('employees')?button('employee-release','预览生效影响',{id:row.id,extra:picked.id,main:true}):''):'');
}
function assistantDetail(row,tab) {
  if(tab==='dependencies') return topology('assistants',row);
  if(tab==='authorization') return grantPanel('assistants',row)+panel('外部宿主嵌入',facts([['嵌入开关',badge(row.embed?'已启用':'已关闭')],['宿主连接',objLink(row.embedConnectionId)],['宿主白名单',markup(row.host||'未配置')],['业务对象映射',markup(row.mapping||'未配置')]]),editButton('assistants',row,'编辑嵌入边界','assistant-embed'));
  return panel('角色设定与默认模型',facts([['用途说明',markup(row.description)],['角色指令',markup(row.instructions)],
    ['默认模型',objLink(row.modelId)],['来源',markup(row.source)],['配置版本',markup(row.version)],['现场配置',badge(row.override?'已现场覆盖':'沿用交付默认值')]]),
    actionBar(editButton('assistants',row,'编辑助理配置','assistant-edit'),row.override&&mayConfigure('assistants')?button('assistant-reset','恢复交付默认设定',{id:row.id}):''))+
    panel('挂载能力',idsRows('assets',row.assetIds));
}
function assetDetail(row,tab) {
  if(tab==='references') return panel('引用关系',objectRows(relatedBy('assetIds',row.id).filter(([,item])=>inScope(item))));
  return panel('资产信息',facts([['调用标识',markup(row.id)],['分类',markup(row.kind)],['来源',markup(row.source)],['维护人',objLink(row.ownerId)],['开放策略',markup(row.policy)],
    ['状态',badge(row.enabled?(row.ready?'已启用':'待就绪'):'已停用')],['说明',markup(row.description)],['源头交付',objLink(row.bundleId)]]))+
    panel(row.kind==='技能'?'技能清单预览':row.kind==='工具与 MCP'?'工具参数摘要':'内容与就绪状态',
      row.kind==='技能'?facts([['入口','SKILL.md'],['需要输入','对象标识、岗位规则版本'],['输出','结构化校验结论']]):
      row.kind==='工具与 MCP'?facts([['参数','recordId: string'],['动作','只读查询'],['访问条件','业务角色授权']]):
      facts([['索引或发布状态',badge(row.ready?'正常':'待就绪')],['所属 Bundle',objLink(row.bundleId)]]))+
    grantPanel('assets',{...row,discovered:row.policy==='发现页需申请'});
}
function memberResponsibilities(id) {
  return [['employees',data.employees],['assets',data.assets],['assistants',data.assistants],['workbenches',data.workbenches],['spaces',data.spaces]].flatMap(([p,rows])=>
    rows.filter(item=>[item.ownerId,...(item.coowners??[]),...(item.publishers??[])].includes(id)).map(item=>[p,item]));
}
function memberDetail(row,tab) {
  if(tab==='identity') return panel('身份与多端映射',facts([['成员编号',markup(row.id)],['工号',markup(row.account)],['部门',markup(deptName(row.dept))],['岗位',markup(row.title)],['目录来源',markup(row.source)],['企业消息身份',badge(row.external)],['账号状态',badge(row.status)]]));
  if(tab==='handoff') return panel('负责资产与交接',objectRows(memberResponsibilities(row.id)),canEdit('members')?button('member-handoff','发起职责交接',{id:row.id}):'');
  const grants=['workbenches','employees','assistants','assets','connections'].flatMap(page=>records(page).filter(item=>grantSources(row,item).length));
  const management=Object.values(identities).find(item=>item.actor===row.name);
  return panel('当前角色',facts([['管理角色',markup(management?.name??'普通成员')],
    ['业务角色',memberRoleIds(row).map(id=>link('roles',id,display('roles',id))).join('、')||'未分配']]))+
    panel('有效权限及来源',row.status==='在职'?table(['能力','来源'],grants.map(item=>[objLink(item.id),markup(grantSources(row,item).join(' · '))]),{paginate:false}):empty('账号已停用'));
}
function roleDetail(row,tab) {
  if(tab==='members') return panel('关联成员',objectRows(data.members.filter(item=>memberRoleIds(item).includes(row.id)&&inScope(item)).map(item=>['members',item])),canEdit('roles')?button('role-members','分配成员',{id:row.id}):'');
  return panel('业务授权范围',facts([['适用部门',markup(deptName(row.dept))],['配置版本',markup('v'+row.version)],['生效状态',badge(row.status)]]))+
    panel('已配置能力',objectRows(row.grants.map(object).filter(Boolean)));
}
function requestDetail(row,tab) {
  if(tab==='decision') return panel('审批决定与通知回执',row.audits.length?row.audits.map(item=>facts([['审核人',markup(item.actor)],['结果',badge(row.status)],
    ['说明',markup(item.note||'—')],['决定时间',time(item.at)],['授权期限',row.status==='已通过'?(row.expiry?time(row.expiry):'长期有效'):'—'],['通知状态','站内通知已记录']])).join(''):empty('申请仍在待办队列'));
  return panel('申请依据',facts([['申请编号',markup(row.id)],['申请人',objLink(row.memberId)],['部门',markup(deptName(row.dept))],['申请人岗位',markup(get('members',row.memberId)?.title)],
    ['目标资产',objLink(row.targetId)],['访问风险',badge(row.risk)],['用途',markup(row.purpose)],['状态',badge(row.status)],['提交时间',time(row.at)]]));
}
function spaceDetail(row,tab) {
  if(tab==='members') return panel('协作成员权限',table(['成员','协作权限'],[[link('members',row.ownerId,memberName(row.ownerId)),'主管理员'],...row.coowners.map(id=>[link('members',id,memberName(id)),'管理员']),...row.members.filter(item=>item.id!==row.ownerId&&!row.coowners.includes(item.id)).map(item=>[link('members',item.id,memberName(item.id)),markup(item.permission)])],{paginate:false}));
  return panel('容量与协作元数据',facts([['主管理员',objLink(row.ownerId)],['当前容量',number(row.used)+' MB'],['空间额度',number(row.limit)+' MB'],['文件数量',number(row.files)],['活跃会话',number(row.sessions)],['关联任务',number(row.taskCount)],['状态',badge(spaceState(row))],['最近活跃',time(row.updatedAt)]]));
}
function bundleDetail(row,tab,leaf) {
  if(tab==='versions') {
    const versions=table(['版本','位置','状态'],[...new Set([row.version,row.available,...row.history.map(item=>item.version)])].map(version=>[
      `<a href="${markup(detailHref('versions',version))}">${markup(version)}</a>`,markup(row.source),badge(version===row.version?'当前生效':'可核对')]),{paginate:false});
    const installing=leaf&&leaf!==row.version&&leaf===row.available&&!row.upgradePending;
    return panel('已登记版本',versions)+
      (leaf?panel(`交付差异 · ${leaf}`,difference({包版本:row.version,默认名称:row.defaultName,现场名称:row.patch||'沿用默认名称',所需槽位:row.connectionIds},
      {包版本:leaf,默认名称:installing?`${row.defaultName}（新预设）`:row.defaultName,现场名称:row.patch||'沿用默认名称',所需槽位:installing?[...row.connectionIds,'新增连接槽位 · 审批回执网关']:row.connectionIds}),
        installing&&canEdit('bundles')?button('bundle-upgrade','确认前查看升级影响',{id:row.id,extra:leaf,main:true}):''):'')+
      panel('安装与加载历史',table(['时间','版本','来源','结果'],row.history.map(item=>[time(item.at),markup(item.version),markup(item.source),badge(item.state)]),{paginate:false}));
  }
  return panel('交付状态',facts([['当前生效版本',markup(row.version)],['待上线版本',markup(row.stagedVersion||'—')],['状态',badge(row.state)],['渠道',markup(row.source)],['dsh 兼容性',badge('校验通过')],['现场覆盖',markup(row.patch||'沿用交付默认值')]]))+
    `<div class="columns">${panel('功能模块与连接槽位',row.modules.map(name=>`<div class="divided">${markup(name)}</div>`).join('')+
      idsRows('connections',row.connectionIds,'尚无连接槽位'))}
    ${panel('预置实例',[...row.workbenchIds,...row.employeeIds,...row.assistantIds,...row.assetIds].length?
      objectRows([...row.workbenchIds,...row.employeeIds,...row.assistantIds,...row.assetIds].map(object).filter(Boolean)) : empty('尚无已登记实例'))}</div>`;
}
function modelDetail(row,tab) {
  if(tab==='model') return panel('当前模型规格',facts([['服务内模型名',markup(row.model)],['能力类型',markup(row.kind)],['上下文',number(row.context)],
    ['多模态',row.vision?'支持图片':'文本'],['推理强度',markup(row.effort||'默认')],['输入单价 / 百万',row.input==null?'未计价':'¥'+row.input],
    ['输出单价 / 百万',row.output==null?'未计价':'¥'+row.output],['部门范围',markup(deptName(row.dept))]]));
  if(tab==='dependencies') return panel('引用对象与探测结果',objectRows(relatedBy('modelId',row.id))+facts([['最后一次检测',time(row.checkedAt)],['结果',badge(row.state)]]));
  return panel('供应商接入',facts([['接口协议',markup(row.protocol)],['Base URL',markup(row.endpoint)],['凭据引用',credentialsLink(row.credentialId)],['连通状态',badge(row.state)],['供给状态',badge(enabled(row))]]));
}
function connectionDetail(row,tab,leaf) {
  if(tab==='actions') return panel('暴露动作及风险',table(['动作','类型','外部护栏'],row.actions.map(([name,type])=>[markup(name),badge(type),type==='读取'?'已授权可用':data.settings.guard.externalWrite?'需要人工确认':'按对象策略执行']),{paginate:false}));
  if(tab==='impact') return panel('引用能力、待办任务',objectRows([...relatedBy('connectionId',row.id),...data.runs.filter(item=>item.connectionId===row.id&&inflight(item)).map(item=>['runs',item])]));
  if(tab==='checks') {
    const selected=row.checks.find((item,index)=>leaf===String(index+1));
    return panel('连通检测记录',table(['检测时间','结果','诊断码'],row.checks.map((item,i)=>[
      `<a href="${markup(detailHref('checks',String(i+1)))}">${time(item.at)}</a>`,badge(item.status),markup(item.code)]),{paginate:false,emptyText:'尚无连通性检测'}))+
      (selected?panel('检查详情',facts([['时间',time(selected.at)],['结果',badge(selected.status)],['诊断码',markup(selected.code)],['调用身份',markup(row.policy)],['凭据引用',credentialsLink(row.credentialId)]])):'');
  }
  return panel('连接参数与执行身份',facts([['连接器类型',markup(row.kind)],['目标地址',markup(row.endpoint)],['超时',number(row.timeout)+' 秒'],
    ['重连次数',number(row.retries)],['执行身份',markup(row.policy)],['凭据引用',credentialsLink(row.credentialId)],['连通状态',badge(row.state)]]));
}
function credentialDetail() {
  const row=get('credentials',route.leaf);
  if(!row) return screen('凭据引用不可用',empty('该引用不存在'),anchor(pagePath('connections','','','',{view:'credentials'}),'返回保险箱'));
  return screen(row.name,panel('凭据与版本元数据',facts([['CredentialRef',markup(row.id)],['用途',markup(row.type)],['状态',badge(row.status)],
    ['轮换版本',number(row.revision)],['更新时间',time(row.updatedAt)]]))+ '<div class="spacer"></div>'+
    panel('引用此凭据的服务',objectRows(['connections','models','employees'].flatMap(page=>records(page).filter(item=>item.credentialId===row.id).map(item=>[page,item]))))+
    '<div class="spacer"></div>'+panel('凭据变更记录',history(row.id)),
  button('credential-rotate','轮换密钥',{id:row.id,main:true}),[[labels.connections,pagePath('connections')],['凭据保险箱',pagePath('connections','','','',{view:'credentials'})]]);
}
function quotaDetail(row) {
  return panel('限额策略与状态',facts([['对象',row.scope==='部门月度'?markup(deptName(row.targetId)):objLink(row.targetId)],['统计周期',markup(row.scope)],['计量单位',row.scope==='AI 员工每日'?'自动接单 / 次':'Token'],
    ['当前用量',number(row.used)],['最高用量',number(row.limit)],['Token 上限',row.tokenLimit?number(row.tokenLimit):'—'],['预警比例',row.threshold+'%'],['超额处置',markup(row.strategy)],['状态',badge(row.status)],['处置时间',time(row.trippedAt)]]));
}
function auditDetail(row,tab) {
  if(tab==='related') return panel('受影响对象',objectRows([row.objectId,...row.related??[]].map(object).filter(Boolean)));
  return panel('审计对象与操作者',facts([['事件标识',markup(row.id)],['对象',object(row.objectId)?objLink(row.objectId):markup(row.name)],['操作类型',markup(row.action)],['操作人',markup(row.actor)],['时间',time(row.at)]]))+
    panel('字段变更',difference(row.before,row.after));
}
const detailPanels = {runs:runDetail,logs:logDetail,workbenches:workbenchDetail,employees:employeeDetail,assistants:assistantDetail,
  assets:assetDetail,members:memberDetail,roles:roleDetail,requests:requestDetail,spaces:spaceDetail,bundles:bundleDetail,models:modelDetail,
  connections:connectionDetail,usage:quotaDetail,audit:auditDetail};
const settingsFields = {
  sso:{provider:'身份提供方',endpoint:'身份端点',client:'应用标识',enabled:'启用企业登录',interval:'同步周期（小时）',credentialId:'CredentialRef',syncedAt:'最近同步'},
  guard:{externalWrite:'生产写操作强制人工确认',memberRemoteMcp:'普通成员可配置外部 MCP',memberCloudKey:'普通成员可配置公有云模型 Key',sharedSpaces:'普通成员可创建共享空间',uploadMb:'单文件上限（MB）',types:'允许扩展名'},
  retention:{sessions:'个人会话留存（天）',runs:'执行日志留存（天）',audit:'审计记录留存（天）',company:'企业简称',archive:'到期归档',personalMb:'个人空间默认配额（MB）'},
};
function settingsSection(key) {
  const title={sso:'企业登录与同步',guard:'全局安全与风控护栏',retention:'数据留存与品牌定制'}[key];
  const settings=data.settings[key];
  if(!settings) return empty('设置分类不存在');
  return panel(title,facts(Object.entries(settingsFields[key]).map(([field,name])=>[name,typeof settings[field]==='boolean'?badge(settings[field]?'已启用':'已关闭'):markup(field==='syncedAt'?time(settings[field]):settings[field])])),
    key==='sso'?button('sync','同步通讯录',{disabled:!settings.enabled}):'');
}

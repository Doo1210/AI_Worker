'use strict';

const groups = [
  ['运行与监管', [['overview','运行总览'],['runs','AI 员工任务监管'],['logs','助理与工作台日志'],['usage','用量计费与配额']]],
  ['业务与能力', [['workbenches','业务工作台'],['employees','AI 员工'],['assistants','组织助理'],['assets','Agent 能力库']]],
  ['组织与空间', [['members','部门与成员'],['roles','角色与权限'],['requests','权限审批'],['spaces','工作空间管理']]],
  ['平台与扩展底座', [['bundles','插件包中心'],['models','模型服务'],['connections','连接器与凭据'],['audit','审计与系统设置']]],
];
const groupOf = Object.fromEntries(groups.flatMap(([group, items]) => items.map(([key]) => [key, group])));
const labels = Object.fromEntries(groups.flatMap(([, items]) => items.map(([key, label]) => [key, label])));
const identities = {
  admin: {name:'系统管理员', actor:'林澄', pages:Object.keys(labels)},
  manager: {name:'部门组织管理员', actor:'周晓', department:'eng', pages:['usage','workbenches','employees','assistants','assets','members','roles','requests','spaces']},
  operator: {name:'运行运营人员', actor:'沈雨', pages:Object.keys(labels).slice(0,8)},
  engineer: {name:'平台运维人员', actor:'许锋', pages:['overview','runs','logs','workbenches','employees','assistants','assets','bundles','models','connections','audit']},
};
let persona = 'admin';
try {
  const storedPersona = sessionStorage.getItem('governance-persona');
  if (Object.hasOwn(identities, storedPersona)) persona = storedPersona;
} catch { /* The console can still run without browser storage. */ }
const departments = {eng:'工程中心', design:'电气设计部', delivery:'交付质量部', sales:'市场商务部', procurement:'招采管理部', ops:'平台运维部'};
const parents = {design:'eng', delivery:'eng', procurement:'sales'};
function inDepartment(id, root) {
  const seen=new Set();
  for(let scope=id;scope&&!seen.has(scope);scope=parents[scope]) {
    if(scope===root) return true;
    seen.add(scope);
  }
  return false;
}
const allowedDept = id => persona!=='manager'||(data.management?.departments??['eng']).some(dept=>inDepartment(id,dept));
const delegated = item => persona!=='manager'||(inScope(item)&&(!data.management?.restricted||data.management.assetIds.includes(item.id)));
const showEmployeeRuns = false;
const canVisit = (page) => (page !== 'runs' || showEmployeeRuns) && identities[persona].pages.includes(page);
const canEdit = (page) => persona === 'admin' || (persona === 'engineer' && ['bundles','models','connections'].includes(page))
  || (persona === 'manager' && ['members','requests','spaces','workbenches','employees','assistants','assets'].includes(page));
const names = ['林澄','周晓','徐冉','陈宁','许锋','沈雨','张恺','李舒','唐珺','方婧','顾阳','宋宁','陆舟','谢蕾','邹扬','朱宁','陶澜','高沐','刘轩','郑云','秦婷','范辰','杜晴','苏明','许航','韩柯','蒋真','郭晨','汪研','卫哲','沈钰','谢旭','金琦','罗玮','卓原','郑川'];
const teamOrder = Object.keys(departments);
const oid = (prefix, index) => `${prefix}-${String(index + 1).padStart(3, '0')}`;
const seededAt = Date.now();
const iso = (hours = 0) => new Date(seededAt - hours * 3600000).toISOString();
const scenarios = [
  ['产线审图','电气图纸评审工作台','电气审图员','图纸交付助理','eng','design','MES 图纸台账'],
  ['招投标','招标研判工作台','招采研判员','投标资料助理','sales','procurement','招采业务台账'],
  ['项目交付','项目履约工作台','交付巡检员','项目交付助理','eng','delivery','项目履约系统'],
  ['供应商准入','供应商协作工作台','供应商核验员','供应商资料助理','sales','procurement','供应商管理系统'],
  ['质量复盘','质量分析工作台','质量归因员','质量报告助理','eng','delivery','质量跟踪系统'],
  ['经营例会','经营跟踪工作台','经营预警员','经营纪要助理','sales','sales','经营指标系统'],
  ['设备维护','设备巡检工作台','设备巡检员','巡检手册助理','eng','design','设备维保系统'],
  ['海外交付','外贸交付工作台','订单跟单员','外贸资料助理','sales','sales','海外订单台账'],
];
const assetKinds = ['技能','工具与 MCP','知识库','工作流服务','业务本体'];
const kindIcons = {workbenches:'工作台', employees:'AI 员工',assistants:'助理', assets:'Agent 能力', spaces:'空间',models:'模型服务',connections:'连接器',bundles:'Bundle'};
const defaultModelIds = {chat:'MOD-001', reason:'MOD-003', evaluation:'MOD-005', embed:'MOD-004'};
const routeRoles = {chat:'主对话模型',reason:'深度推理模型',evaluation:'规则评估模型',embed:'向量嵌入模型'};
const triggerTypes = ['门户交办','消息渠道交办','定时触发','业务事件触发'];

function makeDemo() {
  const members = names.map((name,index) => ({
    id:oid('U',index),name,dept:index === 0 || index === 4 || index === 5 ? 'ops' : index === 1 ? 'eng' : teamOrder[index % teamOrder.length],
    roleId:oid('ROLE',index % 8), title:['平台主管','工程管理员','业务专员','数据运营','平台运维','运行运营'][index%6],
    account:`staff-${1001+index}`, status:index === 24 ? '已停用' : '在职', source:index % 3 === 0 ? '飞书同步' : '本地账号',
    external:index % 4 === 0 ? '待绑定' : '已映射',
  }));
  const connections = scenarios.map(([,, , , , , name],i) => ({
    id:oid('CON',i),name,kind:i === 0 ? '专业桌面软件桥接' : '外部业务系统',
    endpoint:`https://business-${i+1}.example.com/api`, policy:[0,2,3,6].includes(i)?'AI 员工专属身份':'组织共享身份',
    credentialId:oid('CRED',i), state:i===0?'异常':i===3?'待检测':'正常', timeout:15, retries:2,
    actions:[['查询业务记录','读取'],['生成待办','写入'],['回写处理结果','修改']],
    checks:[{at:iso(i+2),status:i===0?'鉴权失败':i===3?'待检测':'检测通过',code:i===0?'AUTH-401':i===3?'尚无结果':'OK'}],
  }));
  connections.push(
    {id:'CON-009',name:'企业消息与事件网关',kind:'企业消息与事件源',endpoint:'https://im.example.com/webhook',policy:'成员本人凭据',credentialId:'CRED-009',state:'正常',timeout:10,retries:1,actions:[['接收已授权事件','读取']],checks:[{at:iso(5),status:'检测通过',code:'OK'}]},
    {id:'CON-010',name:'部门知识检索 MCP',kind:'外部远程 MCP',endpoint:'https://search.example.com/mcp',policy:'组织共享身份',credentialId:'CRED-010',state:'正常',timeout:10,retries:2,actions:[['检索索引','读取']],checks:[{at:iso(9),status:'检测通过',code:'OK'}]},
    {id:'CON-011',name:'工作台上下文桥',kind:'工作台内部连接器',endpoint:'https://bridge.example.com/api',policy:'成员本人凭据',credentialId:'CRED-011',state:'正常',timeout:5,retries:1,actions:[['读取当前业务对象','读取']],checks:[]},
  );
  const credentials = connections.map((item,i) => ({id:item.credentialId,name:`${item.name}访问凭据`, type:item.policy,
    status:i===3?'缺失':i===9?'环境变量回退':'已配置',revision:i===3?0:2+i%3, updatedAt:iso(24+i*11)}));
  const models = [
    ['企业 OpenAI 兼容网关','OpenAI 兼容','enterprise-chat','对话',2,3],
    ['内网 vLLM 集群','vLLM','Qwen3-32B','对话',null,null],
    ['推理服务集群','DeepSeek 官方','deepseek-reasoner','推理',4,10],
    ['研发 Embedding 集群','Ollama','BGE-M3','嵌入',null,null],
    ['轻量评估节点','SGLang','Qwen3-8B','对话',1,2],
    ['高可用备用网关','Anthropic 兼容','enterprise-reasoning','推理',5,12],
  ].map(([name,protocol,model,kind,input,output],i)=>({id:oid('MOD',i),name,protocol,model,kind,input,output, context:i===3?8192:131072, enabled:i!==5, state:i===5?'待检测':'正常', endpoint:`https://model-${i+1}.example.com/v1`, credentialId:oid('MKEY',i), dept:i===2?'eng':'all'}));
  credentials.push(...models.map((item,i)=>({id:item.credentialId,name:`${item.name} API 凭据`,type:'组织模型网关',status:i===5?'缺失':'已配置',revision:i===5?0:2,updatedAt:iso(30+i*5)})));
  const workbenches = [], employees = [], assistants = [], bundles = [], assets = [];
  scenarios.forEach(([solution,workbench,employee,assistant,,dept],i) => {
    const key = {connectionId:oid('CON',i), bundleId:oid('BND',i), dept, modelId:i%3===1?'MOD-002':'MOD-001'};
    const enabled = i !== 3 && i !== 7;
    const ownerId = members.find(member => member.dept===dept && member.status==='在职').id;
    const roleId = oid('ROLE',i);
    const common = {...key, enabled, ownerId, roleIds:i===3?[]:[roleId], memberIds:i===3?[]:[ownerId], assetIds:[oid('AST',i*5),oid('AST',i*5+2)], discovered:i%3!==0};
    workbenches.push({...common,id:oid('WB',i),name:workbench,description:`管理${solution}相关业务流程与智能协作。`,assistantId:oid('ASST',i),employeeId:oid('EMP',i)});
    employees.push({...common,id:oid('EMP',i),name:employee,description:`办理${solution}任务并记录交付回执。`,mode:enabled&&i!==2?(i%2?'Auto':'Observe'):'Off',version:i===3?'':'1.2.0',slots:3,prioritySlots:1,
      publishers:[...new Set([ownerId,'U-001'])],credentialId:oid('EXEC',i),
      revisions:[
        {id:'1.2.0',publishedAt:iso(144+i),ownerId,policy:'执行边界 / 只读检查与写回人工复核',instructions:`读取获授权的${solution}对象，定位异常后提交责任人。`,assetIds:[oid('AST',i*5)],change:'首个稳定版本'},
        {id:'1.3.0',publishedAt:iso(40+i),ownerId,policy:'执行边界 / 增加阈值与写回前二次校验',instructions:`读取获授权的${solution}对象，先核对版本与责任范围，再收集证据并提交责任人。`,assetIds:[oid('AST',i*5),oid('AST',i*5+2)],change:'增加版本校验及证据引用'},
      ]});
    credentials.push({id:oid('EXEC',i),name:`${employee}执行身份`,type:'AI 员工专属身份',status:i===3?'缺失':'已配置',revision:i===3?0:1,updatedAt:iso(25+i*8)});
    assistants.push({...common,id:oid('ASST',i), name:assistant, description:`辅助成员处理${solution}资料。`,instructions:`按${solution}规范结构化整理资料并标明出处。`,version:'1.1.0',embed:i===1,host:i===1?'https://portal.example.com':'', embedConnectionId:i===1?'CON-011':'', mapping:i===1?'recordId → businessId':'', source:'Bundle 预置'});
    bundles.push({id:key.bundleId,name:solution.endsWith('交付')?`${solution}方案包`:`${solution}交付包`,version:i===3?'1.0.0':'1.2.0', available:'1.3.0', state:i===3?'待初始化':'已安装', dept, source:i%2?'内网制品源':'离线交付',
      connectionIds:[key.connectionId], employeeIds:[oid('EMP',i)],workbenchIds:[oid('WB',i)],assistantIds:[oid('ASST',i)],
      assetIds:[oid('AST',i*5),oid('AST',i*5+2)],modules:['工作台界面','业务连接器驱动','岗位能力适配'],
      defaultName:workbench, patch:i===2?'项目履约工作台':null, history:[{at:iso(160+i*9),version:i===3?'1.0.0':'1.2.0',state:'安装登记',source:i%2?'内网制品源':'离线交付'}]});
    assetKinds.forEach((kind,k) => assets.push({
      id:oid('AST',i*5+k), name:`${solution}${['检查规范','业务查询','知识索引','复核流程','对象定义'][k]}`,
      kind, dept, ownerId, source:k===0?'平台内置':k===4?'企业自建':'Bundle 预置', bundleId:key.bundleId,
      policy:k===0?'全员可用':k>=2?'发现页需申请':'指定角色或智能体', enabled:i!==3 || k!==3, ready:i!==3 || k<2,
      roleIds:i===3?[]:[roleId], memberIds:[], description:`在授权范围内提供${solution}${kind}能力。`,
    }));
  });
  const roles = scenarios.map(([solution,,,,,dept],i)=>({id:oid('ROLE',i),name:`${solution}专员`,kind:'业务角色',dept,status:'启用', version:1, grants:[oid('WB',i),oid('EMP',i),oid('ASST',i),oid('AST',i*5)]}));
  const spaces = Array.from({length:16},(_,i)=>{
    const scenario=scenarios[i%8], dept=scenario[5];
    return {id:oid('SP',i),name:`${scenario[0]} · ${i<8?'协作资料':'复盘归档'}`,dept,ownerId:i===11?'U-025':members.find(person=>person.dept===dept).id,
      coowners:[], members:members.filter(person=>person.dept===dept).slice(0,5).map((person,k)=>({id:person.id,permission:k%2?'仅查看':'可编辑'})),
      used:850+((i*2147)%10700),limit:15360,files:47+(i*19)%380, sessions:(i*11)%22,taskCount:(i*5)%13, archived:[9,14].includes(i),updatedAt:iso(i*9+1)};
  });
  const requests = Array.from({length:38},(_,i) => {
    const index=i%8, asset=i%3===0 ? connections[index] : i%3===1 ? workbenches[index] : assets[index*5+2];
    const member=members.filter(person=>person.dept===scenarios[index][5])[i%3];
    return {id:oid('REQ',i),name:`${member.name}申请${asset.name}`,targetId:asset.id, targetType:i%3===0?'connections':i%3===1?'workbenches':'assets',
      memberId:member.id,dept:member.dept,risk:i%3===0?'包含外部写操作':i%3===2?'受限知识':'常规授权',
      purpose:['参与本周交付复核','整理部门合规资料','支持跨部门项目协同'][i%3], status:i<23?'待我审批':i%2?'已通过':'已驳回',
      at:iso(i*3+2), audits:i<23?[]:[{at:iso(i*3),actor:'林澄',note:i%2?'核对职责后通过':'资料缺少岗位证明'}]};
  });
  const statuses=['执行受阻','待人工复核','待补充','执行中','排队中','已完成','已完成','已完成','执行失败','已完成','已完成'];
  const runs = Array.from({length:82},(_,i)=>{
    const index=i%8, worker=employees[index], status=statuses[i%statuses.length];
    const objectId=`${['ENG','RFQ','PRO','SUP','QA','OPS','EQ','EXP'][index]}-${2020+i}`;
    const at=iso(2+i*7), isDone=status==='已完成', fail=status==='执行受阻'||status==='执行失败';
    const attempts = status==='排队中'?[]:Array.from({length:i%6===0?2:1},(_,k)=>({
      id:`ATT-${i+1}-${k+1}`,name:k?'重试连接检查':'业务资料校验',at:iso(i*7+1.5-k*.12),
      status:fail?'失败':status==='执行中'?'进行中':'成功',version:i<12?'1.2.0':'1.1.0',code:fail?'DEP-401':'—',
      connectionId:worker.connectionId,elapsed:650+(i+k)*122, operation:'read',
    }));
    return {id:oid('TASK',i),name:`${scenarios[index][0]} · ${['资料核对','异常检查','结果复核','交付校验'][Math.floor(i/8)%4]}`,
      employeeId:worker.id,dept:worker.dept,status,trigger:triggerTypes[i%4],actorId:worker.ownerId,at,objectId,version:i<12?'1.2.0':'1.1.0',
      connectionId:worker.connectionId, policyVersion:i<12?'policy-1.2':'policy-1.1', authorized:'限本任务对象 · 读取资料 · 写回前人工复核',
      blocker:fail?'等待业务连接恢复':status==='待人工复核'?'等待责任人复核':status==='待补充'?'等待补齐业务对象版本':status==='排队中'?'等待执行槽位':'—',
      attempts,receipts:isDone?[{id:`RCPT-${i+1}-1`,type:'消息通知',status:'已送达',at:iso(i*7+.2)},{id:`RCPT-${i+1}-2`,type:'业务写回',status:i%5===0?'无需写回':'已接收',at:iso(i*7+.1)}]:[],
      elapsed:status==='排队中'?0:54+i*17, auto:isDone && i%3!==0,
    };
  });
  const logs = Array.from({length:246},(_,i)=>{
    const category=i%11===0?'工作台访问':i%5===0?'外部内嵌侧栏':i%3===0?'业务工作台':'门户对话';
    const workbenchEntry=category==='业务工作台'||category==='工作台访问';
    const index=i%8, member=members.filter(person=>person.dept===scenarios[index][5])[i%3];
    const status=category==='工作台访问'?'成功':i%23===0?'护栏拦截':i%12===0?'失败':'成功';
    const model=models[i%5], modelCall=status!=='护栏拦截' && category!=='工作台访问';
    const input=modelCall?770+i*17:0, output=modelCall&&status==='成功'?192+i*4:0;
    return {id:oid('RUN',i),name:`${workbenchEntry?workbenches[index].name:assistants[index].name}`,entry:category,dept:member.dept,
      memberId:member.id, targetId:workbenchEntry?workbenches[index].id:assistants[index].id,
      modelId:modelCall?model.id:'', status,at:iso(i*2.1+0.3),elapsed:420+i*19, input, output, cached:input && i%3===0?Math.floor(input/3):0,
      cost:!modelCall || model.input===null?null:(input*model.input+output*model.output)/1000000,
      connectionId:connections[index].id, version:'1.1.0', code:status==='护栏拦截'?'GUARD-EXT-WRITE':status==='失败'?'PROVIDER-TIMEOUT':'OK',
      calls:i%7===0?0:1+i%4, operation:!modelCall&&status==='成功'?'访问或读取元数据':'执行请求',
    };
  });
  runs.filter(run=>run.attempts.length>0).forEach((run,i)=>{
    const worker=employees.find(item=>item.id===run.employeeId);
    const model=models.find(item=>item.id===worker.modelId);
    const input=1250+i*42, output=run.status==='执行失败'?0:280+i*8;
    logs.push({id:'METER-'+run.id,name:worker.name,entry:'AI 员工任务',dept:run.dept,memberId:run.actorId,
      targetId:worker.id,modelId:model.id,status:run.status==='执行失败'?'失败':'成功',at:run.at,elapsed:1330+i*35,
      input, output,cached:i%3===0?Math.floor(input/4):0,cost:model.input===null?null:(input*model.input+output*model.output)/1000000,
      connectionId:run.connectionId,version:run.version,code:run.status==='执行失败'?'PROVIDER-TIMEOUT':'OK',calls:run.attempts.length,
      operation:'执行请求', taskId:run.id});
  });
  logs.sort((a,b)=>Date.parse(b.at)-Date.parse(a.at));
  const quotas=[
    {id:'Q-001', name:'工程中心月度额度',scope:'部门月度',targetId:'eng',dept:'eng',limit:8000000,used:5300000,threshold:80,strategy:'告警',status:'正常'},
    {id:'Q-002', name:'招采管理部月度额度',scope:'部门月度',targetId:'procurement',dept:'procurement',limit:4000000,used:3350300,threshold:80,strategy:'限制高成本模型',status:'预警'},
    {id:'Q-003', name:'招采研判员每日接单',scope:'AI 员工每日',targetId:'EMP-002',dept:'procurement',limit:60,used:58,threshold:80,tokenLimit:120000,strategy:'暂停主动接单',status:'预警'},
    {id:'Q-004', name:'交付巡检员每日接单',scope:'AI 员工每日',targetId:'EMP-003',dept:'delivery',limit:45,used:45,threshold:80,tokenLimit:150000,strategy:'暂停主动接单',status:'已熔断'},
    {id:'Q-005', name:'张恺个人月度额度',scope:'成员月度',targetId:'U-007',dept:members[6].dept,limit:850000,used:550000,threshold:85,strategy:'暂停调用',status:'正常'},
  ];
  const audit = Array.from({length:32},(_,i)=>{
    const p=['bundles','employees','connections','requests','roles','spaces','models','members'][i%8];
    const list={bundles,employees,connections,requests,roles,spaces,models,members}[p], item=list[(Math.floor(i/8))%list.length];
    return {id:oid('EVT',i),name:item.name,objectId:item.id,page:p,dept:item.dept,action:['安装 Bundle','审核正式版本','检测连接','审核申请','同步角色授权','调整存储上限','更新模型路由','同步组织通讯录'][i%8],
      actor:names[i%6],at:iso(i*6+2),before:{状态:'待变更'},after:{状态:'已记录',对象标识:item.id}};
  });
  return {departments:{...departments},parents:{...parents},management:{departments:['eng'],assetIds:[],restricted:false},workbenches,employees,assistants,assets,members,roles,requests,spaces,bundles,models,connections,credentials,audit,runs,logs,quotas,
    routing:{...defaultModelIds},settings:{
      sso:{provider:'OIDC',endpoint:'https://identity.example.com',client:'governance-console',enabled:false,interval:24},
      guard:{externalWrite:true,memberRemoteMcp:false,memberCloudKey:false,sharedSpaces:true, uploadMb:25,types:'pdf, docx, xlsx, png'},
      retention:{sessions:180,runs:365,audit:730,company:'启衡制造集团',archive:true, personalMb:1024},
    }};
}
const stateKey='enterprise-governance-demo-v3';
let data;
try {
  const saved = JSON.parse(localStorage.getItem(stateKey) || 'null');
  data = saved && Array.isArray(saved.bundles) && saved.settings ? saved : makeDemo();
} catch { data = makeDemo(); }
Object.assign(departments,data.departments??{});
if(data.departments) for(const id of Object.keys(departments)) if(!(id in data.departments)) delete departments[id];
if(data.parents) {for(const id of Object.keys(parents)) delete parents[id]; Object.assign(parents,data.parents);}
function persist() {
  try { data.departments={...departments}; data.parents={...parents}; localStorage.setItem(stateKey, JSON.stringify(data)); return true; } catch { return false; }
}
persist();

const records=(page)=>data[page]??[];
const get=(page,id)=>records(page).find(item=>item.id===id);
const object=(id)=>['workbenches','employees','assistants','assets','members','spaces','connections','models','bundles','runs','logs','requests','roles'].map(page=>[page,get(page,id)]).find(([,item])=>item);
const display=(page,id)=>get(page,id)?.name??'—';
const timestamp=()=>new Date().toISOString();
const freshId=(prefix)=>prefix+'-'+(globalThis.crypto?.randomUUID?.().slice(0,8)??Date.now().toString(36));
const isCurrent = item => item?.status==='在职';
const memberRoleIds = item => item?.roleIds ?? (item?.roleId ? [item.roleId] : []);
const activeRolesFor = member => memberRoleIds(member).map(id=>get('roles',id)).filter(role=>role?.status==='启用');
const hasApprovedGrant = (memberId, targetId) => data.requests.some(req=>req.memberId===memberId&&req.targetId===targetId&&req.status==='已通过'&&(!req.expiry||Date.parse(req.expiry)>Date.now()));
function grantSources(member, item) {
  if(!isCurrent(member)) return [];
  return [
    ...(item.memberIds?.includes(member.id)?['直接分配']:[]),
    ...activeRolesFor(member).filter(role=>role.grants.includes(item.id)||item.roleIds?.includes(role.id)).map(role=>'角色 · '+role.name),
    ...(hasApprovedGrant(member.id,item.id)?['审批授权']:[]),
  ];
}
const inScope = (item) => allowedDept(item?.dept);
function auditChange(page,item,action,before,after,related=[]) {
  data.audit.unshift({id:freshId('EVT'),name:item.name,objectId:item.id,page,dept:item.dept,actor:identities[persona].actor,action,before,after,related,at:timestamp()});
}
function readiness(item) {
  const provider = get('models',item.modelId);
  const connector = get('connections',item.connectionId);
  const owner = get('members',item.ownerId);
  const bundle = get('bundles',item.bundleId);
  const checks = [];
  if ('modelId' in item) checks.push({label:provider?.name??'绑定模型',ok:provider?.enabled&&provider.state==='正常',page:'models',id:provider?.id});
  if ('connectionId' in item && (item.connectionId || !item.id.startsWith('ASST'))) checks.push({label:connector?.name??'绑定连接器',ok:connector?.state==='正常'&&get('credentials',connector.credentialId)?.status!=='缺失',page:'connections',id:connector?.id});
  if ('ownerId' in item) checks.push({label:owner?.name??'指派业务责任人',ok:!!owner&&isCurrent(owner),page:'members',id:owner?.id});
  if (item.id.startsWith('EMP')) checks.push({label:'组织执行身份',ok:!!get('credentials',item.credentialId)&&get('credentials',item.credentialId).status==='已配置'&&get('credentials',item.credentialId).type==='AI 员工专属身份', page:'connections',id:connector?.id});
  if (bundle) checks.push({label:'Bundle 已初始化',ok:(bundle.state==='已安装'||!!bundle.upgradePending),page:'bundles',id:bundle.id});
  return checks;
}
const relatedBy = (prop,id) => ['workbenches','employees','assistants','assets'].flatMap(page=>records(page).filter(item=>Array.isArray(item[prop])?item[prop].includes(id):item[prop]===id).map(item=>[page,item]));
const inflight = (run) => !['已完成','执行失败'].includes(run.status);

function seedPendingApprovals() {
  if (data.pendingApprovalSamplesVersion === 1) return;
  const examples = [
    ['workbenches','WB-001','design','复核南区产线交付图纸，按图纸编号登记设计变更。'],
    ['workbenches','WB-003','delivery','核对项目验收的最新里程碑与交付材料。'],
    ['assets','AST-003','design','查阅审图规范与现场接线校核条目。'],
    ['assets','AST-013','delivery','整理交付验收清单，核对标准化交接材料。'],
    ['assets','AST-023','delivery','复盘本月质量异常，核对批次记录和复核结果。'],
    ['assets','AST-008','procurement','整理本周招标资料的资格条款和跟进事项。'],
    ['connections','CON-002','procurement','查询招采单号和当前立项进度。'],
    ['connections','CON-009','eng','订阅工程项目待办和复核提醒。'],
  ];
  const submittedAt = Date.now();
  const requests = examples.flatMap(([targetType,targetId,dept,purpose], index) => {
    const target=get(targetType,targetId);
    if (!target || (targetType==='connections' ? target.state!=='正常' : !target.enabled || target.ready===false)) return [];
    const applicant=data.members.find(member=>isCurrent(member)&&inDepartment(member.dept,dept)&&!grantSources(member,target).length
      && !data.requests.some(request=>request.memberId===member.id&&request.targetId===targetId));
    if (!applicant) return [];
    return [{
      id:`REQ-QUEUE-${String(index+1).padStart(2,'0')}`, name:`${applicant.name}申请${target.name}`,
      targetId,targetType,memberId:applicant.id,dept:applicant.dept,purpose,status:'待我审批',audits:[],
      risk:targetType==='connections'&&target.actions.some(([,type])=>type!=='读取') ? '包含外部写操作' : targetType==='assets' ? '受限知识' : '常规授权',
      at:new Date(submittedAt-(index+1)*9*60000).toISOString(),
    }];
  });
  data.requests.unshift(...requests);
  data.pendingApprovalSamplesVersion=1;
  persist();
}
seedPendingApprovals();

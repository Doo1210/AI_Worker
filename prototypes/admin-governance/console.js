'use strict';

const content = document.querySelector('#content');
const sidebar = document.querySelector('#sidebar');
const account = document.querySelector('#account');
const menuToggle = document.querySelector('#menu-toggle');
const menuScrim = document.querySelector('.menu-scrim');
const drawer = document.querySelector('#drawer');
const drawerContent = document.querySelector('#drawer-content');
let route;
let checked = new Set();

const markup = value => String(value ?? '—').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const fmt = new Intl.NumberFormat('zh-CN');
const dateTime = new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const time = value => value ? dateTime.format(new Date(value)) : '—';
const number = value => fmt.format(value || 0);
const money = value => value == null ? '未计价' : '¥'+value.toFixed(4);
const compact = (title,sub) => `${title}${sub ? `<small class="cell-sub">${markup(sub)}</small>` : ''}`;
const panel = (title, body, actions='') => `<section class="panel"><div class="panel-header"><h2>${markup(title)}</h2>${actions}</div>${body}</section>`;
const empty = text => `<div class="empty">${markup(text)}</div>`;
const facts = rows => `<dl class="facts">${rows.map(([name,value])=>`<div><dt>${markup(name)}</dt><dd>${value ?? '—'}</dd></div>`).join('')}</dl>`;
const metric = (label,value,to,small='') => `<${to?'a':'div'} class="panel metric"${to?` href="${markup(to)}"`:''}><span>${markup(label)}</span><strong>${markup(value)}</strong>${small?`<small>${markup(small)}</small>`:''}</${to?'a':'div'}>`;
const tone = text => /受阻|失败|异常|熔断|缺失|驳回|拦截/.test(text)?'bad':/检测|待|预警|停用|归档/.test(text)?'warn':/成功|正常|通过|完成|启用|在职|已安装|已配置|已送达|已接收/.test(text)?'good':'info';
const badge = text => `<span class="badge ${tone(text)}">${markup(text)}</span>`;
const cellName = (page,row) => compact(link(page,row.id,row.name),row.id);
const deptName = id => departments[id]??'全组织';
const memberName = id => display('members',id);
const enabled = item => item.enabled?'已启用':'已停用';
const configMain = (title,sub) => compact(markup(title),sub);
const now = () => Date.now();
const periodHours = {day:24,week:168,month:720};
const periodOptions = [['day','近 24 小时'],['week','近 7 天'],['month','近 30 天']];
const departmentOptions = () => Object.entries(departments).filter(([id])=>allowedDept(id));
function pagePath(page,id='',tab='',leaf='',query={}) {
  const path=[page,id,tab,leaf].filter(Boolean).map(encodeURIComponent).join('/');
  const params=new URLSearchParams(Object.entries(query).filter(([,value])=>value!==undefined&&value!==null&&value!=='')).toString();
  return '#/'+path+(params?'?'+params:'');
}
const link = (page,id,name,tab='',leaf='') => canVisit(page) && (!id || !get(page,id) || inScope(get(page,id)))
  ? `<a href="${markup(pagePath(page,id,tab,leaf,route?.page===page&&(!route.id||route.id===id)?route.query:{}))}">${markup(name)}</a>` : markup(name);
const objLink = id => {const found=object(id); return found?link(found[0],id,found[1].name):markup(id);};
const button = (action,label,{id='',extra='',main=false,danger=false,disabled=false}={}) =>
  `<button type="button" class="button${main?' primary':''}${danger?' danger':''}" data-action="${action}" data-id="${markup(id)}" data-extra="${markup(extra)}"${disabled?' disabled':''}>${markup(label)}</button>`;
const anchor = (url,label,main=false) => `<a class="button${main?' primary':''}" href="${markup(url)}">${markup(label)}</a>`;

function parseRoute() {
  const [path,params] = location.hash.replace(/^#\/?/,'').split('?');
  try {
    const [page,id,tab,leaf] = path.split('/').map(decodeURIComponent);
    return {page:page||'overview', id, tab, leaf, query:Object.fromEntries(new URLSearchParams(params))};
  } catch { return {page:'overview',query:{}}; }
}
const pageWith = change => pagePath(route.page,route.id,route.tab,route.leaf,{...route.query,...change});
const currentTab = (fallback) => route.query.view || fallback;
function tabMenu(items,active,to) {
  return `<nav class="tabs" aria-label="内容分组">${items.map(([id,name])=>`<a href="${markup(to(id))}"${id===active?' aria-current="page"':''}>${markup(name)}</a>`).join('')}</nav>`;
}
const listTabs = (items,fallback) => tabMenu(items,currentTab(fallback),id=>pageWith({view:id,q:null,status:null,kind:null,page:null}));
const detailTabs = (items,active) => tabMenu(items,active,id=>pagePath(route.page,route.id,id,'',route.query));
function breadcrumb(title, crumbs = []) {
  const lineage = [[groupOf[route.page],pagePath(route.page)],...crumbs];
  return `<nav class="breadcrumb" aria-label="当前位置">${lineage.map(([name,url])=>
    `${url?`<a href="${markup(url)}">${markup(name)}</a>`:`<span>${markup(name)}</span>`}<span class="crumb-separator" aria-hidden="true">${uiIcon('chevron')}</span>`
  ).join('')}<span aria-current="page">${markup(title)}</span></nav>`;
}
function screen(title, body, actions='', crumbs=[]) {
  return `${breadcrumb(title,crumbs)}<div class="page-header"><h1 tabindex="-1">${markup(title)}</h1>${actions?`<div class="actions">${actions}</div>`:''}</div>${body}`;
}
const optionList = (values, selected) => values.map(option => {
  const [value,label]=Array.isArray(option)?option:[option,option];
  return `<option value="${markup(value)}"${(Array.isArray(selected)?selected.includes(value):value===selected)?' selected':''}>${markup(label)}</option>`;
}).join('');
const filterSelect = (key,name,options,defaultValue='') => `<label><span class="sr-only">${markup(name)}</span><select name="${key}" aria-label="${markup(name)}">${optionList([...(defaultValue?[]:[['',name]]),...options],route.query[key]||defaultValue)}</select></label>`;
const selectField = (name,label,options,value='',{optional=false,multiple=false,full=false}={}) =>
  `<label${full?' class="full"':''}>${markup(label)}<select name="${name}"${multiple?' multiple':''}${!optional&&!multiple?' required':''}>${optionList([...(optional&&!multiple?[['','请选择']]:[]),...options],value)}</select></label>`;
const textField = (name,label,value='',opts={}) =>
  `<label${opts.full?' class="full"':''}>${markup(label)}<input name="${name}" type="${opts.type||'text'}" value="${markup(value)}"${opts.required?' required':''}${opts.min!==undefined?` min="${opts.min}"`:''}${opts.max!==undefined?` max="${opts.max}"`:''}${opts.type==='password'?' autocomplete="new-password"':''}${opts.accept?` accept="${markup(opts.accept)}"`:''}></label>`;
const checkField = (name,label,value) => `<label>${markup(label)}<input name="${name}" type="checkbox"${value?' checked':''}></label>`;
const textArea = (name,label,value='',required=false) => `<label class="full">${markup(label)}<textarea name="${name}" rows="3" maxlength="500"${required?' required':''}>${markup(value)}</textarea></label>`;

function filterBar(filters=[], search='搜索名称或编号', actions='') {
  const reset=pagePath(route.page,undefined,undefined,undefined,{view:route.query.view});
  return `<form data-filter class="toolbar">${search?`<label class="search-field"><span>搜索</span><span class="search-input">${uiIcon('search')}<input type="search" name="q" aria-label="${markup(search)}" placeholder="${markup(search)}" value="${markup(route.query.q||'')}"></span></label>`:''}
    <div class="filter-controls">${filters.join('')}
      <button class="button filter-button" type="submit">${uiIcon('filter')}筛选</button><a class="text-action" href="${markup(reset)}">清空筛选</a>
    </div>${actions?`<div class="filter-actions">${actions}</div>`:''}</form>`;
}
const fromQuery = (key) => route.query[key]||'';
const matches = (...fields) => !fromQuery('q') || fields.some(value=>String(value??'').toLowerCase().includes(fromQuery('q').trim().toLowerCase()));
const equal = (field,value) => !fromQuery(field)||fromQuery(field)===value;
const dateMatches = (at, fallback='') => {
  const hours=periodHours[fromQuery('period')||fallback];
  return !hours || (Date.parse(at)>now()-hours*3600000 && Date.parse(at)<=now());
};
const targetOptions = page => records(page).filter(inScope).map(item=>[item.id,item.name]);
const objectRows = (items,emptyText='暂无关联对象') => items.length ? items.map(([page,item])=>
  `<div class="row-between divided"><div>${cellName(page,item)}</div>${badge(item.status||item.state||('enabled' in item?enabled(item):kindIcons[page]||labels[page]))}</div>`).join('') : empty(emptyText);
const idsRows = (page,ids,text) => objectRows(ids.map(id=>[page,get(page,id)]).filter(([,item])=>item&&inScope(item)),text);
const optionsFilter = (key,label,page) => filterSelect(key,label,targetOptions(page));
const deptFilter = () => filterSelect('department','全部可见部门',departmentOptions());
const statusFilter = values => filterSelect('status','全部状态',values);

const numericHeaders = new Set(['模型请求','输入 Token','输出 Token','缓存命中','估算费用','未计价请求','Token 输入 / 输出','授权成员','关联成员','引用数','执行槽位','累计耗时','耗时','查看 / 编辑','关联会话 / 任务','用量 / 上限','预警阈值','参考单价（每百万 Token）']);
function table(headers,rows,{paginate=true,selectable=false,emptyText='没有符合条件的记录'}={}) {
  const pageSize=20, pages=Math.max(1,Math.ceil(rows.length/pageSize));
  const ix=paginate?Math.max(1,Math.min(pages,Math.floor(Number(fromQuery('page')))||1)):1;
  const part=paginate?rows.slice((ix-1)*pageSize,ix*pageSize):rows;
  const checks=selectable?'<th class="check-cell" scope="col"><input type="checkbox" data-select-all aria-label="选择当前页"></th>':'';
  const numberClass = header => numericHeaders.has(header)?' class="number-cell"':'';
  return `<div class="panel table-panel">${!part.length?empty(emptyText):`<div class="table-scroll"${headers.length>3?' tabindex="0" role="region" aria-label="数据表格"':''}><table><thead><tr>${checks}${headers.map(name=>`<th scope="col"${numberClass(name)}>${markup(name)}</th>`).join('')}</tr></thead><tbody>${part.map(row=>{
    const id=selectable?row[0]:undefined;
    const cells=selectable?row.slice(1):row;
    return `<tr>${selectable?`<td class="check-cell"><input type="checkbox" data-check="${markup(id)}" aria-label="选择 ${markup(id)}"${checked.has(id)?' checked':''}></td>`:''}${cells.map((value,i)=>`<td${numberClass(headers[i])}>${value}</td>`).join('')}</tr>`;
  }).join('')}</tbody></table></div>`}
  ${paginate?`<div class="table-footer"><span>共 ${rows.length} 条${rows.length?` · 第 ${ix} / ${pages} 页`:''}</span><div class="actions">${ix>1?anchor(pageWith({page:ix-1}),'上一页'):''}${ix<pages?anchor(pageWith({page:ix+1}),'下一页'):''}</div></div>`:''}</div>`;
}
function auditRows(items) {
  return table(['对象','操作','操作人','时间','变更'],items.map(item=>[configMain(item.name,item.objectId),markup(item.action),markup(item.actor),time(item.at),link('audit',item.id,'查看变更','diff')]));
}
const history = (id) => auditRows(data.audit.filter(item=>item.objectId===id||item.related?.includes(id)));
const detailHistory = (row) => panel('对象变更记录',history(row.id));
function displayChecks(row) {
  return `<div class="actions">${readiness(row).map(item=>`<span class="badge ${item.ok?'good':'warn'}">${item.ok?'✓':'需处理'} ${!item.ok&&item.id?link(item.page,item.id,item.label):markup(item.label)}</span>`).join('')}</div>`;
}
const businessName = page => ({workbenches:'工作台',employees:'AI 员工',assistants:'组织助理',assets:'能力'})[page];
function effectiveMembers(row) {
  return data.members.filter(person=>inScope(person)&&grantSources(person,row).length>0);
}
const listBack = () => pagePath(route.page,undefined,undefined,undefined,route.page==='usage'?{...route.query,view:'quota'}:route.page==='requests'&&get('requests',route.id)?.status!=='待我审批'?{...route.query,view:'reviewed'}:route.query);
const listScope = items => items.filter(item=>inScope(item) && (fromQuery('children')==='yes'&&fromQuery('department')?inDepartment(item.dept,fromQuery('department')):equal('department',item.dept)));

const listSpecs = {
  runs: {
    headers:['任务','执行员工 / 版本','触发来源 / 发起人','状态与卡点','累计耗时','创建'],
    filters:()=>[filterSelect('period','全部时间',periodOptions),deptFilter(),optionsFilter('employee','全部 AI 员工','employees'),
      filterSelect('kind','全部触发类型',triggerTypes),statusFilter([...new Set(data.runs.map(item=>item.status)),['backlog','全部待人工或受阻']]),optionsFilter('connection','全部连接器','connections')],
    match:item=>dateMatches(item.at)&&equal('employee',item.employeeId)&&equal('kind',item.trigger)&&(fromQuery('status')==='backlog'?['待人工复核','待补充','执行受阻'].includes(item.status):equal('status',item.status))&&equal('connection',item.connectionId)&&matches(item.id,item.objectId,item.name,display('employees',item.employeeId)),
    row:item=>[compact(link('runs',item.id,item.name),`${item.id} · ${item.objectId}`),configMain(display('employees',item.employeeId),item.version),configMain(item.trigger,memberName(item.actorId)),
      compact(badge(item.status),item.blocker==='—'?'':item.blocker),item.elapsed?`${item.elapsed} 秒`:'—',time(item.at)],
  },
  logs: {
    headers:['请求 / 能力','成员 / 部门','入口','模型 / 工具数','Token 输入 / 输出','耗时','结果','时间'],
    filters:()=>[filterSelect('period','全部时间',periodOptions),deptFilter(),filterSelect('kind','全部入口',[['assistant','全部助理入口'],'门户对话','工作台访问','业务工作台','外部内嵌侧栏','AI 员工任务']),
      statusFilter(['成功','失败','护栏拦截']),optionsFilter('model','全部模型','models'),
      filterSelect('target','全部能力',['workbenches','assistants','employees'].flatMap(targetOptions))],
    match:item=>dateMatches(item.at)&&equal('status',item.status)&&(fromQuery('kind')==='assistant'?['门户对话','外部内嵌侧栏'].includes(item.entry):equal('kind',item.entry))&&equal('model',item.modelId)&&equal('target',item.targetId)&&(!fromQuery('meter')||!!item.modelId)&&(!fromQuery('audience')||item.entry!=='AI 员工任务')&&matches(item.name,item.id,memberName(item.memberId)),
    row:item=>[cellName('logs',item),configMain(memberName(item.memberId),deptName(item.dept)),markup(item.entry),
      configMain(display('models',item.modelId),`${item.calls} 次工具调用`),`${number(item.input)} / ${number(item.output)}`,`${item.elapsed} ms`,badge(item.status),time(item.at)],
  },
  workbenches: {
    headers:['工作台','Bundle / 版本','业务责任人','就绪检查','授权成员','状态'],
    row:item=>[cellName('workbenches',item),compact(objLink(item.bundleId),get('bundles',item.bundleId)?.version),markup(memberName(item.ownerId)),displayChecks(item),number(effectiveMembers(item).length),badge(enabled(item))],
  },
  employees: {
    headers:['AI 员工','接单模式','正式版本','业务责任人','执行槽位','就绪检查'],
    filters:()=>[deptFilter(),filterSelect('kind','全部接单模式',['Off','Observe','Auto'])],
    match:item=>equal('kind',item.mode)&&matches(item.name,item.id,memberName(item.ownerId)),
    row:item=>[cellName('employees',item),badge(item.mode),configMain(item.version||'待启用',item.revisions.at(-1)?.id !== item.version?'有新版待审核':''),markup(memberName(item.ownerId)),`${item.slots} 自动 / ${item.prioritySlots} 人工`,displayChecks(item)],
  },
  assistants: {
    headers:['组织助理','来源','默认模型','嵌入侧栏','授权成员','就绪检查'],
    row:item=>[cellName('assistants',item),markup(item.source),objLink(item.modelId),badge(item.embed?'已启用':'已关闭'),number(effectiveMembers(item).length),displayChecks(item)],
  },
  assets: {
    headers:['能力 / 调用标识','来源','维护负责人','开放策略','引用数','状态'],
    filters:()=>[deptFilter(),filterSelect('source','全部来源',['平台内置','Bundle 预置','企业自建']),filterSelect('policy','全部开放策略',['全员可用','发现页需申请','指定角色或智能体']),statusFilter(['已启用','已停用','待就绪'])],
    match:item=>item.kind===currentTab(assetKinds[0])&&equal('source',item.source)&&equal('policy',item.policy)&&equal('status',!item.enabled?'已停用':item.ready?'已启用':'待就绪')&&matches(item.name,item.id),
    row:item=>[cellName('assets',item),configMain(item.source,deptName(item.dept)),markup(memberName(item.ownerId)),markup(item.policy),
      link('assets',item.id,String(relatedBy('assetIds',item.id).length),'references'),badge(!item.enabled?'已停用':item.ready?'已启用':'待就绪')],
  },
  members: {
    headers:['成员 / 工号','部门','岗位','业务角色','身份映射','状态'],
    filters:()=>[deptFilter(),filterSelect('children','部门树范围',[['yes','包含下级部门'],['no','仅看直属成员']],'no'),optionsFilter('role','全部业务角色','roles'),statusFilter(['在职','已停用'])],
    match:item=>(!fromQuery('role')||memberRoleIds(item).includes(fromQuery('role')))&&equal('status',item.status)&&matches(item.name,item.id,item.account,item.title),
    row:item=>[compact(link('members',item.id,item.name),`${item.id} · ${item.account}`),markup(deptName(item.dept)),markup(item.title),
      memberRoleIds(item).map(id=>link('roles',id,display('roles',id))).join('、')||'—',configMain(item.external,item.source),badge(item.status)],
  },
  roles: {
    headers:['角色','适用范围','能力授权','关联成员','状态','配置版本'],
    match:item=>matches(item.name,item.id),
    row:item=>[cellName('roles',item),markup(deptName(item.dept)),number(item.grants.length),number(data.members.filter(person=>memberRoleIds(person).includes(item.id)).length),badge(item.status),markup('v'+item.version)],
  },
  requests: {
    headers:['申请 / 资产','申请人 / 部门','风险','申请用途','提交时间','状态'],
    filters:()=>[deptFilter(),filterSelect('kind','全部资产类型',[['workbenches','工作台'],['assets','Agent 能力'],['connections','连接器']])],
    match:item=>(currentTab('pending')==='pending'?item.status==='待我审批':item.status!=='待我审批')&&equal('kind',item.targetType)&&matches(item.name,item.id,memberName(item.memberId)),
    row:item=>[cellName('requests',item),configMain(memberName(item.memberId),deptName(item.dept)),badge(item.risk),markup(item.purpose),time(item.at),badge(item.status)],
  },
  spaces: {
    headers:['共享空间','主管理员','查看 / 编辑','文件 / 容量','关联会话 / 任务','最近活跃','状态'],
    filters:()=>[deptFilter(),statusFilter(['待交接','已归档只读','正常'])],
    match:item=>matches(item.name,item.id,memberName(item.ownerId))&&equal('status',spaceState(item)),
    row:item=>[cellName('spaces',item),markup(memberName(item.ownerId)),`${item.members.filter(x=>x.permission==='仅查看').length} / ${item.members.filter(x=>x.permission==='可编辑').length}`,
      configMain(`${item.files} 个文件`,`${number(item.used)} / ${number(item.limit)} MB`),`${item.sessions} / ${item.taskCount}`,time(item.updatedAt),badge(spaceState(item))],
  },
  bundles: {
    headers:['Bundle','来源','生效版本','关联模块与实例','状态','升级'],
    filters:()=>[statusFilter(['已安装','待初始化','已停用'])],
    match:item=>equal('status',item.state)&&matches(item.name,item.id),
    row:item=>[cellName('bundles',item),markup(item.source),markup(item.version),`${item.modules.length} 个模块 / ${item.workbenchIds.length+item.assistantIds.length+item.employeeIds.length+item.assetIds.length} 个实例`,
      badge(item.state),item.available!==item.version?link('bundles',item.id,'查看升级','versions',item.available):'已是最新'],
  },
  models: {
    headers:['供应商','协议','模型 / 类型','允许部门','参考单价（每百万 Token）','状态'],
    filters:()=>[filterSelect('kind','全部模型类型',['对话','推理','嵌入']),statusFilter(['正常','待检测','异常','已停用'])],
    match:item=>equal('kind',item.kind)&&equal('status',item.enabled?item.state:'已停用')&&matches(item.name,item.id,item.model,item.protocol),
    row:item=>[cellName('models',item),markup(item.protocol),configMain(item.model,item.kind),markup(deptName(item.dept)),item.input==null?'未计价':`¥${item.input} / ¥${item.output}`,badge(item.enabled?item.state:'已停用')],
  },
  connections: {
    headers:['连接器','分类','调用身份','风险动作','最近检测','状态'],
    filters:()=>[filterSelect('kind','全部连接类型',[...new Set(data.connections.map(item=>item.kind))]),statusFilter(['正常','待检测','异常','已停用'])],
    match:item=>equal('kind',item.kind)&&equal('status',item.state)&&matches(item.name,item.id,item.endpoint),
    row:item=>[cellName('connections',item),markup(item.kind),markup(item.policy),badge(item.actions.some(([,type])=>type!=='读取')?'包含外部写操作':'只读'),
      time(item.checks[0]?.at),badge(item.state)],
  },
};
const spaceState = row => !isCurrent(get('members',row.ownerId)??{})?'待交接':row.archived?'已归档只读':'正常';
const periodFiltered = (items,hours) => items.filter(item=>listScope([item]).length && dateMatches(item.at,hours));
const runsInScope = () => listScope(data.runs).filter(listSpecs.runs.match);
const visibleRequests = () => data.requests.filter(item=>inScope(item)&&(persona!=='manager'||item.targetType!=='connections'&&delegated(get(item.targetType,item.targetId))));

function standardList(page) {
  const spec=listSpecs[page];
  const current=page==='requests'?visibleRequests():records(page);
  const rows=listScope(current).filter(spec.match??(item=>matches(item.name,item.id)&&equal('status',enabled(item))));
  const approvalSelection=page==='requests'&&currentTab('pending')==='pending';
  const memberSelection=page==='members'&&canEdit('members');
  const selectable=approvalSelection||memberSelection;
  const batch=approvalSelection?button('bulk-review',`批量通过 (${checked.size})`,{main:true,disabled:!checked.size}):
    memberSelection?button('member-bulk',`批量管理 (${checked.size})`,{disabled:!checked.size}):'';
  return `${filterBar(spec.filters?.()??[deptFilter(),statusFilter(['已启用','已停用'])],page==='runs'?'搜索任务编号、标题或业务单据':page==='logs'?'搜索流水号、成员或能力':undefined,batch)}
    ${table(spec.headers,rows.map(item=>selectable?[item.id,...spec.row(item)]:spec.row(item)),{selectable})}`;
}

function trendChart(logs,runs,period,showRuns) {
  const divisions=period==='day'?6:7;
  const duration=(periodHours[period]??168)*3600000;
  const start=now()-duration;
  const local=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',...(period==='day'?{hour:'2-digit',minute:'2-digit',hourCycle:'h23'}:{month:'numeric',day:'numeric'})});
  const windows=Array.from({length:divisions},(_,i)=>{
    const left=start+i*duration/divisions, right=left+duration/divisions;
    const count=items=>items.filter(item=>Date.parse(item.at)>=left&&Date.parse(item.at)<right).length;
    return {label:local.format(left),calls:count(logs),runs:showRuns?count(runs):0};
  });
  const allValues=windows.flatMap(item=>showRuns?[item.calls,item.runs]:[item.calls]);
  const minimum=Math.min(...allValues), maximum=Math.max(...allValues);
  const tickStep=Math.max(1,Math.ceil((maximum-minimum+2)/4));
  const lower=Math.max(0,Math.floor((minimum-tickStep)/tickStep)*tickStep);
  const upper=Math.max(lower+3*tickStep,Math.ceil((maximum+tickStep)/tickStep)*tickStep);
  const ticks=Array.from({length:(upper-lower)/tickStep+1},(_,i)=>upper-i*tickStep);
  const x=i=>12+i*576/(divisions-1);
  const y=value=>176-(value-lower)*172/(upper-lower);
  const drawSeries=(key,cls)=>`<g class="${cls}">
    <polyline fill="none" stroke="currentColor" stroke-width="2.1" vector-effect="non-scaling-stroke" points="${windows.map((item,i)=>`${x(i)},${y(item[key])}`).join(' ')}"/>
    ${windows.map((item,i)=>`<circle cx="${x(i)}" cy="${y(item[key])}" r="3.8" fill="white" stroke="currentColor" stroke-width="1.5" vector-effect="non-scaling-stroke"><title>${markup(item.label)} · ${item[key]} 次</title></circle>`).join('')}
  </g>`;
  const description=windows.map(item=>`${item.label} 调用 ${item.calls} 次${showRuns?`，任务 ${item.runs} 次`:''}`).join('；');
  return `<div class="chart">
    <div class="chart-legend"><span><i></i>助理与工作台调用</span>${showRuns?'<span class="chart-legend-secondary"><i></i>AI 员工任务</span>':''}</div>
    <div class="chart-plot">
      <div class="chart-scale" aria-hidden="true">${ticks.map(value=>`<span>${number(value)}</span>`).join('')}</div>
      <svg viewBox="0 0 600 180" preserveAspectRatio="none" role="img" aria-label="${markup(description)}">
        <path class="chart-guides" vector-effect="non-scaling-stroke" d="${ticks.map(value=>`M0 ${y(value)} H600`).join(' ')} ${windows.map((_,i)=>`M${x(i)} 4 V176`).join(' ')}"/>
        ${drawSeries('calls','chart-main')}${showRuns?drawSeries('runs','chart-secondary'):''}
      </svg>
      <div class="chart-labels" aria-hidden="true">${windows.map(item=>`<span>${markup(item.label)}</span>`).join('')}</div>
    </div>
  </div>`;
}
function overviewMetric(label,value,to,detail='') {
  const tag=to?'a':'div';
  return `<${tag} class="overview-stat"${to?` href="${markup(to)}"`:''}><strong>${markup(value)}</strong><span>${markup(label)}</span>
    ${detail?`<small>${markup(detail)}</small>`:''}</${tag}>`;
}
function overviewHeading(icon,label,id) {
  return `<h2 class="overview-section-title" id="${id}">${uiIcon(icon)}${markup(label)}</h2>`;
}
function overview() {
  const period=fromQuery('period')||'week';
  const query={period,department:fromQuery('department')};
  const logs=periodFiltered(data.logs,period).filter(item=>item.entry!=='AI 员工任务');
  const showRuns=canVisit('runs');
  const tasks=showRuns?periodFiltered(data.runs,period):[];
  const usage=periodFiltered(data.logs,period).filter(item=>item.modelId);
  const to=(page,extra={})=>pagePath(page,'','','',{...query,...extra});
  const canReview=canVisit('requests');
  const canInstall=canVisit('bundles');
  const approvalHref=pagePath('requests');
  const bundlesHref=pagePath('bundles','','','',{status:'待初始化'});
  const primaryAction=canReview?anchor(approvalHref,'查看待办',true):canInstall?anchor(bundlesHref,'处理 Bundle',true):anchor(to('logs'),'查看运行日志',true);
  const workbenchRuns=logs.filter(item=>item.entry==='业务工作台'&&item.operation==='执行请求');
  const pending=visibleRequests().filter(item=>item.status==='待我审批').length;
  const unfinished=data.bundles.filter(item=>item.state==='待初始化').length;
  const queueRow=(count,label,url,action)=>`<div class="overview-queue-row">
    <strong>${number(count)}</strong><span>${markup(label)}</span>${url?`<a class="text-action" href="${markup(url)}">${markup(action)}</a>`:''}
  </div>`;
  const issues=data.connections.filter(item=>item.state!=='正常').map(connection=>{
    const affected=relatedBy('connectionId',connection.id).filter(([page,item])=>page==='workbenches'&&item.enabled);
    const blocked=showRuns?data.runs.filter(run=>run.connectionId===connection.id&&run.status==='执行受阻').length:0;
    const summary=`${affected.length} 个启用工作台${showRuns?` · ${blocked} 项受阻任务`:''}`;
    const action=canVisit('connections')
      ? `<a class="text-action" href="${markup(pagePath('connections',connection.id))}" aria-label="排查连接：${markup(connection.name)}">排查连接</a>`
      : showRuns?`<a class="text-action" href="${markup(pagePath('runs','','','',{connection:connection.id}))}">查看相关任务</a>`:'';
    return `<div class="overview-issue-row">
      <div class="overview-issue-name">${uiIcon('models')}<div>${configMain(connection.name,summary)}</div></div>
      ${badge(connection.state)}${action}
    </div>`;
  });
  const recent=[
    ...data.audit.filter(item=>persona==='admin'||['bundles','connections','employees','models','usage'].includes(item.page)).map(item=>({
      at:item.at,title:item.action,subject:item.name,category:item.page==='connections'?'依赖':'配置',
      to:canVisit('audit')&&(persona!=='engineer'||['bundles','models','connections'].includes(item.page))?pagePath('audit',item.id,'diff'):'',
    })),
    ...data.logs.filter(item=>item.status!=='成功').map(item=>({
      at:item.at,title:item.status,subject:`${item.name} · ${item.code}`,category:'运行',to:pagePath('logs',item.id,'steps'),
    })),
  ].sort((a,b)=>Date.parse(b.at)-Date.parse(a.at)).slice(0,6);
  const recentRows=recent.map(item=>`<tr>
    <td><time datetime="${markup(item.at)}">${time(item.at)}</time></td>
    <td><span class="badge activity-${item.category==='运行'?'run':item.category==='依赖'?'dependency':'config'}">${markup(item.category)}</span></td>
    <td class="activity-subject">${item.to?`<a href="${markup(item.to)}">${markup(item.title)}</a>`:markup(item.title)}<span aria-hidden="true"> · </span><span class="muted">${markup(item.subject)}</span></td>
  </tr>`).join('');
  const employeeStats=showRuns?[
    overviewMetric('AI 员工任务',tasks.length,to('runs')),
    overviewMetric('待人工处理与受阻',tasks.filter(item=>['待人工复核','待补充','执行受阻'].includes(item.status)).length,to('runs',{status:'backlog'})),
    overviewMetric('自动完结率',tasks.some(item=>item.status==='已完成')
      ? `${Math.round(tasks.filter(item=>item.status==='已完成'&&item.auto).length/tasks.filter(item=>item.status==='已完成').length*100)}%`:'—',
      to('runs',{status:'已完成'}),'以已完成任务为分母'),
  ].join(''):'';
  return `<div class="overview-page">
    <section class="overview-opening" aria-labelledby="overview-title">
      <div class="overview-intro">
        ${breadcrumb(labels.overview)}
        <h1 id="overview-title" tabindex="-1">${markup(labels.overview)}</h1>
        <p class="overview-description">检查当前依赖、权限待办和组织用量。</p>
        <div class="overview-actions">${primaryAction}${button('reveal-dependencies','查看依赖')}</div>
        ${filterBar([filterSelect('period','时间范围',periodOptions,'week'),deptFilter()],null)}
        <div class="overview-stats" aria-label="关键运行指标">
          ${overviewMetric('活跃成员',new Set(logs.map(row=>row.memberId)).size,to('logs',{audience:'personal'}))}
          ${overviewMetric('助理请求',logs.filter(item=>['门户对话','外部内嵌侧栏'].includes(item.entry)).length,to('logs',{kind:'assistant'}),'含外部内嵌')}
          ${overviewMetric('工作台关键操作',workbenchRuns.length,to('logs',{kind:'业务工作台'}))}
          ${employeeStats}
        </div>
      </div>
      <section class="overview-frame overview-chart-frame" aria-labelledby="overview-trend">
        ${overviewHeading('trend','运行趋势','overview-trend')}
        ${trendChart(logs,tasks,period,showRuns)}
        <div class="overview-chart-stats" aria-label="用量指标">
          ${overviewMetric('总 Token',number(usage.reduce((sum,item)=>sum+item.input+item.output,0)),canVisit('usage')?to('usage'):null)}
          ${overviewMetric('估算费用',money(usage.reduce((sum,item)=>sum+(item.cost??0),0)),canVisit('usage')?to('usage'):null)}
        </div>
      </section>
    </section>
    <div class="overview-operations">
      <section class="overview-frame" aria-labelledby="overview-dependencies">
        ${overviewHeading('dependency','当前依赖','overview-dependencies')}
        <div class="overview-frame-body">${issues.join('')||'<p class="overview-all-clear">运行依赖正常</p>'}</div>
      </section>
      <section class="overview-frame" aria-labelledby="overview-queue">
        ${overviewHeading('queue','待办','overview-queue')}
        <div class="overview-frame-body">
          ${canReview?queueRow(pending,'待审批',approvalHref,'查看待办'):''}
          ${queueRow(unfinished,'待初始化 Bundle',canInstall?bundlesHref:'','处理 Bundle')}
        </div>
      </section>
    </div>
    <section class="overview-activity" aria-labelledby="overview-activity">
      ${overviewHeading('runs','近期运行与配置动态','overview-activity')}
      ${recentRows?`<div class="table-scroll"><table class="overview-activity-table"><thead><tr><th scope="col">时间</th><th scope="col">类型</th><th scope="col">内容</th></tr></thead>
        <tbody>${recentRows}</tbody></table></div>`:empty('暂无运行与配置动态')}
    </section>
  </div>`;
}
function usageSummary() {
  const rows=periodFiltered(data.logs,'week').filter(item=>item.modelId);
  const grouping=fromQuery('group')||'model';
  const keyOf=item=>grouping==='department'?item.dept:grouping==='target'?item.targetId:item.modelId;
  const groups=new Map();
  for(const item of rows) {
    const key=keyOf(item);
    if(!groups.has(key)) groups.set(key,[]);
    groups.get(key).push(item);
  }
  const sum=(items,field)=>items.reduce((total,item)=>total+(item[field]??0),0);
  const query=Object.fromEntries(['period','department'].map(key=>[key,fromQuery(key)]));
  const tableRows=[...groups].map(([id,items])=>{
    const title=grouping==='department'?deptName(id):grouping==='target'?items[0].name:display('models',id);
    return [markup(title),number(items.length),number(sum(items,'input')),number(sum(items,'output')),number(sum(items,'cached')),money(sum(items,'cost')),number(items.filter(item=>item.cost===null).length),
      canVisit('logs')?anchor(pagePath('logs','','','',{...query,period:query.period||'week',meter:'yes',[grouping]:id}),'查看流水'):'—'];
  });
  return {rows,tableRows,sum};
}
function usage() {
  const quotaView=currentTab('billing')==='quota';
  const rows=listScope(data.quotas).filter(item=>equal('status',item.status)&&matches(item.name,item.id));
  const {tableRows,rows:usageRecords,sum}=usageSummary();
  const cmds = quotaView?(canEdit('usage')?button('quota-new','新建配额',{main:true}):''):button('export','导出对账 CSV',{main:true});
  return screen(labels.usage,listTabs([['billing','用量与费用账单'],['quota','配额与异常熔断']],'billing')+
    (quotaView?`${filterBar([deptFilter(),statusFilter(['正常','预警','已熔断'])])}${table(['配额策略','适用范围','用量 / 上限','预警阈值','处置策略','状态'],
      rows.map(item=>[cellName('usage',item),configMain(item.scope,deptName(item.dept)),`${number(item.used)} / ${number(item.limit)}`,`${item.threshold}%`,markup(item.strategy),badge(item.status)]))}`:
    `${filterBar([filterSelect('period','时间范围',periodOptions,'week'),deptFilter(),filterSelect('group','汇总维度',[['model','按模型服务汇总'],['department','按部门汇总'],['target','按能力汇总']],'model')],null)}
    <div class="cards">${metric('有效模型请求',usageRecords.length)}${metric('输入与输出 Token',number(sum(usageRecords,'input')+sum(usageRecords,'output')))}
    ${metric('缓存命中 Token',number(sum(usageRecords,'cached')))}${metric('已计价估算',money(sum(usageRecords,'cost')))}${metric('未计价请求',usageRecords.filter(item=>item.cost===null).length)}</div>
    ${table(['汇总对象','模型请求','输入 Token','输出 Token','缓存命中','估算费用','未计价请求','明细'],tableRows)}`),cmds);
}

const packageCatalog = [
  ['aero','航空部件质检包','内部制品源','v1.0.0'],['energy','能耗合规巡检包','内部制品源','v2.1.0'],['planning','工程计划复核包','内部制品源','v1.4.0'],
];
const protectedModules = [['Agent 核心','dsh 运行时','已加载'],['授权拦截服务','企业身份与角色','已加载'],['遥测采集','运行日志与计量','已加载'],['凭据解析','CredentialRef','已加载']];
const managementRoles = [
  ['系统管理员','全组织配置、授权、发布及系统设置'],
  ['部门组织管理员','工程中心及下级部门成员、权限审批、空间治理及委派能力'],
  ['运行运营人员','全组织任务、个人运行日志及计量查看'],
  ['平台运维人员','Bundle、模型与连接管理，运行排查及相关变更审计'],
];
const scopes = (page)=>persona==='manager'?records(page).filter(inScope):records(page);
const actionsForLists = {
  workbenches:()=>canEdit('bundles')?anchor(pagePath('bundles','','','',{view:'source'}),'从插件包安装',true):'',
  employees:()=>persona==='admin'?button('employee-new','登记 AI 员工',{main:true}):'',
  assistants:()=>persona==='admin'?button('assistant-import','从个人助理晋升导入')+button('assistant-new','新建组织助理',{main:true}):'',
  members:()=>canEdit('members')?button('sync','同步通讯录')+(persona==='admin'?button('department-new','添加部门'):'')+button('member-new','添加成员',{main:true}):'',
  roles:()=>canEdit('roles')?button('role-new','新建业务角色',{main:true}):'',
  spaces:()=>persona==='admin'?button('personal-quota','配置个人空间默认额度',{main:true}):'',
  bundles:()=>canEdit('bundles')?button('bundle-start','上传安装插件包',{main:true}):'',
  models:()=>canEdit('models')?button('model-new','添加供应商',{main:true}):'',
  connections:()=>canEdit('connections')&&currentTab('instances')==='instances'?button('connection-new','新增连接器',{main:true}):'',
};

function auditList() {
  const section=persona==='admin'?currentTab('events'):'events';
  const tabs=persona==='admin'?listTabs([['events','全局变更审计'],['sso','企业登录与同步'],['guard','全局安全与风控护栏'],['retention','数据留存与品牌定制']],'events'):'';
  if(section!=='events') return screen(labels.audit,tabs+settingsSection(section),button('settings-edit','编辑设置',{extra:section,main:true}));
  const seed=persona==='engineer'?data.audit.filter(item=>['bundles','connections','models'].includes(item.page)):data.audit;
  const items=seed.filter(item=>equal('target',item.objectId)&&equal('kind',item.page)&&equal('actor',item.actor)&&equal('action',item.action)&&dateMatches(item.at)&&matches(item.name,item.objectId,item.action,item.actor));
  return screen(labels.audit,tabs+filterBar([filterSelect('period','全部时间',periodOptions),filterSelect('kind','全部对象类型',[...new Set(seed.map(item=>item.page))].map(id=>[id,labels[id]||id])),
    filterSelect('actor','全部操作人',[...new Set(seed.map(item=>item.actor))]),filterSelect('action','全部操作类型',[...new Set(seed.map(item=>item.action))])])+auditRows(items));
}
function listPage(page) {
  const action=actionsForLists[page]?.()??'';
  let before='', body=null;
  if(page==='runs') {
    const rows=runsInScope(), active=rows.filter(item=>item.status==='执行中'), capacity=data.employees.filter(item=>item.mode==='Auto'&&item.enabled).reduce((t,item)=>t+item.slots,0);
    before=`<div class="cards">${metric('匹配任务',rows.length)}${metric('执行 / 排队中',rows.filter(item=>['执行中','排队中'].includes(item.status)).length,null,`全局自动槽位 ${data.runs.filter(item=>item.status==='执行中').length} / ${capacity}`)}
    ${metric('待复核 / 补充',rows.filter(item=>['待人工复核','待补充'].includes(item.status)).length,null,`${rows.filter(item=>['待人工复核','待补充'].includes(item.status)&&Date.parse(item.at)<now()-86400000).length} 项已超过 24 小时`)}
    ${metric('执行受阻 / 失败',rows.filter(item=>['执行受阻','执行失败'].includes(item.status)).length)}
    ${metric('已结束',rows.filter(item=>!inflight(item)).length,null,`${active.length} 项匹配记录正在执行`)}</div>`;
  }
  if(page==='assets') before=listTabs(assetKinds.map(kind=>[kind,kind]),assetKinds[0]);
  if(page==='requests') before=listTabs([['pending',`待我审批 (${visibleRequests().filter(item=>item.status==='待我审批').length})`],['reviewed','已处理记录']],'pending');
  if(page==='members') {
    const focused=fromQuery('department');
    const actions=persona==='admin'&&departments[focused]?actionButtons(button('department-edit','编辑部门',{id:focused}),button('department-delete','删除空部门',{id:focused})):'';
    const ids=new Set(departmentOptions().map(([id])=>id));
    const children=parent=>[...ids].filter(id=>parent?parents[id]===parent:!ids.has(parents[id]));
    function branch(parent) {
      const list=children(parent);
      return list.length?`<ul>${list.map(id=>`<li><a href="${markup(pageWith({department:id,page:null}))}"${focused===id?' aria-current="page"':''}>${markup(deptName(id))}</a>${branch(id)}</li>`).join('')}</ul>`:'';
    }
    body=`<div class="directory-layout">${panel('部门目录',`<div class="department-tree"><a href="${markup(pageWith({department:null,page:null}))}">全部可见部门</a>${branch(null)}</div>${actions}`)}
      <div>${standardList(page)}</div></div>`;
  }
  if(page==='roles') {
    before=listTabs([['business','业务角色'],['management','管理角色']],'business');
    if(currentTab('business')==='management') body=table(['受保护的管理角色','可操作范围','详情'],managementRoles.map(([name,scope],i)=>[markup(name),markup(scope),link('roles',`preset-${i}`,'查看权限矩阵','permissions')]),{paginate:false});
  }
  if(page==='spaces') {
    const rows=scopes('spaces');
    before=`<div class="cards">${metric('共享空间',rows.length)}${metric('存储已用 / 配额',`${number(rows.reduce((sum,item)=>sum+item.used,0))} / ${number(rows.reduce((sum,item)=>sum+item.limit,0))} MB`)}${metric('待交接',rows.filter(item=>spaceState(item)==='待交接').length,pageWith({status:'待交接'}))}${metric('个人空间默认额度',number(data.settings.retention.personalMb)+' MB')}</div>`;
  }
  if(page==='bundles') {
    before=listTabs([['installed','已装扩展与定制包'],['source','内部私有制品源'],['core','系统内置核心模块']],'installed');
    if(currentTab('installed')==='core') body=table(['核心模块','说明','状态'],protectedModules.map(([name,purpose,status])=>[markup(name),markup(purpose),badge(status)]),{paginate:false});
    if(currentTab('installed')==='source') body=table(['制品','来源','版本','操作'],packageCatalog.map(([id,name,source,version])=>[markup(name),markup(source),markup(version),button('bundle-start','查看并安装',{id})]),{paginate:false});
  }
  if(page==='models') before=panel('全局默认路由',facts(Object.entries(routeRoles).map(([key,label])=>[label,objLink(data.routing[key])])),button('model-routing','配置默认路由'))+'<div class="spacer"></div>';
  if(page==='connections') {
    before=listTabs([['instances','连接器实例'],['credentials','凭据保险箱']],'instances');
    if(currentTab('instances')==='credentials') {
      const entries=data.credentials.filter(item=>equal('status',item.status)&&matches(item.name,item.id));
      body=filterBar([statusFilter(['已配置','环境变量回退','缺失'])],'搜索凭据标识或名称')+table(['凭据引用','执行身份','状态','最近轮换','引用数','操作'],entries.map(item=>[
        compact(link('connections','vault',''+item.name,'credential',item.id),item.id),markup(item.type),badge(item.status),time(item.updatedAt),
        number([...data.connections,...data.models].filter(ref=>ref.credentialId===item.id).length+data.employees.filter(ref=>ref.credentialId===item.id).length),
        button('credential-rotate','轮换密钥',{id:item.id})]));
    }
  }
  return screen(labels[page],before+(body??standardList(page)),action);
}
function render({focus=false}={}) {
  const parsed=parseRoute();
  const next=canVisit(parsed.page)&&labels[parsed.page]?parsed:{page:identities[persona].pages[0],query:{}};
  if (parsed.page === 'runs' && !canVisit('runs')) location.replace(pagePath(next.page));
  const changed=!route||route.page!==next.page||route.id!==next.id||route.tab!==next.tab||route.leaf!==next.leaf;
  const filterKeys=['view','q','department','status','kind','role','children'];
  if(!route||route.page!==next.page||filterKeys.some(key=>route.query[key]!==next.query[key])) checked.clear();
  route=next;
  account.value=persona;
  const approvals=visibleRequests().filter(item=>item.status==='待我审批').length;
  sidebar.innerHTML=groups.map(([name,items])=>{
    const visible=items.filter(([id])=>canVisit(id));
    return visible.length?`<nav class="nav-group" aria-label="${markup(name)}"><h2>${markup(name)}</h2>${visible.map(([id,title])=>
      `<a class="nav-link" href="#/${id}"${id===route.page?' aria-current="page"':''}><span class="nav-icon">${uiIcon(id)}</span><span class="nav-title">${markup(title)}</span>${id==='requests'&&approvals?`<span class="nav-count" aria-label="${approvals} 项待办">${approvals}</span>`:''}</a>`).join('')}</nav>`:'';
  }).join('');
  document.querySelector('.tenant').textContent=data.settings.retention.company;
  content.dataset.page = route.page;
  content.innerHTML = route.id ? renderDetail() : route.page==='overview'?overview():route.page==='usage'?usage():route.page==='audit'?auditList():listPage(route.page);
  document.title=(content.querySelector('h1')?.textContent??labels[route.page])+' · 企业 AI 应用中台';
  if(focus&&changed) {
    content.querySelector('h1')?.focus({preventScroll:true});
    scrollTo(0,0);
  }
}
function actionButtons(...buttons) { return `<div class="actions">${buttons.join('')}</div>`; }
function toggleMenu(open, restoreFocus = false) {
  sidebar.toggleAttribute('data-open',open);
  menuToggle.setAttribute('aria-expanded',String(open));
  menuToggle.setAttribute('aria-label',open?'关闭管理菜单':'打开管理菜单');
  menuToggle.innerHTML=uiIcon(open?'close':'menu');
  if(open) (sidebar.querySelector('[aria-current="page"]')||sidebar.querySelector('a'))?.focus();
  else if(restoreFocus) menuToggle.focus();
}
function go(url) { if(location.hash===url) render(); else location.hash=url; }
account.innerHTML=optionList(Object.entries(identities).map(([key,item])=>[key,item.name]),persona);
account.addEventListener('change',()=> {
  if(!identities[account.value]) return;
  persona=account.value;
  checked.clear();
  try{sessionStorage.setItem('governance-persona',persona);}catch{/* Continue without storage. */}
  if(drawer.open) drawer.close();
  if(!canVisit(route.page)) go(pagePath(identities[persona].pages[0])); else render();
});
menuToggle.innerHTML=uiIcon('menu');
menuToggle.addEventListener('click',()=>toggleMenu(!sidebar.hasAttribute('data-open'),true));
menuScrim.addEventListener('click',()=>toggleMenu(false,true));
document.addEventListener('keydown',event=>{
  if(event.key==='Escape'&&sidebar.hasAttribute('data-open')&&!drawer.open) toggleMenu(false,true);
});
sidebar.addEventListener('click',event=>{if(event.target.closest('a')) toggleMenu(false);});
window.addEventListener('hashchange',()=>{if(drawer.open) drawer.close(); render({focus:true});});
content.addEventListener('submit',event=>{
  const form=event.target;
  if(!form.matches('[data-filter]')) return;
  event.preventDefault();
  const old=route.query;
  go(pagePath(route.page,route.id,route.tab,route.leaf,{view:old.view,target:old.target,meter:old.meter,audience:old.audience,...Object.fromEntries(new FormData(form))}));
});
content.addEventListener('change',event=>{
  const trigger=event.target;
  if(!trigger.matches('[data-check], [data-select-all]')) return;
  const inputs=trigger.matches('[data-select-all]')?[...content.querySelectorAll('[data-check]')]:[trigger];
  for(const input of inputs) {
    if(trigger.checked) checked.add(input.dataset.check);
    else checked.delete(input.dataset.check);
    input.checked=trigger.checked;
  }
  const bulk = content.querySelector('[data-action="bulk-review"], [data-action="member-bulk"]');
  if(!bulk) return;
  bulk.textContent=`${bulk.dataset.action==='bulk-review'?'批量通过':'批量管理'} (${checked.size})`;
  bulk.disabled=!checked.size;
});

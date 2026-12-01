'use strict';

const peopleOptions = () => data.members.filter(person=>inScope(person)&&isCurrent(person)).map(person=>[person.id,`${person.name} · ${deptName(person.dept)}`]);
const activeRoleOptions = () => data.roles.filter(row=>inScope(row)&&row.status==='启用').map(row=>[row.id,row.name]);
const identityOptions = ['成员本人凭据','组织共享身份','AI 员工专属身份'];
const connectionKinds = ['外部业务系统','专业桌面软件桥接','工作台内部连接器','企业消息与事件源','外部远程 MCP'];
const credentialsFor = type => data.credentials.filter(item=>!type||item.type===type).map(item=>[item.id,`${item.id} · ${item.name} · ${item.status}`]);
const protocols = ['OpenAI 兼容','Anthropic 兼容','DeepSeek 官方','vLLM','Ollama','SGLang'];
const fullReq = {required:true,full:true};
const dialogHeading = document.querySelector('#drawer-content');
let dialogSave, dialogDirty=false, noticeTimer, lastTrigger;

function announce(message) {
  const notice=document.querySelector('#notice');
  notice.textContent=message;
  notice.hidden=false;
  clearTimeout(noticeTimer);
  noticeTimer=setTimeout(()=>{notice.hidden=true;},4200);
}
function actionError(message) { throw new Error(message); }
function ensure(condition,message) { if(!condition) actionError(message); }
function openDialog(title,body={},save=null,{label='确认',dismiss='取消',danger=false}={}) {
  dialogSave=save;
  dialogDirty=false;
  const generateFooter=save
    ? `<button type="button" class="button" data-action="drawer-close">${markup(dismiss)}</button><button type="submit" form="intent-form" class="button primary${danger?' danger':''}">${markup(label)}</button>`
    : `<button type="button" class="button" data-action="drawer-close">关闭</button>`;
  dialogHeading.innerHTML=`<header class="drawer-head row-between"><h2 id="drawer-title">${markup(title)}</h2><button type="button" data-action="drawer-close" class="icon-button" aria-label="关闭详情">${uiIcon('close')}</button></header>
    <div class="drawer-body stack">${body.intro||''}<form id="intent-form"><div class="form-grid">${body.fields||''}</div><p id="form-error" class="form-error" role="alert" hidden></p></form>${body.after||''}</div>
    <footer class="drawer-foot actions">${generateFooter}</footer>`;
  if(!drawer.open) {
    lastTrigger=document.activeElement;
    drawer.showModal();
  }
  document.querySelector('#drawer-title').setAttribute('tabindex','-1');
  document.querySelector('#drawer-title').focus({preventScroll:true});
}
function closeDialog() {
  if(dialogDirty&&!window.confirm('当前抽屉内有尚未提交的修改。确定关闭？')) return;
  drawer.close();
}
drawer.addEventListener('input',()=>{dialogDirty=true;});
drawer.addEventListener('close',()=>{dialogDirty=false; dialogSave=null; if(lastTrigger?.isConnected) lastTrigger.focus({preventScroll:true});});
drawer.addEventListener('cancel',event=>{event.preventDefault();closeDialog();});
drawer.addEventListener('submit',event=>{
  if(event.target.id!=='intent-form') return;
  event.preventDefault();
  if(!dialogSave) return;
  try { dialogSave(new FormData(event.target)); }
  catch(error) {
    const field=document.querySelector('#form-error');
    if(field){field.hidden=false;field.textContent=error.message;field.scrollIntoView({block:'nearest'});}
  }
});
function finish(message,href) {
  const saved=persist();
  if(drawer.open) drawer.close();
  checked.clear();
  if(href) go(href); else render();
  announce(saved?message:`${message}。浏览器存储不足，刷新后可能丢失`);
}
function field(form,key) { return String(form.get(key)??'').trim(); }
const values=(form,key)=>[...new Set(form.getAll(key).map(String))];
function positive(form,key,{min=1,max=Number.MAX_SAFE_INTEGER}={}) {
  const raw=field(form,key), value=Number(raw);
  ensure(raw!==''&&Number.isSafeInteger(value)&&value>=min&&value<=max,`请输入 ${min}–${max} 范围内的整数。`);
  return value;
}
function endpoint(form,name='endpoint',protocols=['https:','http:']) {
  const value=field(form,name);
  let parsed;
  try{parsed=new URL(value);}catch{actionError('请输入完整的服务地址。');}
  ensure(protocols.includes(parsed.protocol)&&parsed.hostname&&!parsed.username&&!parsed.password&&!parsed.search&&!parsed.hash,'地址只接受受支持的服务协议，且不得包含账号密码、查询参数或片段。');
  return value;
}
function unique(page,name,id) {
  ensure(name&&name.length<=80,'请输入 1–80 个字符的名称。');
  ensure(!records(page).some(item=>item.id!==id&&item.name.toLowerCase()===name.toLowerCase()),'已有同名对象。');
  return name;
}
function findEditable(page,id,{configuration=false}={}) {
  ensure(configuration?mayConfigure(page):canEdit(page),'当前账号没有此项管理权限。');
  const item=get(page==='usage'?'quotas':page,id);
  ensure(!id||(item&&inScope(item)),'对象不存在或超出当前管理范围。');
  return item;
}
function checkedPerson(id) {
  const person=get('members',id);
  ensure(person&&isCurrent(person)&&inScope(person),'请选择管理范围内的在职成员。');
  return person;
}
function namesIn(items) { return items.length?`<ul>${items.map(value=>`<li>${markup(value)}</li>`).join('')}</ul>`:'<p class="muted">没有在途或引用对象。</p>'; }
function impact(p,row) {
  const related=p==='bundles'?relatedBy('bundleId',row.id):p==='connections'?relatedBy('connectionId',row.id):
    p==='employees'?[['employees',row]]:[...relatedBy(p==='assistants'?'assistantId':'workbenchId',row.id),[p,row]];
  const ids=new Set(related.filter(([key])=>key==='employees').map(([,item])=>item.id));
  const tasks = data.runs.filter(item=>inflight(item)&&(ids.has(item.employeeId)||(p==='connections'&&item.connectionId===row.id)));
  return {related,tasks,people:new Set(related.flatMap(([,item])=>item.memberIds?effectiveMembers(item).map(member=>member.name):[]))};
}
function impactBody(p,row) {
  const {related,tasks,people}=impact(p,row);
  return `<div class="alert">影响 ${related.length} 项能力、${tasks.length} 项在途任务、${people.size} 位授权成员。历史执行及回执保留原记录。</div>
    ${panel('受影响能力',namesIn(related.map(([,item])=>item.name)))}
    ${panel('在途任务',namesIn(tasks.map(item=>`${item.id} · ${item.status}`)))}
    ${panel('授权成员',namesIn([...people]))}`;
}
function activateBusiness(p,id) {
  const row=findEditable(p,id,{configuration:true});
  const prep=readiness(row).filter(item=>!item.ok);
  if(!row.enabled&&(prep.length||p==='employees'&&!row.version)) {
    openDialog('上线前仍有待处理项',{intro:`<div class="alert">完成以下前置校验后可重新启用。</div>`+namesIn([...prep.map(item=>item.label),...(p==='employees'&&!row.version?['选择并审核一个稳定版本']:[])])});
    return;
  }
  openDialog(row.enabled?'确认停用':'确认启用',{intro:impactBody(p,row)},()=>{
    const before={启用:row.enabled,模式:row.mode};
    row.enabled=!row.enabled;
    if(p==='employees'&&!row.enabled) row.mode='Off';
    auditChange(p,row,row.enabled?'启用对象':'停用对象',before,{启用:row.enabled,模式:row.mode});
    finish(row.enabled?'已启用':'已停用');
  },{danger:row.enabled});
}

function installBundle(packageId='') {
  findEditable('bundles','');
  const template=packageCatalog.find(([id])=>id===packageId);
  openDialog(template?'安装内部制品':'上传安装插件包',{intro:'<p class="muted">可选择 .tgz 文件名或手动输入包名称。安装流程仅使用本地记录。</p>',
    fields:textField('name','Bundle 名称',template?.[1]??'',fullReq)+textField('version','包版本',template?.[3].slice(1)||'1.0.0',{required:true})+
      (template?'':textField('file','插件包（.tgz）','',{type:'file',accept:'.tgz,.tar.gz',full:true}))},form=>{
    const name=unique('bundles',field(form,'name'));
    const version=field(form,'version');
    ensure(/^\d+\.\d+\.\d+$/.test(version),'输入形如 1.2.0 的版本号。');
    const filename=form.get('file')?.name;
    ensure(!filename||/\.(tgz|tar\.gz)$/i.test(filename),'请选择 .tgz 或 .tar.gz 包。');
    const source=template?'内部制品源':'离线上传';
    const row={id:freshId('BND'),name,version,available:'',state:'待初始化',source,dept:'design',connectionIds:[],
      modules:['业务工作台模块','外部连接器驱动','流程能力适配'],employeeIds:[],workbenchIds:[],assistantIds:[],assetIds:[],
      defaultName:name.replace(/交付包|质检包|巡检包|复核包$/,'')+'工作台',patch:null,
      history:[{at:timestamp(),version,state:'兼容性预检通过',source}]};
    data.bundles.unshift(row);
    auditChange('bundles',row,'安装 Bundle',{状态:'未登记'},{版本:version,状态:row.state,来源:source});
    persist();
    bundleWizard(row,1,{connectionId:row.connectionIds[0],ownerId:'',roleIds:[]});
  },{label:'登记并核对交付清单'});
}
function restoreBundledObjects(row,staged) {
  const connectionId=staged.connectionId, ownerId=staged.ownerId, dept=checkedPerson(ownerId).dept;
  const common={bundleId:row.id,dept,ownerId,modelId:data.routing.chat,connectionId,enabled:false,roleIds:[...staged.roleIds],memberIds:[],discovered:false,assetIds:[]};
  if(!row.workbenchIds.length) {
    const wb={...common,id:freshId('WB'),name:row.defaultName,description:'用于在获授权的环境内发起业务处理。'};
    const employee={...common,id:freshId('EMP'),name:row.defaultName.replace(/工作台$/,'')+'执行员',description:'按规则接收和执行获授权任务。',mode:'Off',version:'',slots:3,prioritySlots:1,publishers:[ownerId],
      credentialId:get('connections',connectionId).credentialId,revisions:[{id:'1.0.0',publishedAt:timestamp(),ownerId,instructions:'按业务对象校验规则执行。',policy:'写回前人工复核',assetIds:[],change:'Bundle 预置稳定版'}]};
    const assistant={...common,id:freshId('ASST'),name:row.defaultName.replace(/工作台$/,'')+'助理',description:'整理工作台任务资料。',instructions:'根据授权范围整理资料并标注出处。',version:'1.0.0',embed:false,host:'',mapping:'',source:'Bundle 预置'};
    const asset={id:freshId('AST'),name:row.defaultName.replace(/工作台$/,'')+'检查规范',kind:'技能',dept,ownerId,source:'Bundle 预置',bundleId:row.id,policy:'指定角色或智能体',enabled:true,ready:true,roleIds:[...staged.roleIds],memberIds:[],description:'预置业务检核规则。'};
    wb.assistantId=assistant.id; wb.employeeId=employee.id;
    for(const current of [wb,assistant,employee]) current.assetIds=[asset.id];
    data.assets.unshift(asset); data.workbenches.unshift(wb); data.assistants.unshift(assistant); data.employees.unshift(employee);
    row.workbenchIds=[wb.id]; row.employeeIds=[employee.id]; row.assistantIds=[assistant.id]; row.assetIds=[asset.id];
  } else if(!row.upgradePending) {
    for(const id of [...row.workbenchIds,...row.assistantIds,...row.employeeIds]) {
      const [page,item]=object(id);
      Object.assign(item,{ownerId,connectionId,roleIds:[...new Set([...item.roleIds,...staged.roleIds])]});
      if(page==='employees') Object.assign(item,{credentialId:get('connections',connectionId).credentialId,publishers:[...new Set([...item.publishers,ownerId])]});
    }
  }
}
const wizardSteps=['核对交付清单','补齐现场连接与凭据','授权并启用'];
const showSteps = index => `<ol class="steps">${wizardSteps.map((name,i)=>`<li${i===index-1?' aria-current="step"':''}>${markup(name)}</li>`).join('')}</ol>`;
function bundleWizard(row,step,staged={}) {
  findEditable('bundles',row.id);
  const selectors=() => [...data.connections].filter(item=>item.state!=='已停用').map(item=>[item.id,`${item.name} · ${item.state}`]);
  if(step===1) {
    const instances=[...row.workbenchIds,...row.employeeIds,...row.assistantIds,...row.assetIds].map(id=>object(id)?.[1].name).filter(Boolean);
    openDialog(row.name,{intro:showSteps(1)+panel('功能模块',namesIn(row.modules))+panel('预置实例',namesIn(instances.length?instances:['业务工作台','组织助理','场景 AI 员工','检查规范']))},()=>bundleWizard(row,2,staged),{label:'下一步 · 补齐连接'});
  } else if(step===2) {
    const available=selectors(), fallback=row.upgradePending?row.requiredConnectionId:row.connectionIds.find(id=>available.some(([value])=>value===id));
    openDialog(row.name,{intro:showSteps(2),fields:selectField('connection','场景连接器',available,staged.connectionId||fallback,{optional:true,full:true})+
      textField('endpoint','现场地址（留空沿用所选地址）','',{full:true})+textField('secret','写入凭据（留空沿用原引用）','',{type:'password',full:true})},form=>{
      const connection=get('connections',field(form,'connection'));
      ensure(connection&&connection.state!=='已停用','请选择可测试的连接器。');
      if(row.upgradePending) ensure(connection.kind==='企业消息与事件源'&&!row.connectionIds.includes(connection.id),'新增审批回执槽位需要绑定一个尚未绑定的企业消息与事件源。');
      const credential=get('credentials',connection.credentialId);
      ensure(credential,'该连接器没有可用的凭据引用。');
      const secret=field(form,'secret');
      ensure(credential.status!=='缺失'||secret,'当前凭据缺失，请填入测试值。');
      const url=field(form,'endpoint')?endpoint(form):connection.endpoint;
      if(secret) rotateCredential(credential);
      if(connection.endpoint!==url) {
        const previous=connection.endpoint;
        connection.endpoint=url;
        auditChange('connections',connection,'设置 Bundle 现场连接',{地址:previous},{地址:url},[row.id]);
      }
      if(!applyConnectionTest(connection,'pass')) actionError('连接检测失败，请检查凭据状态。');
      staged.connectionId=connection.id;
      if(!row.upgradePending) row.connectionIds=[connection.id];
      else row.requiredConnectionId=connection.id;
      persist();
      if(persona==='engineer'&&!row.upgradePending) {
        finish('连接已通过检测。业务授权和正式启用由系统管理员完成。',pagePath('bundles',row.id));
      } else bundleWizard(row,3,staged);
    },{label:'检测连接并继续'});
  } else {
    const existingEmployee=get('employees',row.employeeIds[0]);
    openDialog(row.name,{intro:showSteps(3)+(row.upgradePending?'<div class="alert info">此次为版本升级补齐连接，沿用已有责任、授权及现场配置。</div>':''),
      fields:row.upgradePending?'':selectField('owner','业务责任人',peopleOptions(),staged.ownerId||existingEmployee?.ownerId,{optional:true,full:true})+
        selectField('roles','授权业务角色',activeRoleOptions(),staged.roleIds||existingEmployee?.roleIds||[],{multiple:true,full:true})+
        checkField('enable','上线就绪后启用工作台和组织助理',true)},form=>{
      ensure(get('connections',staged.connectionId)?.state==='正常','场景连接器仍未通过检测。');
      staged.roleIds=values(form,'roles');
      staged.ownerId=row.upgradePending?existingEmployee?.ownerId:checkedPerson(field(form,'owner')).id;
      const before={状态:row.state,连接:[...row.connectionIds]};
      if(!row.upgradePending||row.workbenchIds.length===0) restoreBundledObjects(row,staged);
      row.connectionIds=row.upgradePending?[...new Set([...row.connectionIds,staged.connectionId])]:[staged.connectionId];
      row.state='已安装';
      if(row.stagedVersion) row.version=row.stagedVersion;
      row.upgradePending=false; delete row.requiredConnectionId; delete row.stagedVersion;
      if(form.has('enable')) {
        ensure(staged.ownerId,'请选择业务责任人。');
        for(const id of [...row.workbenchIds,...row.assistantIds]) {
          const item=object(id)?.[1];
          if(item&&readiness(item).every(check=>check.ok)) item.enabled=true;
        }
      }
      row.history.unshift({at:timestamp(),version:row.version,state:'初始化完成',source:row.source});
      auditChange('bundles',row,'完成初始化',before,{状态:row.state,连接:row.connectionIds,责任人:staged.ownerId??'沿用',角色:staged.roleIds},[...row.employeeIds,...row.workbenchIds,...row.assistantIds]);
      finish('初始化已完成。AI 员工可在上线闸门审核正式版本。',pagePath('bundles',row.id));
    },{label:row.upgradePending?'保存连接并完成升级':'确认授权并完成初始化'});
  }
}
function bundleUpgrade(id,version) {
  const row=findEditable('bundles',id);
  ensure(version&&version===row.available&&version!==row.version,'该版本无法安装。');
  openDialog('确认 Bundle 升级',{intro:'<div class="alert">升级保留人员授权、当前连接引用及现场覆盖值。新增审批回执槽位需补齐。</div>'+impactBody('bundles',row)},()=>{
    const before={版本:row.version,现场覆盖:row.patch,状态:row.state};
    row.stagedVersion=version; row.state='待初始化'; row.upgradePending=true; row.requiredConnectionId='CON-009';
    row.history.unshift({at:timestamp(),version,state:'缺少必填连接 · 审批回执网关',source:row.source});
    auditChange('bundles',row,'预登记 Bundle 升级',before,{当前生效:row.version,待上线:version,现场覆盖:row.patch,状态:row.state});
    finish('升级登记完成，等待补齐新增连接。',pagePath('bundles',row.id));
  },{label:'登记升级'});
}
function bundleState(id) {
  const row=findEditable('bundles',id);
  const prior=row.state;
  ensure(prior!=='待初始化','待初始化 Bundle 应先完成开箱步骤。');
  openDialog(prior==='已停用'?'启用 Bundle':'停用 Bundle',{intro:impactBody('bundles',row)},()=>{
    row.state=prior==='已停用'?'已安装':'已停用';
    auditChange('bundles',row,'调整 Bundle 启停',{状态:prior},{状态:row.state});
    finish('Bundle 状态已更新');
  },{danger:prior!=='已停用'});
}

function rotateCredential(credential) {
  const prior={引用:credential.id,版本:credential.revision,状态:credential.status};
  credential.revision++;
  credential.status='已配置';
  credential.updatedAt=timestamp();
  const related=['connections','models','employees'].flatMap(page=>records(page).filter(item=>item.credentialId===credential.id).map(item=>item.id));
  auditChange('connections',credential,'轮换凭据',prior,{引用:credential.id,版本:credential.revision,状态:credential.status},related);
}
function credentialRotate(id) {
  findEditable('connections','');
  const row=get('credentials',id);
  ensure(row,'凭据引用不存在。');
  openDialog('轮换凭据',{intro:panel('引用',facts([['CredentialRef',markup(row.id)],['现有版本',number(row.revision)]])),
    fields:textField('secret','新凭据（测试值）','',{type:'password',required:true,full:true})},form=>{
    ensure(field(form,'secret'),'请输入测试值。');
    rotateCredential(row);
    finish('凭据轮换记录已更新，现有服务继续引用同一 CredentialRef。');
  },{label:'确认轮换'});
}
function applyConnectionTest(row,mode) {
  const before={状态:row.state};
  const valid = mode==='pass' && get('credentials',row.credentialId)?.status!=='缺失';
  row.state=valid?'正常':'异常';
  const code=valid?'OK':mode==='timeout'?'NET-TIMEOUT':'AUTH-401';
  row.checks.unshift({at:timestamp(),status:valid?'检测通过':mode==='timeout'?'连接超时':'鉴权失败',code});
  auditChange('connections',row,'检测连接',before,{状态:row.state,诊断码:code,引用:row.credentialId});
  return valid;
}
function connectionFields(row={}) {
  return textField('name','连接器名称',row.name,fullReq)+selectField('kind','连接器分类',connectionKinds,row.kind)+
    textField('endpoint','目标地址',row.endpoint,fullReq)+selectField('policy','执行身份',identityOptions,row.policy)+
    selectField('credential','复用凭据引用',credentialsFor(),row.credentialId,{optional:true,full:true})+
    textField('secret','新凭据或轮换值（测试值）','',{type:'password',full:true})+
    textField('timeout','超时（秒）',row.timeout??15,{type:'number',min:1,max:300,required:true})+
    textField('retries','重连次数',row.retries??2,{type:'number',min:0,max:10,required:true});
}
function editConnection(id) {
  const row=findEditable('connections',id);
  openDialog(row?'编辑连接器':'新增连接器',{fields:connectionFields(row)},form=>{
    const name=unique('connections',field(form,'name'),row?.id), policy=field(form,'policy'), url=endpoint(form);
    const timeout=positive(form,'timeout',{max:300}), retries=positive(form,'retries',{min:0,max:10});
    const ref=get('credentials',field(form,'credential'));
    ensure(!ref||ref.type===policy,'所选凭据的执行身份与连接器策略不匹配。');
    const secret=field(form,'secret');
    const before=row?{名称:row.name,地址:row.endpoint,执行身份:row.policy,引用:row.credentialId,状态:row.state}:null;
    const credential=ref??{id:freshId('CRED'),name:`${name}访问凭据`,type:policy,status:'缺失',revision:0,updatedAt:timestamp()};
    if(!ref) data.credentials.unshift(credential);
    if(secret) rotateCredential(credential);
    const current=row??{id:freshId('CON'),actions:[['读取业务记录','读取'],['同步业务结果','写入']],checks:[]};
    Object.assign(current,{name,kind:field(form,'kind'),endpoint:url,policy,credentialId:credential.id,timeout,retries,state:row?.state==='已停用'?'已停用':'待检测'});
    if(!row) data.connections.unshift(current);
    auditChange('connections',current,row?'更新连接器':'新建连接器',before,{名称:name,地址:url,执行身份:policy,引用:credential.id,超时:timeout,重连:retries});
    finish('连接配置已保存，可执行连接检测。',pagePath('connections',current.id,'summary'));
  },{label:'保存连接'});
}
function connectionTest(id) {
  const row=findEditable('connections',id);
  ensure(row.state!=='已停用','启用连接后再检测。');
  openDialog('检测连接',{intro:'<p class="muted">检测仅使用本地数据。</p>'+facts([['连接器',markup(row.name)],['执行身份',markup(row.policy)],['凭据状态',badge(get('credentials',row.credentialId)?.status??'缺失')]]),
    fields:selectField('result','检测结果',[['pass','成功（使用当前凭据）'],['auth','鉴权失败'],['timeout','连接超时']],'pass',{full:true})},form=>{
    const ok=applyConnectionTest(row,field(form,'result'));
    finish(ok?'检测通过，依赖当前状态已更新。':'检测发现问题，查看诊断码和影响范围。',pagePath('connections',id,'checks','1'));
  },{label:'记录检测结果'});
}
function connectionState(id) {
  const row=findEditable('connections',id), before=row.state;
  openDialog(before==='已停用'?'启用连接':'停用连接',{intro:impactBody('connections',row)},()=>{
    row.state=before==='已停用'?'待检测':'已停用';
    auditChange('connections',row,'调整连接启停',{状态:before},{状态:row.state});
    finish('连接状态已更新。');
  },{danger:before!=='已停用'});
}

function modelEdit(id) {
  const row=findEditable('models',id);
  const item=row??{};
  openDialog(row?'配置模型供应商':'添加模型供应商',{intro:row?'<p class="muted">凭据以引用保存。修改协议或地址后请重新检测。</p>':'',
    fields:textField('name','供应商名称',item.name,fullReq)+selectField('protocol','接口协议',protocols,item.protocol)+
    textField('endpoint','Base URL',item.endpoint,fullReq)+textField('secret','API Key（测试值）','',{type:'password',full:true})+
    textField('model','模型标识',item.model,fullReq)+selectField('kind','模型类型',['对话','推理','嵌入'],item.kind)+
    selectField('department','允许使用的部门',[['all','全组织'],...departmentOptions()],item.dept||'all')+
    textField('context','上下文窗口',item.context??32768,{type:'number',min:512,max:2000000,required:true})+
    textField('input','输入单价（留空为未计价）',item.input??'',{type:'number',min:0}).replace('type="number"','type="number" step="0.0001"')+
    textField('output','输出单价（留空为未计价）',item.output??'',{type:'number',min:0}).replace('type="number"','type="number" step="0.0001"')+
    selectField('effort','推理强度',['默认','低','中','高'],item.effort||'默认')+
    checkField('vision','支持图片输入',item.vision)+checkField('enabled','启用模型',item.enabled??true),
    after:button('model-discover','填入预置模型')},form=>{
    const name=unique('models',field(form,'name'),id), url=endpoint(form), model=field(form,'model'), kind=field(form,'kind');
    const input=field(form,'input'), output=field(form,'output'), context=positive(form,'context',{min:512,max:2000000}), enable=form.has('enabled');
    ensure(model,'请输入模型标识。');
    ensure(Boolean(input)===Boolean(output)&&[input,output].every(value=>!value||Number.isFinite(Number(value))&&Number(value)>=0),'请同时填写完整的输入价与输出价，或同时留空。');
    const assigned=Object.entries(data.routing).filter(([,provider])=>provider===id);
    ensure(assigned.every(([key])=>enable&&(key==='embed'?kind==='嵌入':key==='reason'?kind==='推理':kind!=='嵌入')),'该模型仍是全局默认路由，请先更换默认路由。');
    const credential=row?get('credentials',row.credentialId):{id:freshId('MKEY'),name:`${name} API 凭据`,type:'组织模型网关',status:'缺失',revision:0,updatedAt:timestamp()};
    if(!row) data.credentials.unshift(credential);
    if(field(form,'secret')) rotateCredential(credential);
    const current=row??{id:freshId('MOD')};
    const before=row?structuredClone(row):null;
    const protocol=field(form,'protocol'), state=!row||row.endpoint!==url||row.protocol!==protocol?'待检测':row.state;
    Object.assign(current,{name,endpoint:url,protocol,model,kind,input:input===''?null:Number(input),output:output===''?null:Number(output),context,
      dept:field(form,'department'),enabled:enable,vision:form.has('vision'),effort:field(form,'effort'),credentialId:credential.id,state});
    if(!row) data.models.unshift(current);
    auditChange('models',current,'保存供应商和模型规格',before,{...current});
    finish('供应商配置已保存。',pagePath('models',current.id));
  },{label:'保存供应商'});
}
function modelTest(id) {
  const row=findEditable('models',id), before={状态:row.state,检测时间:row.checkedAt};
  row.state=get('credentials',row.credentialId)?.status==='已配置'?'正常':'异常';
  row.checkedAt=timestamp();
  auditChange('models',row,'检测模型连通性',before,{状态:row.state,检测时间:row.checkedAt});
  finish(row.state==='正常'?'模型检测通过。':'检测失败，查看凭据引用。',pagePath('models',id,'dependencies'));
}
function routingChoices(key) {
  return data.models.filter(model=>model.enabled&&model.state==='正常'&&get('credentials',model.credentialId)?.status==='已配置'
    && (key==='embed'?model.kind==='嵌入':key==='reason'?model.kind==='推理':model.kind!=='嵌入')).map(model=>[model.id,`${model.model} · ${model.name}`]);
}
function modelRouting() {
  findEditable('models','');
  openDialog('配置全局默认路由',{fields:Object.entries(routeRoles).map(([key,label])=>
    selectField(key,label,routingChoices(key),data.routing[key],{optional:true,full:true})).join('')},form=>{
    const next=Object.fromEntries(Object.keys(routeRoles).map(key=>[key,field(form,key)]));
    ensure(Object.entries(next).every(([key,id])=>!id||routingChoices(key).some(([value])=>value===id)),'请使用连通正常、已启用且类型匹配的模型。');
    const previous=data.routing;
    data.routing=next;
    auditChange('models',{id:'routing',name:'全局模型路由'},'更新默认路由',previous,next,Object.values(next).filter(Boolean));
    finish('默认模型路由已保存。');
  },{label:'保存默认路由'});
}

function businessVariants(p,id,variant) {
  const row=findEditable(p,id,{configuration:true});
  const name=businessName(p);
  if(variant==='boundary') {
    openDialog('触发渠道和执行边界',{fields:selectField('connector','业务事件连接器',targetOptions('connections'),row.connectionId,{full:true})+
      selectField('message','企业消息入口',data.connections.filter(item=>item.kind==='企业消息与事件源').map(item=>[item.id,item.name]),row.messageId||'CON-009',{full:true})+
      selectField('credential','AI 员工组织执行身份',credentialsFor('AI 员工专属身份'),row.credentialId,{full:true})+
      textField('slots','自动执行槽位',row.slots,{type:'number',min:1,max:32,required:true})+textField('priority','人工优先槽位',row.prioritySlots,{type:'number',min:1,max:16,required:true})},form=>{
      const next={connectionId:field(form,'connector'),messageId:field(form,'message'),credentialId:field(form,'credential'),
        slots:positive(form,'slots',{max:32}),prioritySlots:positive(form,'priority',{max:16})};
      ensure(get('connections',next.connectionId)&&get('connections',next.messageId)?.kind==='企业消息与事件源','请选择有效的连接和企业消息入口。');
      ensure(get('credentials',next.credentialId)?.type==='AI 员工专属身份','请选择 AI 员工专用的执行身份。');
      const before=Object.fromEntries(Object.keys(next).map(key=>[key,row[key]]));
      const candidate={...row,...next};
      ensure(row.mode!=='Auto'||readiness(candidate).every(item=>item.ok),'正式自动运行期间须保持依赖就绪，先切换接单模式。');
      Object.assign(row,next);
      auditChange(p,row,'调整触发与执行边界',before,next);
      finish('执行边界已更新。');
    },{label:'保存执行边界'});
    return;
  }
  if(variant==='embed') {
    openDialog('配置外部嵌入',{fields:checkField('embed','开放外部内嵌',row.embed)+
      selectField('connector','允许的宿主连接',targetOptions('connections'),row.embedConnectionId,{optional:true})+
      textField('host','宿主白名单地址',row.host,{full:true})+textField('mapping','对象标识映射',row.mapping,{full:true})},form=>{
      const embed=form.has('embed'), host=field(form,'host')?endpoint(form,'host'):'', mapping=field(form,'mapping'), embedConnectionId=field(form,'connector');
      ensure(!embed||(host&&mapping&&get('connections',embedConnectionId)?.state==='正常'),'启用前需填写白名单、对象映射并选择正常的宿主连接。');
      const previous={嵌入:row.embed,宿主:row.host,映射:row.mapping,宿主连接:row.embedConnectionId};
      Object.assign(row,{embed,host,mapping,embedConnectionId});
      auditChange(p,row,'调整外部嵌入边界',previous,{嵌入:embed,宿主:host,映射:mapping,宿主连接:embedConnectionId});
      finish('嵌入配置已保存。');
    },{label:'保存嵌入配置'});
    return;
  }
  const current=row??{dept:'design',assetIds:[],ownerId:'',version:'1.0.0'};
  const seed=variant==='import'?[
    ['投标材料整理助手','整理资格要求、交付期限及报价说明，附对应来源。'],
    ['图纸校对个人助理','比对图纸编号、版本和电气校验条目。'],
    ['交付纪要写作助手','按里程碑、负责人和完成情况组织纪要。'],
  ]:null;
  const providerOptions=data.models.filter(item=>item.kind!=='嵌入'&&item.enabled).map(item=>[item.id,item.name]);
  const baseFields=textField('name','组织显示名称',current.name,fullReq)+textArea('description','业务说明',current.description)+
    selectField('owner','负责成员',peopleOptions(),current.ownerId,{optional:true})+selectField('model','默认模型',providerOptions,current.modelId||data.routing.chat)+
    selectField('connection','业务连接器',targetOptions('connections'),current.connectionId,{optional:true})+
    selectField('assets','挂载业务能力',targetOptions('assets'),current.assetIds,{multiple:true,full:true});
  const extra=p==='workbenches'?selectField('pair','组织助理',targetOptions('assistants'),row.assistantId,{optional:true})+
    selectField('employee','联动 AI 员工',targetOptions('employees'),row.employeeId,{optional:true}):
    textArea('instructions',p==='employees'?'岗位指令':'角色设定',current.instructions??'');
  openDialog(variant==='import'?'从个人助理晋升导入':row?`配置${name}`:`新建${name}`,{
    fields:(seed?selectField('source','个人助理样板',seed.map(([title])=>title),'',{optional:true,full:true}):'')+baseFields+extra},form=>{
    const imported=seed?.find(([title])=>title===field(form,'source'));
    ensure(!seed||imported,'请先选择要晋升的个人助理样板。');
    const name=unique(p,field(form,'name')||imported?.[0],id), owner=checkedPerson(field(form,'owner'));
    const modelId=field(form,'model'), connectionId=field(form,'connection');
    const provider=get('models',modelId);
    ensure(provider?.enabled&&provider.state==='正常'&&provider.kind!=='嵌入','请选择已启用且连通的对话或推理模型。');
    ensure(!connectionId||get('connections',connectionId),'业务连接器不存在。');
    const prior=row?{名称:row.name,说明:row.description,模型:row.modelId,连接:row.connectionId,挂载:row.assetIds}:null;
    const patch={name,description:field(form,'description'),modelId,connectionId,ownerId:owner.id,assetIds:values(form,'assets'),dept:row?.dept??owner.dept};
    if(p==='workbenches') Object.assign(patch,{assistantId:field(form,'pair'),employeeId:field(form,'employee')});
    else if(p==='assistants') Object.assign(patch,{instructions:field(form,'instructions')||imported?.[1]||''});
    if(row?.enabled) ensure(readiness({...row,...patch}).every(check=>check.ok),'启用中的对象需保持依赖就绪，请先修复缺项或停用后编辑。');
    if(row&&p==='assistants'&&row.source==='Bundle 预置') row.override??={name:row.name,description:row.description,instructions:row.instructions,modelId:row.modelId,connectionId:row.connectionId,assetIds:[...row.assetIds]};
    if(row&&p==='workbenches') {const bundle=get('bundles',row.bundleId); if(bundle) bundle.patch=name===bundle.defaultName?null:name;}
    const item=row??{id:freshId(p==='employees'?'EMP':'ASST'),enabled:false,bundleId:'',roleIds:[],memberIds:[],discovered:false,
      ...(p==='employees'?{version:'',mode:'Off',slots:3,prioritySlots:1,credentialId:get('connections',connectionId)?.credentialId??'',publishers:[owner.id],
        revisions:field(form,'instructions')?[{id:'1.0.0',publishedAt:timestamp(),ownerId:owner.id,instructions:field(form,'instructions'),policy:'外部写回须人工复核',assetIds:patch.assetIds,change:'场景初始版本'}]:[]}:
        {version:'1.0.0',embed:false,host:'',mapping:'',source:imported?'个人助理晋升':'组织创建'})};
    Object.assign(item,patch);
    if(!row) records(p).unshift(item);
    auditChange(p,item,row?'保存组织配置':imported?'晋升个人助理':'登记组织对象',prior,{...patch});
    finish('组织配置已保存。',pagePath(p,item.id));
  },{label:row?'保存配置':`创建${name}`});
}
function employeeMode(id) {
  const row=findEditable('employees',id,{configuration:true});
  openDialog('调整主动接单模式',{intro:panel('模式影响',facts([['Off','暂停主动接单'],['Observe','记录准入判断'],['Auto','执行命中且获授权的任务']])),
    fields:selectField('mode','主动接单模式',['Off','Observe','Auto'],row.mode,{full:true})},form=>{
    const mode=field(form,'mode');
    ensure(mode==='Off'||(row.enabled&&row.version&&readiness(row).every(check=>check.ok)),'启用 AI 员工、选择正式版本并通过就绪检查后才能接单。');
    ensure(mode!=='Auto'||!data.quotas.some(item=>item.targetId===id&&item.status==='已熔断'),'先解除该员工的接单熔断。');
    const before=row.mode;
    row.mode=mode;
    auditChange('employees',row,'调整主动接单模式',{模式:before},{模式:mode});
    finish('接单模式已更新。');
  },{label:'应用模式'});
}
function releaseEmployee(id,version) {
  const row=findEditable('employees',id,{configuration:true});
  ensure(row.revisions.some(revision=>revision.id===version)&&version!==row.version,'该候选版本不可用。');
  const issues=readiness(row).filter(item=>!item.ok);
  if(issues.length) {
    openDialog('上线就绪检查未通过',{intro:namesIn(issues.map(item=>item.label))});
    return;
  }
  openDialog('确认切换正式版本',{intro:`<div class="alert info">当前轮次保留原版本与核准凭证。后续新触发使用 ${markup(version)}。</div>`+impactBody('employees',row)},()=>{
    const before=row.version;
    row.version=version;
    auditChange('employees',row,'切换正式版本',{版本:before},{版本:version});
    finish('正式版本已切换。',pagePath('employees',id,'release',version));
  },{label:'切换正式版本'});
}
function simulateEmployee(id) {
  ensure(canVisit('runs'),'当前未开放任务监管。');
  const worker=findEditable('employees',id,{configuration:true});
  openDialog('测试触发与准入',{intro:panel('当前运行配置',facts([['AI 员工',markup(worker.name)],['接单模式',badge(worker.mode)],['正式版本',markup(worker.version||'待审核')]])),
    fields:selectField('trigger','触发来源',triggerTypes,'业务事件触发',{full:true})+
    textField('business','业务对象编号','DEMO-'+Date.now().toString(36).toUpperCase(),fullReq)+
    selectField('action','请求动作',[['read','只读检查'],['write','测试写回']],'read',{full:true})},form=>{
    const trigger=field(form,'trigger'), objectId=field(form,'business'), action=field(form,'action');
    ensure(triggerTypes.includes(trigger)&&/^[a-z0-9_-]{1,72}$/i.test(objectId),'请选择触发来源并输入有效业务编号。');
    const opts={模式:worker.mode,来源:trigger,业务对象:objectId,正式版本:worker.version||null};
    if(!worker.enabled||worker.mode!=='Auto'||data.quotas.some(item=>item.targetId===id&&item.status==='已熔断')) {
      const outcome=worker.enabled&&worker.mode==='Observe'?'观察命中 · 未派工':'主动接单关闭';
      auditChange('employees',worker,'测试准入研判',opts,{结果:outcome});
      finish(outcome,pagePath('employees',id,'changes'));
      return;
    }
    const duplicate=data.runs.find(run=>run.simulated&&run.employeeId===id&&run.objectId===objectId&&run.trigger===trigger);
    if(duplicate) {
      finish('相同员工、业务对象及触发来源已存在，打开原任务。',pagePath('runs',duplicate.id,'trigger'));
      return;
    }
    const unavailable=readiness(worker).filter(check=>!check.ok);
    const unavailableDependency=unavailable.length>0;
    const requiresHuman=action==='write'&&data.settings.guard.externalWrite;
    const status=unavailableDependency?'执行受阻':requiresHuman?'待人工复核':'已完成';
    const runId=freshId('TASK'), at=timestamp();
    const result={
      id:runId,name:`${worker.name} · ${action==='read'?'只读检查':'写回校验'}`,employeeId:id,dept:worker.dept,status,trigger,actorId:worker.ownerId,at,
      objectId,version:worker.version,connectionId:worker.connectionId,policyVersion:`policy-${worker.version}`,
      authorized:action==='write'?'本次只执行校验，按外部写操作策略处理':'本次仅检查获授权对象',
      blocker:unavailableDependency?unavailable.map(check=>check.label).join('、'):requiresHuman?'等待业务责任人确认写回':'—',
      elapsed:2,auto:status==='已完成',simulated:true,
      attempts:[{id:freshId('ATT'),name:action==='write'?'写回前业务校验':'业务对象校验',at,status:unavailableDependency?'失败':'成功',
        version:worker.version,code:unavailableDependency?'DEPENDENCY-NOT-READY':'OK',connectionId:worker.connectionId,elapsed:780,operation:'read'}],
      receipts:status==='已完成'?[{id:freshId('RCPT'),type:'消息通知',status:'已送达',at},
        ...(action==='write'?[{id:freshId('RCPT'),type:'业务写回',status:'已接收',at}]:[])]:[],
    };
    data.runs.unshift(result);
    const retired=data.quotas.find(policy=>policy.scope==='AI 员工每日'&&policy.targetId===id);
    if(retired) {
      const before={用量:retired.used,状态:retired.status,模式:worker.mode};
      retired.used++;
      const alerts=retired.used/retired.limit*100>=retired.threshold;
      if(alerts) retired.status='预警';
      if(retired.used>=retired.limit&&retired.strategy==='暂停主动接单') {
        retired.status='已熔断'; retired.trippedAt=at; worker.mode='Off';
        auditChange('usage',retired,'AI 员工主动接单熔断',before,{用量:retired.used,状态:retired.status,模式:worker.mode,责任人:worker.ownerId},[worker.id,worker.ownerId]);
      }
    }
    const model=get('models',worker.modelId);
    if(model&&!unavailableDependency) {
      const input=900, output=requiresHuman?150:380;
      data.logs.unshift({id:'METER-'+runId,taskId:runId,name:worker.name,entry:'AI 员工任务',dept:worker.dept,memberId:worker.ownerId,targetId:id,
        modelId:model.id,status:'成功',at,elapsed:780,input,output,cached:0,cost:model.input===null?null:(input*model.input+output*model.output)/1000000,
        connectionId:worker.connectionId,version:worker.version,code:'OK',calls:1,operation:'执行请求'});
    }
    auditChange('employees',worker,'测试准入与派工',opts,{结果:status,任务:runId},[runId]);
    finish(`新任务已登记 · ${status}`,pagePath('runs',runId,'trigger'));
  },{label:'运行测试'});
}
function grantEdit(p,id,withDuties=false) {
  const row=findEditable(p,id);
  ensure(delegated(row),'该能力超出当前委派白名单。');
  ensure(p!=='employees'||!withDuties||persona==='admin','当前身份只能委派使用权。');
  const selectablePeople = peopleOptions(), selectableRoles = activeRoleOptions();
  openDialog(withDuties?'调整授权与三权职责':'调整使用授权',{fields:
    selectField('roles','业务角色',selectableRoles,row.roleIds??[],{multiple:true,full:true})+
    selectField('members','直接授权成员',selectablePeople,row.memberIds??[],{multiple:true,full:true})+
    (p==='assets'||persona==='manager'?'':checkField('discovery','向门户开放申请',row.discovered))+
    (withDuties?selectField('owner','配置与兜底负责人',selectablePeople,row.ownerId,{full:true})+
      selectField('publishers','版本发布授权人',selectablePeople,row.publishers,{multiple:true,full:true}):'')},form=>{
    function retainOutside(previous,selectable,next) {
      const allowed=new Set(selectable.map(([key])=>key));
      ensure(next.every(id=>allowed.has(id)),'选项超出委派范围。');
      return [...new Set([...previous.filter(id=>!allowed.has(id)),...next])];
    }
    const roles=retainOutside(row.roleIds??[],selectableRoles,values(form,'roles'));
    const members=retainOutside(row.memberIds??[],selectablePeople,values(form,'members'));
    const owner=withDuties?checkedPerson(field(form,'owner')).id:row.ownerId;
    const publishers=withDuties?values(form,'publishers').map(id=>checkedPerson(id).id):row.publishers;
    ensure(!withDuties||publishers.length,'请至少指定一位版本发布人。');
    const before={角色:row.roleIds,成员:row.memberIds,负责人:row.ownerId,发布人:row.publishers,开放申请:row.discovered};
    const discovered=persona==='manager'||p==='assets'?row.discovered:form.has('discovery');
    Object.assign(row,{roleIds:roles,memberIds:members,ownerId:owner,discovered,...(publishers?{publishers}:{})});
    auditChange(p,row,'更新使用授权与职责',before,{角色:roles,成员:members,负责人:owner,发布人:publishers,开放申请:discovered},[...members,...(owner?[owner]:[])]);
    finish('授权已保存。');
  },{label:'保存授权'});
}
function resetAssistant(id) {
  const row=findEditable('assistants',id,{configuration:true});
  ensure(row.override,'当前没有现场覆盖。');
  openDialog('恢复交付默认设定',{intro:difference({指令:row.instructions,名称:row.name},{指令:row.override.instructions,名称:row.override.name})},()=>{
    const before={名称:row.name,指令:row.instructions};
    Object.assign(row,row.override); delete row.override;
    auditChange('assistants',row,'恢复交付默认设定',before,{名称:row.name,指令:row.instructions});
    finish('已恢复交付默认设定。');
  },{label:'恢复默认值'});
}
function assetEdit(id) {
  const row=findEditable('assets',id,{configuration:true});
  openDialog('编辑资产开放策略',{fields:selectField('policy','开放策略',['全员可用','发现页需申请','指定角色或智能体'],row.policy,{full:true})+
    selectField('owner','维护负责人',peopleOptions(),row.ownerId,{full:true})+checkField('enabled','能力启用',row.enabled),
    intro:relatedBy('assetIds',id).length?panel('被引用能力',objectRows(relatedBy('assetIds',id))):''},form=>{
    const next={policy:field(form,'policy'),ownerId:checkedPerson(field(form,'owner')).id,enabled:form.has('enabled')};
    const before={policy:row.policy,ownerId:row.ownerId,enabled:row.enabled};
    Object.assign(row,next);
    auditChange('assets',row,'更新资产开放策略',before,next);
    finish('资产开放设置已更新。');
  },{label:'保存资产设置'});
}

function editMember(id) {
  const row=findEditable('members',id);
  const item=row??{};
  openDialog(row?'编辑成员':'添加成员',{fields:textField('name','成员姓名',item.name,fullReq)+textField('account','工号或登录账号',item.account,fullReq)+
    textField('title','岗位',item.title,fullReq)+selectField('department','部门',departmentOptions(),item.dept,{optional:true})+
    selectField('source','身份来源',['本地账号','飞书同步','企业微信同步','OIDC 同步'],item.source||'本地账号')+
    selectField('external','多端身份映射',['待绑定','已映射'],item.external||'待绑定')},form=>{
    const account=field(form,'account'), name=field(form,'name'), dept=field(form,'department');
    ensure(name&&account&&!data.members.some(person=>person.id!==id&&person.account.toLowerCase()===account.toLowerCase()),'姓名和账号必填，账号不可重复。');
    ensure(departments[dept]&&allowedDept(dept),'请选择受管部门。');
    const before=row?{...row}:null;
    const current=row??{id:freshId('U'),status:'在职',roleId:''};
    Object.assign(current,{name,account,dept,title:field(form,'title'),source:field(form,'source'),external:field(form,'external')});
    if(!row) data.members.unshift(current);
    auditChange('members',current,row?'更新成员身份':'新增成员',before,{...current});
    finish('成员已保存，岗位变化不会自动增加业务权限。',pagePath('members',current.id));
  },{label:'保存成员'});
}
function editDepartment(id,remove=false) {
  ensure(persona==='admin','可由系统管理员维护部门树。');
  ensure(!id||departments[id],'该部门不存在。');
  if(remove) {
    ensure(id&&!Object.values(parents).includes(id)&&!data.members.some(item=>item.dept===id)&&
      !['workbenches','assistants','employees','assets','spaces','roles','requests','models','bundles','quotas'].some(page=>records(page).some(item=>item.dept===id))&&
      !data.management?.departments.includes(id),'部门仍有关联成员、子部门、委派或业务对象。');
    openDialog('删除空部门',{intro:`<div class="alert">将删除空部门「${markup(departments[id])}」。</div>`},()=>{
      const name=departments[id], previous=parents[id];
      delete departments[id]; delete parents[id];
      auditChange('members',{id,name},'删除部门',{名称:name,上级:previous},{状态:'已删除'});
      finish('空部门已移除。',pagePath('members'));
    },{label:'确认删除',danger:true});
    return;
  }
  const parentOptions=departmentOptions().filter(([key])=>!id||!inDepartment(key,id));
  openDialog(id?'编辑部门':'添加部门',{fields:textField('name','部门名称',departments[id],fullReq)+
    selectField('parent','上级部门',parentOptions,parents[id],{optional:true,full:true})},form=>{
    const name=field(form,'name'), parent=field(form,'parent'), key=id||freshId('DEPT');
    ensure(name.length<=40&&name&&!Object.entries(departments).some(([other,value])=>other!==key&&value===name),'请提供唯一的部门名称（最多 40 字）。');
    ensure(!parent||parentOptions.some(([option])=>option===parent),'请选择有效的上级部门。');
    const previous=id?{名称:departments[id],上级:parents[id]}:null;
    departments[key]=name;
    if(parent) parents[key]=parent; else delete parents[key];
    auditChange('members',{id:key,name,dept:key},id?'更新部门':'新增部门',previous,{名称:name,上级:parent||'直属部门'});
    finish('部门树已更新。',pagePath('members','','','',{department:key}));
  },{label:'保存部门'});
}
function editDelegation() {
  ensure(persona==='admin','仅系统管理员可修改部门委派。');
  const prior=data.management??{departments:['eng'],assetIds:[],restricted:false};
  const choices=['workbenches','employees','assistants','assets'].flatMap(targetOptions);
  openDialog('配置部门组织管理员委派',{fields:selectField('departments','部门子树（可多选）',departmentOptions(),prior.departments,{multiple:true,full:true})+
    checkField('restricted','限制为指定的能力白名单',prior.restricted)+
    selectField('assets','可分配能力',choices,prior.assetIds,{multiple:true,full:true})},form=>{
    const scopes=values(form,'departments'), ids=values(form,'assets');
    ensure(scopes.length&&scopes.every(id=>departments[id]),'必须选择至少一个部门子树。');
    const restricted=form.has('restricted');
    ensure(!restricted||ids.every(id=>scopes.some(dept=>inDepartment(object(id)?.[1].dept,dept))),'白名单能力须位于所选部门子树。');
    const next={departments:scopes,assetIds:ids,restricted};
    data.management=next;
    auditChange('roles',{id:'preset-1',name:'部门组织管理员'},'更新委派范围',prior,next,ids);
    finish('委派更新已生效。');
  },{label:'保存委派'});
}
function memberBulk() {
  findEditable('members','');
  const people=data.members.filter(person=>checked.has(person.id)&&inScope(person)&&isCurrent(person));
  ensure(people.length&&people.length===checked.size,'仅可批量管理当前范围内的在职成员。');
  openDialog('批量管理成员',{intro:panel('选中成员',namesIn(people.map(person=>person.name))),
    fields:selectField('operation','操作',[['role','追加业务角色'],['move','调整归属部门'],['disable','停用账号并交接']],'role',{full:true})},form=>{
    const operation=field(form,'operation');
    if(operation==='role') {
      const options=activeRoleOptions().filter(([key])=>{const role=get('roles',key);
        return (persona==='admin'||role.grants.every(id=>delegated(object(id)?.[1])))&&people.every(person=>inDepartment(person.dept,role.dept));
      });
      openDialog('确认批量分配',{intro:panel('分配对象',namesIn(people.map(person=>person.name))),
        fields:selectField('role','将追加同一个适用的业务角色',options,'',{optional:true,full:true})},intent=>{
        const id=field(intent,'role'); ensure(options.some(([key])=>key===id),'没有选择有效角色。');
        const role=get('roles',id);
        for(const person of people) {
          const before=memberRoleIds(person);
          person.roleIds=[...new Set([...before,id])];
          auditChange('members',person,'分配业务角色',{角色:before},{角色:person.roleIds},[role.id]);
        }
        finish('已追加角色，原有授权保持有效。');
      },{label:'确认追加'});
    } else if(operation==='move') {
      openDialog('确认批量调部门',{intro:'<div class="alert info">成员保留现有业务角色及直接授权，后续新增角色按目标部门的规则校验。</div>',
        fields:selectField('department','调入部门',departmentOptions(),'',{optional:true,full:true})},intent=>{
        const dept=field(intent,'department');
        ensure(departments[dept]&&allowedDept(dept),'请选择受管部门。');
        for(const person of people) {
          const before=person.dept;
          person.dept=dept;
          auditChange('members',person,'批量调整部门',{部门:before},{部门:dept});
        }
        finish(`已将 ${people.length} 位成员调入${deptName(dept)}。`);
      },{label:'确认调部门'});
    } else if(operation==='disable') {
      ensure(!people.some(person=>Object.values(identities).some(identity=>identity.actor===person.name)),'内置管理账号需保留。');
      const selectedIds=new Set(people.map(person=>person.id));
      const objects=[...new Map(people.flatMap(person=>memberResponsibilities(person.id)).map(([p,item])=>[item.id,[p,item]])).values()];
      ensure(objects.every(([,item])=>inScope(item)),'部分负责资产超出当前委派范围，由系统管理员处理。');
      openDialog('确认批量停用与职责交接',{intro:panel('即将停用的账号',namesIn(people.map(person=>person.name)))+panel('待交接职责',objectRows(objects)),
        fields:objects.length?selectField('successor','在职继任者',peopleOptions().filter(([id])=>!selectedIds.has(id)),'',{optional:true,full:true}):''},intent=>{
        const successor=objects.length?checkedPerson(field(intent,'successor')):null;
        ensure(!successor||!selectedIds.has(successor.id),'请选择未被停用的成员接手。');
        if(successor) for(const [p,item] of objects) {
          const prior={主负责人:item.ownerId,管理员:item.coowners,发布人:item.publishers};
          if(selectedIds.has(item.ownerId)) item.ownerId=successor.id;
          if(item.coowners?.some(id=>selectedIds.has(id))) item.coowners=[...new Set(item.coowners.map(id=>selectedIds.has(id)?successor.id:id))].filter(id=>id!==item.ownerId);
          if(item.publishers?.some(id=>selectedIds.has(id))) item.publishers=[...new Set(item.publishers.map(id=>selectedIds.has(id)?successor.id:id))];
          auditChange(p,item,'批量职责交接',prior,{主负责人:item.ownerId,管理员:item.coowners,发布人:item.publishers},[...selectedIds,successor.id]);
        }
        for(const person of people) {
          person.status='已停用';
          auditChange('members',person,'批量停用成员',{状态:'在职'},{状态:'已停用',继任者:successor?.id});
        }
        finish(`已停用 ${people.length} 位成员，职责交接已记录。`);
      },{label:'确认交接并停用',danger:true});
    }
  },{label:'预览影响'});
}
function memberHandoff(id,deactivate=false) {
  const row=findEditable('members',id);
  const affected=memberResponsibilities(id);
  ensure(!deactivate||!Object.values(identities).some(identity=>identity.actor===row.name),'管理账号受保护。');
  const owned=affected.filter(([,item])=>inScope(item));
  ensure(!deactivate||affected.length===owned.length,'部分负责资产超出委派范围，由系统管理员办理。');
  openDialog(deactivate?'确认停用与职责交接':'职责交接',{
    intro:panel('受影响对象',objectRows(owned))+panel('访问影响',facts([['账号',markup(row.account)],['角色',objLink(row.roleId)||'—'],
      ['直接授权对象数',number(['employees','workbenches','assets','assistants'].flatMap(p=>records(p)).filter(item=>item.memberIds?.includes(id)).length)]])),
    fields:owned.length?selectField('successor','在职继任者',peopleOptions().filter(([key])=>key!==id),'',{optional:true,full:true}):''},form=>{
    const successor=owned.length?checkedPerson(field(form,'successor')):null;
    ensure(!successor||successor.id!==id,'请选择另一名在职成员。');
    ensure(deactivate||owned.length,'该成员当前没有待交接职责。');
    if(successor) {
      for(const [p,item] of owned) {
        const before={主负责人:item.ownerId,管理员:item.coowners,发布人:item.publishers};
        if(item.ownerId===id) item.ownerId=successor.id;
        if(item.coowners?.includes(id)) item.coowners=[...new Set(item.coowners.map(user=>user===id?successor.id:user))].filter(user=>user!==item.ownerId);
        if(item.publishers?.includes(id)) item.publishers=[...new Set(item.publishers.map(user=>user===id?successor.id:user))];
        auditChange(p,item,'办理职责交接',before,{主负责人:item.ownerId,管理员:item.coowners,发布人:item.publishers},[id,successor.id]);
      }
    }
    const status=row.status;
    if(deactivate) row.status='已停用';
    auditChange('members',row,deactivate?'停用账号':'完成职责交接',{状态:status},{状态:row.status,继任者:successor?.id,资产数:owned.length},owned.map(([,item])=>item.id));
    finish(deactivate?'成员已停用，职责交接已记录。':'已完成职责交接。');
  },{label:deactivate?'确认交接并停用':'确认交接',danger:deactivate});
}
function memberState(id) {
  const row=findEditable('members',id);
  if(isCurrent(row)) memberHandoff(id,true);
  else openDialog('恢复成员账号',{intro:panel('成员',facts([['员工',markup(row.name)],['部门',markup(deptName(row.dept))]]))},()=>{
    row.status='在职'; auditChange('members',row,'恢复账号',{状态:'已停用'},{状态:'在职'}); finish('账号已恢复。');
  },{label:'恢复账号'});
}
function syncDirectory() {
  ensure(canEdit('members')||persona==='admin','当前身份没有目录同步权限。');
  const config=data.settings.sso;
  const simulationNames=['余航','江澜','颜雨'];
  const additions=simulationNames.map((name,i)=>({id:`SYNC-${i+1}`,name,dept:persona==='manager'?'design':['design','delivery','ops'][i],
    title:'目录同步成员',roleId:'',account:`directory-demo-${i+1}`,status:'在职',external:'已映射',source:'企业目录'})).filter(item=>!get('members',item.id));
  openDialog('同步通讯录',{intro:panel('目录预览',facts([['身份提供方',markup(config.provider)],['新增账号',number(additions.length)],
    ['重复账号','按稳定编号跳过']]))+namesIn(additions.map(item=>`${item.name} · ${deptName(item.dept)}`))},()=>{
    data.members.unshift(...additions);
    if(persona==='admin') config.syncedAt=timestamp();
    const item={id:'directory',name:'企业通讯录',dept:persona==='manager'?'eng':null};
    auditChange('members',item,'同步通讯录',{新增:0},{新增:additions.length},additions.map(person=>person.id));
    finish(`目录同步完成，新增 ${additions.length} 个账号。`);
  },{label:'导入预览成员'});
}

function editRole(id) {
  const row=findEditable('roles',id);
  const choices=['workbenches','employees','assistants','assets','connections'].flatMap(p=>targetOptions(p).map(([key,name])=>[key,`${kindIcons[p]} · ${name}`]));
  openDialog(row?'编辑业务角色':'新建业务角色',{fields:textField('name','角色名称',row?.name,fullReq)+selectField('department','适用部门',departmentOptions(),row?.dept,{optional:true})+
    selectField('grants','包含能力',choices,row?.grants??[],{multiple:true,full:true})},form=>{
    const name=unique('roles',field(form,'name'),id), dept=field(form,'department'), grants=values(form,'grants');
    ensure(departments[dept]&&allowedDept(dept)&&grants.every(id=>object(id)),'请选择有效部门与业务能力。');
    const affected=row?data.members.filter(person=>isCurrent(person)&&memberRoleIds(person).includes(row.id)):[];
    const before=row?{名称:row.name,部门:row.dept,权限:[...row.grants]}:null;
    const added=grants.filter(id=>!row?.grants.includes(id));
    const removed=(row?.grants??[]).filter(id=>!grants.includes(id));
    const needsGrant=id=>{const found=object(id);return !!found?.[1].roleIds?.includes(row?.id);};
    const retained=removed.filter(needsGrant);
    const removals=removed.filter(id=>!needsGrant(id)).reduce((total,grantId)=>{
      const item=object(grantId)?.[1];
      return total+affected.filter(person=>!item?.memberIds?.includes(person.id)&&!hasApprovedGrant(person.id,grantId)&&!activeRolesFor(person).some(other=>other.id!==row.id&&(other.grants.includes(grantId)||item?.roleIds?.includes(other.id)))).length;
    },0);
    openDialog('确认同步角色授权',{intro:panel('变更影响',facts([['关联在职成员',number(affected.length)],['新增角色权限',number(added.length)],
      ['移除角色权限',number(removed.length)],['仍有对象侧角色授权',number(retained.length)],['实际收回成员权限数',number(removals)]]))+
      panel('新增能力',namesIn(added.map(id=>object(id)[1].name)))+
      panel('移出角色模板',namesIn(removed.map(id=>object(id)[1].name)))},()=>{
      const current=row??{id:freshId('ROLE'),status:'启用',version:0,kind:'业务角色'};
      Object.assign(current,{name,dept,grants,version:current.version+1});
      if(!row) data.roles.unshift(current);
      auditChange('roles',current,'同步业务角色权限',before,{名称:name,部门:dept,权限:grants},affected.map(person=>person.id));
      finish('角色权限已保存并重新计算有效授权。',pagePath('roles',current.id,'permissions'));
    },{label:'同步并生效'});
  },{label:'预览变更'});
}
function roleMembers(id) {
  const row=findEditable('roles',id);
  ensure(row.status==='启用','先启用角色再分配成员。');
  const candidates=peopleOptions().filter(([id])=>get('members',id).dept===row.dept||parents[get('members',id).dept]===row.dept);
  openDialog('分配业务角色',{intro:'<p class="muted">可以选择多名在职成员。每位成员可叠加已有角色，过往授权保留来源。</p>',
    fields:selectField('people','选择在职成员',candidates,[],{multiple:true,full:true})},form=>{
    const ids=values(form,'people');
    ensure(ids.length&&ids.every(id=>candidates.some(([option])=>option===id)),'请选择角色适用范围内的在职成员。');
    const before=Object.fromEntries(ids.map(id=>[id,memberRoleIds(get('members',id))]));
    ids.forEach(id=>{const person=get('members',id);person.roleIds=[...new Set([...memberRoleIds(person),row.id])];});
    auditChange('roles',row,'分配业务角色',before,{追加角色:row.id,关联成员:ids},ids);
    finish(`已为 ${ids.length} 位成员分配角色。`);
  },{label:'确认分配'});
}
function roleState(id) {
  const row=findEditable('roles',id), old=row.status;
  const count=data.members.filter(person=>isCurrent(person)&&memberRoleIds(person).includes(id)).length;
  openDialog(old==='启用'?'确认停用角色':'确认启用角色',{intro:`<div class="alert">当前关联 ${count} 位在职成员。角色来源会随状态变化，独立的直接和审批授权继续有效。</div>`},()=>{
    row.status=old==='启用'?'停用':'启用';
    auditChange('roles',row,'调整角色启停',{状态:old},{状态:row.status},data.members.filter(person=>memberRoleIds(person).includes(id)).map(person=>person.id));
    finish('角色状态已更新。');
  },{danger:old==='启用'});
}
function reviewRequests(ids,decision) {
  findEditable('requests','');
  const valid=visibleRequests().filter(item=>ids.includes(item.id)&&item.status==='待我审批');
  ensure(valid.length&&valid.length===ids.length,'所选申请已处理或超出当前管理范围。');
  const reject=decision==='已驳回';
  openDialog(reject?'驳回申请':valid.length>1?'批量通过申请':'通过申请',{
    intro:panel('待核对申请',namesIn(valid.map(item=>`${item.name} · ${item.risk}`))),
    fields:(reject?'':selectField('duration','授权有效期',[['forever','长期有效'],['30d','临时授权 30 天']],'forever',{full:true}))+
      textArea('reason',reject?'驳回原因':'审核说明（可选）','',reject)},form=>{
    const reason=field(form,'reason');
    ensure(!reject||reason,'请填写驳回原因。');
    ensure(valid.every(item=>item.status==='待我审批'),'有申请已被处理，请返回列表重新选择。');
    if(!reject) ensure(valid.every(item=>{
      const current=get(item.targetType,item.targetId), person=get('members',item.memberId);
      return current&&person&&isCurrent(person)&&(item.targetType==='connections'?current.state!=='已停用':current.enabled);
    }),'部分申请人或目标资产已不可用，可核对后逐项处理。');
    const expires=!reject&&field(form,'duration')==='30d'?new Date(now()+30*86400000).toISOString():null;
    for(const item of valid) {
      item.status=decision; item.expiry=expires; item.audits.push({at:timestamp(),actor:identities[persona].actor,note:reason});
      auditChange('requests',item,'审核申请',{状态:'待我审批'},{状态:decision,有效期:expires||(!reject?'长期':'—'),说明:reason},[item.memberId,item.targetId]);
    }
    finish(`已处理 ${valid.length} 项申请，审批授权与通知记录已更新。`,
      valid.length===1?pagePath('requests',valid[0].id,'decision','',route.query):pagePath('requests','','','',{view:'reviewed'}));
  },{label:reject?'确认驳回':'确认通过',danger:reject});
}
function spaceEdit(id) {
  const row=findEditable('spaces',id);
  openDialog('编辑空间治理',{intro:panel('治理影响',facts([['当前协作成员',number(row.members.length)],['已用容量',number(row.used)+' MB'],['关联会话 / 任务',`${row.sessions} / ${row.taskCount}`]])),
    fields:selectField('owner','主管理员',peopleOptions(),row.ownerId,{optional:true,full:true})+
      selectField('admins','增补管理员',peopleOptions(),row.coowners,{multiple:true,full:true})+
      textField('limit','存储上限（MB）',row.limit,{min:row.used,max:1048576,type:'number',required:true})+checkField('archived','归档为只读',row.archived)},form=>{
    const owner=checkedPerson(field(form,'owner')), limit=positive(form,'limit',{min:Math.max(1,row.used),max:1048576});
    const coowners=values(form,'admins').map(id=>checkedPerson(id).id).filter(id=>id!==owner.id), archived=form.has('archived');
    const before={主管理员:row.ownerId,共同管理员:row.coowners,限额:row.limit,只读:row.archived};
    const apply=()=>{
      Object.assign(row,{limit,archived,ownerId:owner.id,coowners,updatedAt:timestamp()});
      auditChange('spaces',row,'调整共享空间治理',before,{主管理员:owner.id,共同管理员:coowners,限额:limit,只读:archived},[before.主管理员,owner.id,...coowners]);
      finish('空间治理已更新。');
    };
    if(archived!==row.archived||owner.id!==row.ownerId){
      openDialog('确认交接或归档',{intro:panel('变更影响',facts([['空间',markup(row.name)],['主管理员',markup(owner.name)],['状态',archived?'已归档只读':'正常'],['协作成员',number(row.members.length)]]))},apply,{label:'确认变更'});
    } else apply();
  },{label:'保存治理设置'});
}
function personalQuota() {
  ensure(persona==='admin','此设置仅系统管理员可调整。');
  const settings=data.settings.retention;
  openDialog('个人空间默认额度',{fields:textField('quota','每人空间额度（MB）',settings.personalMb,{type:'number',min:1,max:1048576,required:true,full:true})},form=>{
    const limit=positive(form,'quota',{max:1048576}), before=settings.personalMb;
    settings.personalMb=limit;
    auditChange('spaces',{id:'personal-quota',name:'个人空间默认额度'},'调整个人存储额度',{额度:before},{额度:limit});
    finish('个人默认空间额度已保存。');
  },{label:'保存额度'});
}

function quotaEdit(id) {
  const row=findEditable('usage',id);
  const targetOptionsAll=[
    ...departmentOptions().map(([id,title])=>[id,`部门 · ${title}`]),
    ...peopleOptions().map(([id,title])=>[id,`成员 · ${title}`]),
    ...targetOptions('employees').map(([id,title])=>[id,`AI 员工 · ${title}`]),
  ];
  openDialog(row?'编辑配额策略':'新建配额策略',{fields:textField('name','策略名称',row?.name,fullReq)+
    selectField('target','限额对象',targetOptionsAll,row?.targetId,{optional:true,full:true})+
    textField('limit','上限（自动接单次数或月度 Token）',row?.limit??1000,{type:'number',min:1,required:true})+
    textField('threshold','预警比例（%）',row?.threshold??80,{type:'number',min:1,max:100,required:true})+
    textField('tokenLimit','AI 员工每日 Token 上限（可选）',row?.tokenLimit??'',{type:'number',min:1})+
    selectField('strategy','超额处置',['告警','限制高成本模型','暂停调用','暂停主动接单'],row?.strategy||'告警')},form=>{
    const name=unique('quotas',field(form,'name'),id), targetId=field(form,'target');
    const worker=get('employees',targetId), member=get('members',targetId);
    const unit=worker?'AI 员工每日':member?'成员月度':departments[targetId]?'部门月度':'';
    ensure(unit,'请选择有效限额对象。');
    ensure(!row||row.targetId===targetId||row.status!=='已熔断','须解除熔断后再更换限额对象。');
    ensure(!data.quotas.some(item=>item.id!==id&&item.targetId===targetId&&item.scope===unit),'目标已有同周期配额。');
    const limit=positive(form,'limit'), threshold=positive(form,'threshold',{max:100}), strategy=field(form,'strategy');
    const tokenLimit=worker&&field(form,'tokenLimit')?positive(form,'tokenLimit'):undefined;
    ensure(!worker||['告警','暂停主动接单'].includes(strategy),'AI 员工每日采用告警或暂停主动接单。');
    ensure(worker||strategy!=='暂停主动接单','暂停主动接单仅适用于 AI 员工。');
    const current=row??{id:freshId('Q'),used:0,status:'正常'};
    const before=row?{...row}:null;
    if(row&&row.targetId!==targetId) current.used=0;
    Object.assign(current,{name,targetId,dept:worker?.dept??member?.dept??targetId,scope:unit,limit,threshold,tokenLimit,strategy});
    if(current.status!=='已熔断') current.status=current.used/limit*100>=threshold?'预警':'正常';
    if(!row) data.quotas.unshift(current);
    auditChange('usage',current,'保存配额策略',before,{...current},[targetId]);
    finish('配额策略已保存。',pagePath('usage',current.id,'policy','',{view:'quota'}));
  },{label:'保存配额'});
}
function quotaToggle(id,resume) {
  const row=findEditable('usage',id);
  const worker=get('employees',row.targetId);
  ensure(worker,'当前策略未关联 AI 员工。');
  openDialog(resume?'确认解除接单熔断':'测试异常阈值',{intro:panel('处置影响',facts([['AI 员工',markup(worker.name)],['当前接单模式',badge(worker.mode)],['策略',markup(row.strategy)],['在途任务',number(data.runs.filter(item=>item.employeeId===worker.id&&inflight(item)).length)],['责任人',markup(memberName(worker.ownerId))]]))+
    `<div class="alert">${resume?'解除后由管理员重新选择接单模式。':'只影响后续主动接单，已有任务继续保留原处理状态。'}</div>`},()=>{
    const prior={mode:worker.mode,status:row.status,used:row.used};
    if(resume) Object.assign(row,{status:'正常',used:0,trippedAt:null});
    else {
      Object.assign(row,{used:row.limit,status:row.strategy==='暂停主动接单'?'已熔断':'预警',trippedAt:timestamp()});
      if(row.status==='已熔断') worker.mode='Off';
    }
    auditChange('usage',row,resume?'解除接单熔断':row.status==='已熔断'?'AI 员工主动接单熔断':'触发用量告警',prior,{mode:worker.mode,status:row.status,used:row.used,通知:worker.ownerId},[worker.id,worker.ownerId]);
    finish(resume?'已解除熔断。':row.status==='已熔断'?'已暂停主动接单，责任人告警已记录。':'已记录阈值告警。');
  },{label:resume?'解除熔断':'运行测试'});
}
function editSettings(key) {
  ensure(persona==='admin'&&Object.hasOwn(settingsFields,key),'当前身份不能修改系统设置。');
  const row=data.settings[key], specs=settingsFields[key];
  const fields=Object.entries(specs).filter(([key])=>!['credentialId','syncedAt'].includes(key)).map(([key,label])=>
    key==='provider'?selectField(key,label,['飞书','企业微信','钉钉','LDAP','OIDC','CAS'],row[key],{full:true}):
    typeof row[key]==='boolean'?checkField(key,label,row[key]):
    textField(key,label,row[key],{full:typeof row[key]==='string',required:true,...(typeof row[key]==='number'?{type:'number',min:1,max:key==='personalMb'?1048576:3650}:{})})).join('');
  openDialog('编辑系统设置',{fields:fields+(key==='sso'?textField('secret','身份服务密钥（测试值）','',{type:'password',full:true}):'')},form=>{
    const next={...row};
    for(const name of Object.keys(specs).filter(key=>!['credentialId','syncedAt'].includes(key))) {
      next[name]=typeof row[name]==='boolean'?form.has(name):typeof row[name]==='number'?positive(form,name,{max:name==='personalMb'?1048576:3650}):field(form,name);
    }
    if(key==='sso'){
      next.endpoint=endpoint(form,'endpoint',next.provider==='LDAP'?['ldap:','ldaps:','https:']:['https:','http:']);
      if(field(form,'secret')) next.credentialId=freshId('SSOREF');
    }
    if(key==='guard') {
      const types=next.types.split(/[,，\s]+/).filter(Boolean).map(value=>value.toLowerCase().replace(/^\./,''));
      ensure(types.length&&types.every(type=>/^[a-z0-9]{1,12}$/.test(type)),'扩展名白名单需用逗号分隔。');
      next.types=[...new Set(types)].join(', ');
    }
    data.settings[key]=next;
    auditChange('audit',{id:key,name:({sso:'登录与同步',guard:'全局风控护栏',retention:'留存与品牌'})[key]},'更新系统设置',row,next);
    finish('系统设置已保存。');
  },{label:'保存设置'});
}
function exportCsv() {
  const {rows}=usageSummary();
  const headings=['流水号','模型','能力','部门','入口','输入 Token','输出 Token','缓存 Token','估算费用','时间'];
  const safe=value=>{
    const raw=String(value??'');
    return '"'+(/^[=+\-@\t\r\n]/.test(raw)?"'"+raw:raw).replace(/"/g,'""')+'"';
  };
  const lines=[headings,...rows.map(item=>[item.id,display('models',item.modelId),item.name,deptName(item.dept),item.entry,item.input,item.output,item.cached,item.cost??'未计价',item.at])];
  const csv=new Blob(['\uFEFF',lines.map(row=>row.map(safe).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'});
  const url=URL.createObjectURL(csv), download=document.createElement('a');
  download.href=url;download.download='企业模型用量对账.csv';download.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
  announce(`已导出 ${rows.length} 条匹配的模型流水。`);
}
const commands={
  'reveal-dependencies':()=>{
    const heading=document.querySelector('#overview-dependencies');
    if(!heading) return;
    heading.tabIndex=-1;
    heading.focus({preventScroll:true});
    heading.scrollIntoView({block:'start'});
  },
  'drawer-close':closeDialog, 'bundle-start':installBundle,'bundle-resume':id=>bundleWizard(findEditable('bundles',id),1,{}),
  'bundle-upgrade':bundleUpgrade,'bundle-state':bundleState,
  'connection-new':()=>editConnection(), 'connection-edit':editConnection,'connection-test':connectionTest,'connection-state':connectionState,'credential-rotate':credentialRotate,
  'model-new':()=>modelEdit(),'model-edit':modelEdit,'model-test':modelTest,'model-routing':modelRouting,
  'model-discover':()=>{
    const form=document.querySelector('#intent-form'), protocol=form.elements.protocol.value;
    form.elements.model.value=({vLLM:'Qwen3-32B',Ollama:'BGE-M3',SGLang:'Qwen3-8B','DeepSeek 官方':'deepseek-reasoner','Anthropic 兼容':'claude-sonnet'})[protocol]||'enterprise-chat';
    form.elements.kind.value=protocol==='Ollama'?'嵌入':protocol==='DeepSeek 官方'?'推理':'对话';
    form.elements.context.value=protocol==='Ollama'?'8192':'131072';
    dialogDirty=true;
  },
  'toggle-workbenches':id=>activateBusiness('workbenches',id),'toggle-employees':id=>activateBusiness('employees',id),'toggle-assistants':id=>activateBusiness('assistants',id),
  'workbench-edit':id=>businessVariants('workbenches',id),'assistant-new':()=>businessVariants('assistants'),'assistant-import':()=>businessVariants('assistants',undefined,'import'),
  'assistant-edit':id=>businessVariants('assistants',id),'assistant-embed':id=>businessVariants('assistants',id,'embed'),'assistant-reset':resetAssistant,
  'employee-new':()=>businessVariants('employees'),'employee-boundary':id=>businessVariants('employees',id,'boundary'),'employee-release':releaseEmployee,
  'employee-mode':employeeMode,'employee-simulate':simulateEmployee,'employee-grant':id=>grantEdit('employees',id,true),'grant-edit':(id,p)=>grantEdit(p,id),'asset-edit':assetEdit,
  'department-new':()=>editDepartment(),'department-edit':id=>editDepartment(id),'department-delete':id=>editDepartment(id,true), 'delegation-edit':editDelegation,
  'member-bulk':memberBulk,'member-new':()=>editMember(),'member-edit':editMember,'member-state':memberState,'member-handoff':id=>memberHandoff(id),'sync':syncDirectory,
  'role-new':()=>editRole(),'role-edit':editRole,'role-members':roleMembers,'role-state':roleState,
  approve:id=>reviewRequests([id],'已通过'),reject:id=>reviewRequests([id],'已驳回'),'bulk-review':()=>reviewRequests([...checked],'已通过'),
  'space-edit':spaceEdit,'personal-quota':personalQuota,'quota-new':()=>quotaEdit(),'quota-edit':quotaEdit,
  'quota-test':id=>quotaToggle(id,false),'quota-resume':id=>quotaToggle(id,true),'settings-edit':(_,key)=>editSettings(key), export:exportCsv,
};
document.addEventListener('click',event=>{
  const trigger=event.target.closest('[data-action]');
  if(!trigger||trigger.disabled) return;
  const command=commands[trigger.dataset.action];
  if(!command) return;
  try {command(trigger.dataset.id,trigger.dataset.extra);}
  catch(error) {if(drawer.open){const field=document.querySelector('#form-error');field.hidden=false;field.textContent=error.message;}
    else announce(error.message);}
});
render();

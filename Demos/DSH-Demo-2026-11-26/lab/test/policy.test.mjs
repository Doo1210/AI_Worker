import { test } from 'node:test';
import assert from 'node:assert/strict';
import { authorize, createDirectory, decide, expandLinks, visible } from '../enterprise/policy.js';

// 云川集团（tenant-a）：集团 → 一号工厂 → 一号产线；集团 → 二号工厂。星海制造（tenant-b）：装配厂。
function fixture() {
  const orgs = [
    { id: 'group', tenantId: 'tenant-a', parentId: null },
    { id: 'factory-1', tenantId: 'tenant-a', parentId: 'group' },
    { id: 'line-1', tenantId: 'tenant-a', parentId: 'factory-1' },
    { id: 'factory-2', tenantId: 'tenant-a', parentId: 'group' },
    { id: 'plant-b', tenantId: 'tenant-b', parentId: null },
  ];
  const user = (id, tenantId, memberships, extra = {}) => ({ id, tenantId, status: 'active', tenantAdmin: false, memberships, ...extra });
  const users = [
    user('a-admin', 'tenant-a', [{ orgId: 'group', role: 'viewer' }], { tenantAdmin: true }),
    user('sun', 'tenant-a', [{ orgId: 'factory-1', role: 'org-admin' }]),
    user('li', 'tenant-a', [{ orgId: 'factory-1', role: 'editor' }]),
    user('wang', 'tenant-a', [{ orgId: 'line-1', role: 'editor' }]),
    user('zhao', 'tenant-a', [{ orgId: 'factory-2', role: 'editor' }, { orgId: 'factory-1', role: 'viewer' }]),
    user('b-admin', 'tenant-b', [{ orgId: 'plant-b', role: 'org-admin' }], { tenantAdmin: true }),
  ];
  const resource = (id, orgId, scope, extra = {}) => ({ id, tenantId: 'tenant-a', orgId, ownerId: 'li', scope, ...extra });
  const resources = {
    private: resource('r-private', 'factory-1', 'private'),
    org: resource('r-org', 'factory-1', 'org'),
    tree: resource('r-tree', 'factory-1', 'org-tree'),
    tenant: resource('r-tenant', 'factory-1', 'tenant'),
    rootPublic: resource('r-root-public', 'group', 'tenant', { ownerId: 'a-admin' }),
    granted: resource('r-granted', 'factory-1', 'private', { grants: [{ userId: 'zhao', actions: ['read', 'write'] }] }),
  };
  return { orgs, users, resources, directory: createDirectory({ orgs, users }) };
}
const as = (userId, orgId, tenantId = userId.startsWith('b-') ? 'tenant-b' : 'tenant-a') => ({ userId, tenantId, orgId });

test('四种可见范围按当前组织上下文判定读取', () => {
  const { directory, resources: r } = fixture();
  const cases = [
    // [主体, 资源, 期望可读]
    [as('sun', 'factory-1'), r.private, false],
    [as('sun', 'factory-1'), r.org, true],
    [as('wang', 'line-1'), r.org, false],       // 本组织不含子组织
    [as('wang', 'line-1'), r.tree, true],       // 本组织及下级含子组织
    [as('zhao', 'factory-2'), r.tree, false],   // 兄弟组织不含
    [as('zhao', 'factory-2'), r.tenant, true],
    [as('wang', 'line-1'), r.rootPublic, true], // 根组织设为租户内公开，下级可见
  ];
  for (const [actor, resource, expected] of cases) {
    assert.equal(decide(directory, actor, 'read', resource).allow, expected, `${actor.userId}@${actor.orgId} 读 ${resource.id}`);
  }
});

test('租户是硬边界：管理员、公开范围、已知 ID 都不能跨租户', () => {
  const { directory, resources: r } = fixture();
  for (const resource of Object.values(r)) {
    for (const action of ['read', 'write', 'delete', 'manage']) {
      assert.equal(decide(directory, as('b-admin', 'plant-b'), action, resource).allow, false);
    }
  }
  // 伪造凭证租户：用户属于 tenant-a，凭证写 tenant-b
  assert.equal(decide(directory, { userId: 'li', tenantId: 'tenant-b', orgId: 'factory-1' }, 'read', r.tenant).reason, 'TENANT_MISMATCH');
  // 已知 ID 访问返回 404，不暴露资源存在与否
  assert.throws(() => authorize(directory, as('b-admin', 'plant-b'), 'read', r.tenant), { status: 404 });
});

test('租户管理员可读本租户全部内容，但不因此获得写、删除与共享', () => {
  const { directory, resources: r } = fixture();
  const admin = as('a-admin', 'group');
  assert.equal(decide(directory, admin, 'read', r.private).allow, true);
  for (const action of ['write', 'delete', 'manage']) {
    assert.equal(decide(directory, admin, action, r.private).allow, false, action);
  }
  assert.throws(() => authorize(directory, admin, 'write', r.private), { status: 403 });
});

test('租户管理员可审核本租户内容；审核权不随所有者或组织角色获得，也不跨租户', () => {
  const { directory, resources: r } = fixture();
  assert.equal(decide(directory, as('a-admin', 'group'), 'review', r.private).reason, 'TENANT_ADMIN_REVIEW');
  assert.equal(decide(directory, as('li', 'factory-1'), 'review', r.private).allow, false, '所有者不能自审');
  assert.equal(decide(directory, as('sun', 'factory-1'), 'review', r.org).allow, false, '组织管理员默认不能审核');
  assert.equal(decide(directory, as('b-admin', 'plant-b'), 'review', r.tenant).reason, 'TENANT_BOUNDARY');
  // 显式指派审核人
  const assigned = { ...r.org, grants: [{ userId: 'zhao', actions: ['review'] }] };
  assert.equal(decide(directory, as('zhao', 'factory-2'), 'review', assigned).reason, 'GRANT');
  // 可读不可审核时返回 403，不可读时返回 404
  assert.throws(() => authorize(directory, as('sun', 'factory-1'), 'review', r.org), { status: 403 });
  assert.throws(() => authorize(directory, as('zhao', 'factory-2'), 'review', r.private), { status: 404 });
});

test('公开范围只授予读取；写入、删除、共享走所有者、显式授权或归属组织角色', () => {
  const { directory, resources: r } = fixture();
  assert.equal(decide(directory, as('zhao', 'factory-2'), 'write', r.tenant).allow, false);
  assert.throws(() => authorize(directory, as('zhao', 'factory-2'), 'write', r.tenant), { status: 403 });
  assert.equal(decide(directory, as('li', 'factory-1'), 'manage', r.tenant).reason, 'OWNER');
  assert.equal(decide(directory, as('sun', 'factory-1'), 'write', r.org).reason, 'ORG_EDITOR');
  assert.equal(decide(directory, as('sun', 'factory-1'), 'delete', r.org).reason, 'ORG_ADMIN');
  // 组织 viewer 即使在归属组织也不能写
  assert.equal(decide(directory, as('zhao', 'factory-1'), 'write', r.org).allow, false);
  // 显式授权只给列出的操作
  assert.equal(decide(directory, as('zhao', 'factory-2'), 'write', r.granted).reason, 'GRANT');
  assert.equal(decide(directory, as('zhao', 'factory-2'), 'delete', r.granted).allow, false);
  // 子组织编辑不能写上级组织资源
  assert.equal(decide(directory, as('wang', 'line-1'), 'write', r.tree).allow, false);
});

test('切换组织上下文即切换可见集合；不能使用自己不属于的组织', () => {
  const { directory, resources: r } = fixture();
  const all = Object.values(r);
  const ids = actor => visible(directory, actor, all).map(row => row.id).sort();
  assert.deepEqual(ids(as('zhao', 'factory-2')), ['r-granted', 'r-root-public', 'r-tenant']);
  assert.deepEqual(ids(as('zhao', 'factory-1')), ['r-granted', 'r-org', 'r-root-public', 'r-tenant', 'r-tree']);
  assert.equal(decide(directory, as('zhao', 'line-1'), 'read', r.tenant).reason, 'NOT_A_MEMBER');
});

test('停用、调岗、撤权在下一次决策立即生效', () => {
  const { orgs, users, resources: r } = fixture();
  const directory = () => createDirectory({ orgs, users });
  const wang = users.find(user => user.id === 'wang');
  assert.equal(decide(directory(), as('wang', 'line-1'), 'read', r.tree).allow, true);
  // 调岗到二号工厂：旧组织上下文的凭证失效，新上下文看不到一号工厂下级资源
  wang.memberships = [{ orgId: 'factory-2', role: 'editor' }];
  assert.equal(decide(directory(), as('wang', 'line-1'), 'read', r.tree).reason, 'NOT_A_MEMBER');
  assert.equal(decide(directory(), as('wang', 'factory-2'), 'read', r.tree).allow, false);
  // 停用
  wang.status = 'disabled';
  assert.throws(() => authorize(directory(), as('wang', 'factory-2'), 'read', r.tenant), { status: 401 });
  // 撤销显式授权
  r.granted.grants = [];
  assert.equal(decide(directory(), as('zhao', 'factory-2'), 'read', r.granted).allow, false);
});

test('所有者调岗后仍保留自己资源的权限（口径，待确认）', () => {
  const { orgs, users, resources: r } = fixture();
  users.find(user => user.id === 'li').memberships = [{ orgId: 'factory-2', role: 'editor' }];
  const directory = createDirectory({ orgs, users });
  assert.equal(decide(directory, as('li', 'factory-2'), 'write', r.private).reason, 'OWNER');
  // 资源仍归原组织，不随人迁走
  assert.equal(r.private.orgId, 'factory-1');
});

test('场景可见不连带其引用资源可见', () => {
  const { directory, resources: r } = fixture();
  const scene = { id: 'scene', tenantId: 'tenant-a', orgId: 'group', ownerId: 'a-admin', scope: 'tenant',
    links: ['r-private', 'r-tree', 'r-missing'] };
  const lookup = id => Object.values(r).find(row => row.id === id);
  const actor = as('wang', 'line-1');
  assert.equal(decide(directory, actor, 'read', scene).allow, true);
  assert.deepEqual(expandLinks(directory, actor, scene, lookup).map(row => row.id), ['r-tree']);
  assert.throws(() => authorize(directory, actor, 'read', r.private), { status: 404 });
});

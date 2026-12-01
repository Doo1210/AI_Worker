// H 切片：插件交付包导出与导入校验（纯函数，配桩仓库）。
// 2026-11-19 扩展：依赖闭包（只选消费者自动补齐提供方）、共享依赖只收一次、
// 缺包/未批准/范围不可满足/范围写法不支持/租户不允许的错误码，以及导入端必需依赖与顺序校验。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import {
  compareVersions, exportPackages, orderByDependencies, parseRange, resolveExportClosure, satisfiesRange, verifyManifest,
} from '../platform/export.js';

const sha512 = buffer => createHash('sha512').update(buffer).digest('base64');

const packuments = {
  '@wanwu/kb': { versions: { '1.0.0': { name: '@wanwu/kb', version: '1.0.0', dependencies: {}, dsh: {}, wanwu: { readOnlyTools: [] },
    dist: { tarball: 'http://registry.local/@wanwu/kb/-/kb-1.0.0.tgz' } } } },
  '@wanwu/workflow': { versions: { '1.0.0': { name: '@wanwu/workflow', version: '1.0.0', dependencies: { '@wanwu/kb': '1.0.0' }, dsh: {}, wanwu: {},
    dist: { tarball: 'http://registry.local/@wanwu/workflow/-/workflow-1.0.0.tgz' } } } },
};
const tarballs = {
  'http://registry.local/@wanwu/kb/-/kb-1.0.0.tgz': Buffer.from('kb-tarball'),
  'http://registry.local/@wanwu/workflow/-/workflow-1.0.0.tgz': Buffer.from('workflow-tarball'),
};

// 内存目录 + 桩仓库：definitions 里每条是一个具体 name@version（review 默认 approved）。
function registryOf(definitions) {
  const docs = new Map();
  const files = new Map();
  const catalog = new Map();
  for (const definition of definitions) {
    const { name, version, dependencies = {}, review = 'approved' } = definition;
    const url = `http://registry.local/${name.replace('@', '').replace('/', '-')}/-/${version}.tgz`;
    files.set(url, Buffer.from(`${name}@${version}-tarball`));
    if (!docs.has(name)) docs.set(name, { versions: {} });
    docs.get(name).versions[version] = { name, version, dependencies, dsh: {}, wanwu: {}, dist: { tarball: url } };
    if (!catalog.has(name)) catalog.set(name, new Map());
    catalog.get(name).set(version, { version, dependencies, review: { state: review } });
  }
  return {
    catalog: [...catalog].map(([name, versions]) => ({ name, versions: [...versions.values()] })),
    fetchJson: async name => docs.get(name),
    fetchBinary: async url => files.get(url),
  };
}

const deviceRegistry = () => registryOf([
  { name: '@wanwu/device-telemetry', version: '1.0.0', dependencies: { '@wanwu/device': '^1.0.0' } },
  { name: '@wanwu/device', version: '1.0.0' },
  { name: '@wanwu/device', version: '1.2.0' },
]);

const expectCode = (predicate, code, pattern) => {
  try {
    predicate();
  } catch (error) {
    assert.equal(error.code, code, `期望 ${code}，实际 ${error.code}：${error.message}`);
    if (pattern) assert.match(error.message, pattern);
    assert.ok(Array.isArray(error.path) && error.path.length, '错误要带依赖路径');
    return error;
  }
  assert.fail(`期望抛出 ${code}`);
};
const expectRejects = async (promise, code, pattern) => {
  try {
    await promise;
  } catch (error) {
    assert.equal(error.code, code, `期望 ${code}，实际 ${error.code}：${error.message}`);
    if (pattern) assert.match(error.message, pattern);
    assert.ok(Array.isArray(error.path) && error.path.length, '错误要带依赖路径');
    return error;
  }
  assert.fail(`期望抛出 ${code}`);
};

test('导出清单含 sha512、体积与依赖顺序', async () => {
  const manifest = await exportPackages({ packages: [{ name: '@wanwu/workflow', version: '1.0.0' }, { name: '@wanwu/kb', version: '1.0.0' }],
    fetchJson: async name => packuments[name], fetchBinary: async url => tarballs[url] });
  assert.equal(manifest.manifestVersion, 1);
  assert.equal(manifest.packages.length, 2);
  assert.deepEqual(manifest.order, ['@wanwu/kb', '@wanwu/workflow']);
  const kb = manifest.packages.find(row => row.name === '@wanwu/kb');
  assert.equal(kb.sha512, sha512(Buffer.from('kb-tarball')));
  assert.equal(kb.bytes, 'kb-tarball'.length);
  // 不带 catalog 时不补包：来源标记如实反映"显式选择"。
  assert.equal(kb.autoAdded, false);
  assert.deepEqual(kb.requestedBy, ['@wanwu/workflow']);
});

test('缺版本或空选择直接拒绝', async () => {
  await assert.rejects(() => exportPackages({ packages: [], fetchJson: async () => ({}), fetchBinary: async () => Buffer.from('') }), /至少选择一个/);
  await assert.rejects(() => exportPackages({ packages: [{ name: '@wanwu/kb', version: '9.9.9' }], fetchJson: async name => packuments[name], fetchBinary: async () => Buffer.from('') }), /不存在或未发布/);
});

test('导入校验：sha512 不符、缺 tarball、体积超限都被拒绝', async () => {
  const manifest = await exportPackages({ packages: [{ name: '@wanwu/kb', version: '1.0.0' }],
    fetchJson: async name => packuments[name], fetchBinary: async url => tarballs[url] });
  const verified = verifyManifest(manifest);
  assert.deepEqual(verified.map(row => row.name), ['@wanwu/kb']);

  const tampered = structuredClone(manifest);
  tampered.packages[0].tarball = Buffer.from('tampered').toString('base64');
  assert.throws(() => verifyManifest(tampered), /校验和不匹配/);

  const missing = structuredClone(manifest);
  delete missing.packages[0].tarball;
  assert.throws(() => verifyManifest(missing), /缺少 tarball/);

  assert.throws(() => verifyManifest(manifest, { maxBytes: 2 }), /体积上限/);
  assert.throws(() => verifyManifest({ manifestVersion: 2, packages: [] }), /版本不支持/);
});

test('依赖排序保留环依赖顺序而不丢包', () => {
  const rows = [
    { name: 'a', dependencies: { b: '1' } },
    { name: 'b', dependencies: { a: '1' } },
    { name: 'c', dependencies: {} },
  ];
  const order = orderByDependencies(rows);
  assert.deepEqual(order.slice().sort(), ['a', 'b', 'c']);
  assert.equal(order.length, 3);
});

// ---------- 依赖闭包 ----------
test('只选消费者：自动补齐提供方，安装顺序被依赖在前，来源与依赖边正确', async () => {
  const registry = deviceRegistry();
  const manifest = await exportPackages({ packages: [{ name: '@wanwu/device-telemetry', version: '1.0.0' }],
    catalog: registry.catalog, fetchJson: registry.fetchJson, fetchBinary: registry.fetchBinary });

  assert.equal(manifest.manifestVersion, 1);
  assert.deepEqual(manifest.order, ['@wanwu/device', '@wanwu/device-telemetry']);
  assert.deepEqual(manifest.packages.map(row => `${row.name}@${row.version}`).sort(),
    ['@wanwu/device-telemetry@1.0.0', '@wanwu/device@1.2.0']);

  const telemetry = manifest.packages.find(row => row.name === '@wanwu/device-telemetry');
  assert.equal(telemetry.autoAdded, false);
  assert.deepEqual(telemetry.requestedBy, []);
  assert.deepEqual(telemetry.dependencyEdges, [{ from: '@wanwu/device-telemetry', to: '@wanwu/device', range: '^1.0.0', selected: '1.2.0' }]);

  const device = manifest.packages.find(row => row.name === '@wanwu/device');
  assert.equal(device.autoAdded, true, '补齐的依赖要标记 autoAdded');
  assert.deepEqual(device.requestedBy, ['@wanwu/device-telemetry']);
  assert.ok(device.sha512 && device.bytes > 0 && device.tarball);
  assert.equal(device.manifest.name, '@wanwu/device');
  // 补进来的包也能通过导入校验（旧清单没有 autoAdded 字段也兼容）。
  assert.deepEqual(verifyManifest(manifest).map(row => row.name), ['@wanwu/device', '@wanwu/device-telemetry']);
});

test('共享依赖只收一次，requestedBy 记全部引入方', async () => {
  const registry = registryOf([
    { name: '@wanwu/device-telemetry', version: '1.0.0', dependencies: { '@wanwu/device': '^1.0.0' } },
    { name: '@wanwu/mes-connector', version: '1.0.0', dependencies: { '@wanwu/device': '>=1.0.0 <2.0.0' } },
    { name: '@wanwu/device', version: '1.0.0' },
    { name: '@wanwu/device', version: '1.2.0' },
  ]);
  const manifest = await exportPackages({
    packages: [{ name: '@wanwu/device-telemetry', version: '1.0.0' }, { name: '@wanwu/mes-connector', version: '1.0.0' }],
    catalog: registry.catalog, fetchJson: registry.fetchJson, fetchBinary: registry.fetchBinary,
  });
  const devices = manifest.packages.filter(row => row.name === '@wanwu/device');
  assert.equal(devices.length, 1, '共享依赖只能出现一次');
  assert.deepEqual(devices[0].requestedBy.sort(), ['@wanwu/device-telemetry', '@wanwu/mes-connector']);
  assert.equal(manifest.packages.length, 3);
  assert.equal(manifest.order[0], '@wanwu/device', '被两个包依赖的台账要排在最前');
  assert.ok(manifest.order.indexOf('@wanwu/device') < manifest.order.indexOf('@wanwu/device-telemetry'));
  assert.ok(manifest.order.indexOf('@wanwu/device') < manifest.order.indexOf('@wanwu/mes-connector'));
});

test('显式选中依赖的旧版本时保留用户版本，范围满足即可', async () => {
  const registry = deviceRegistry();
  const manifest = await exportPackages({
    packages: [{ name: '@wanwu/device-telemetry', version: '1.0.0' }, { name: '@wanwu/device', version: '1.0.0' }],
    catalog: registry.catalog, fetchJson: registry.fetchJson, fetchBinary: registry.fetchBinary,
  });
  const device = manifest.packages.find(row => row.name === '@wanwu/device');
  assert.equal(device.version, '1.0.0');
  assert.equal(device.autoAdded, false);
  assert.deepEqual(device.requestedBy, ['@wanwu/device-telemetry']);
});

test('缺包：DEPENDENCY_MISSING 带依赖路径', async () => {
  const registry = registryOf([{ name: '@wanwu/device-telemetry', version: '1.0.0', dependencies: { '@wanwu/device': '^1.0.0' } }]);
  await expectRejects(exportPackages({ packages: [{ name: '@wanwu/device-telemetry', version: '1.0.0' }],
    catalog: registry.catalog, fetchJson: registry.fetchJson, fetchBinary: registry.fetchBinary }),
  'DEPENDENCY_MISSING', /@wanwu\/device-telemetry@1\.0\.0.*@wanwu\/device/);
});

test('范围内无已批准版本：DEPENDENCY_UNUPROVED', async () => {
  const registry = registryOf([
    { name: '@wanwu/device-telemetry', version: '1.0.0', dependencies: { '@wanwu/device': '^1.0.0' } },
    { name: '@wanwu/device', version: '1.0.0', review: 'pending' },
    { name: '@wanwu/device', version: '1.1.0', review: 'rejected' },
  ]);
  await expectRejects(exportPackages({ packages: [{ name: '@wanwu/device-telemetry', version: '1.0.0' }],
    catalog: registry.catalog, fetchJson: registry.fetchJson, fetchBinary: registry.fetchBinary }),
  'DEPENDENCY_UNUPROVED', /未批准/);
});

test('范围不可满足：DEPENDENCY_NO_MATCHING_VERSION', async () => {
  const registry = registryOf([
    { name: '@wanwu/device-telemetry', version: '1.0.0', dependencies: { '@wanwu/device': '^1.0.0' } },
    { name: '@wanwu/device', version: '2.0.0' },
  ]);
  await expectRejects(exportPackages({ packages: [{ name: '@wanwu/device-telemetry', version: '1.0.0' }],
    catalog: registry.catalog, fetchJson: registry.fetchJson, fetchBinary: registry.fetchBinary }),
  'DEPENDENCY_NO_MATCHING_VERSION', /没有满足/);
});

test('不支持的 semver 写法：DEPENDENCY_RANGE_UNSUPPORTED，不静默放行', async () => {
  for (const range of ['workspace:*', 'file:../device', 'latest', '1.x']) {
    const registry = registryOf([
      { name: '@wanwu/device-telemetry', version: '1.0.0', dependencies: { '@wanwu/device': range } },
      { name: '@wanwu/device', version: '1.0.0' },
    ]);
    await expectRejects(exportPackages({ packages: [{ name: '@wanwu/device-telemetry', version: '1.0.0' }],
      catalog: registry.catalog, fetchJson: registry.fetchJson, fetchBinary: registry.fetchBinary }),
    'DEPENDENCY_RANGE_UNSUPPORTED', /不支持的依赖范围写法/);
  }
});

test('租户允许列表：依赖未启用 → DEPENDENCY_NOT_ALLOWED', async () => {
  const registry = deviceRegistry();
  await expectRejects(exportPackages({ packages: [{ name: '@wanwu/device-telemetry', version: '1.0.0' }],
    catalog: registry.catalog, allowed: name => name !== '@wanwu/device',
    fetchJson: registry.fetchJson, fetchBinary: registry.fetchBinary }),
  'DEPENDENCY_NOT_ALLOWED', /本租户允许范围/);
  // 允许时正常导出，且版本仍取最新已批准。
  const manifest = await exportPackages({ packages: [{ name: '@wanwu/device-telemetry', version: '1.0.0' }],
    catalog: registry.catalog, allowed: () => true, fetchJson: registry.fetchJson, fetchBinary: registry.fetchBinary });
  assert.equal(manifest.packages.find(row => row.name === '@wanwu/device').version, '1.2.0');
});

test('共享依赖范围冲突：DEPENDENCY_VERSION_CONFLICT', async () => {
  const registry = registryOf([
    { name: '@wanwu/device-telemetry', version: '1.0.0', dependencies: { '@wanwu/device': '^1.2.0' } },
    { name: '@wanwu/mes-connector', version: '1.0.0', dependencies: { '@wanwu/device': '~1.0.0' } },
    { name: '@wanwu/device', version: '1.0.0' },
    { name: '@wanwu/device', version: '1.2.0' },
  ]);
  await expectRejects(exportPackages({
    packages: [{ name: '@wanwu/device-telemetry', version: '1.0.0' }, { name: '@wanwu/mes-connector', version: '1.0.0' }],
    catalog: registry.catalog, fetchJson: registry.fetchJson, fetchBinary: registry.fetchBinary,
  }), 'DEPENDENCY_VERSION_CONFLICT', /@wanwu\/device/);
});

test('semver 子集：^、~、比较符、空格与 || 组合', () => {
  assert.ok(satisfiesRange('1.2.3', '1.2.3'));
  assert.ok(!satisfiesRange('1.2.4', '1.2.3'));
  assert.ok(satisfiesRange('1.9.0', '^1.2.3'));
  assert.ok(!satisfiesRange('2.0.0', '^1.2.3'));
  assert.ok(satisfiesRange('0.2.9', '^0.2.3'));
  assert.ok(!satisfiesRange('0.3.0', '^0.2.3'));
  assert.ok(satisfiesRange('1.2.9', '~1.2.3'));
  assert.ok(!satisfiesRange('1.3.0', '~1.2.3'));
  assert.ok(satisfiesRange('1.5.0', '>=1.2.0 <2.0.0'));
  assert.ok(!satisfiesRange('2.0.0', '>=1.2.0 <2.0.0'));
  assert.ok(satisfiesRange('0.9.0', '^1.0.0 || ^0.9.0'));
  assert.ok(satisfiesRange('1.0.0', '*'));
  assert.equal(compareVersions('1.0.0', '1.0.0-rc.1'), 1, '正式版本高于预发布');
  assert.throws(() => parseRange('workspace:*'), error => error.code === 'DEPENDENCY_RANGE_UNSUPPORTED');
});

test('闭包纯函数：order 覆盖全部包、每包一条依赖边', () => {
  const closure = resolveExportClosure({
    roots: [{ name: '@wanwu/device-telemetry', version: '1.0.0' }],
    catalog: deviceRegistry().catalog,
  });
  assert.deepEqual(closure.order, ['@wanwu/device', '@wanwu/device-telemetry']);
  assert.deepEqual(closure.autoAdded.map(row => `${row.name}@${row.version}`), ['@wanwu/device@1.2.0']);
  const edges = closure.packages.flatMap(row => row.dependencyEdges);
  assert.deepEqual(edges, [{ from: '@wanwu/device-telemetry', to: '@wanwu/device', range: '^1.0.0', selected: '1.2.0' }]);
});

// ---------- 导入端校验 ----------
test('导入校验：删掉依赖包 → DEPENDENCY_MISSING', async () => {
  const registry = deviceRegistry();
  const manifest = await exportPackages({ packages: [{ name: '@wanwu/device-telemetry', version: '1.0.0' }],
    catalog: registry.catalog, fetchJson: registry.fetchJson, fetchBinary: registry.fetchBinary });
  const pruned = structuredClone(manifest);
  pruned.packages = pruned.packages.filter(row => row.name !== '@wanwu/device');
  pruned.order = pruned.order.filter(name => name !== '@wanwu/device');
  expectCode(() => verifyManifest(pruned), 'DEPENDENCY_MISSING', /需要 @wanwu\/device/);
});

test('导入校验：依赖版本不满足范围 → DEPENDENCY_VERSION_CONFLICT', async () => {
  const registry = deviceRegistry();
  const manifest = await exportPackages({ packages: [{ name: '@wanwu/device-telemetry', version: '1.0.0' }],
    catalog: registry.catalog, fetchJson: registry.fetchJson, fetchBinary: registry.fetchBinary });
  const widened = structuredClone(manifest);
  const telemetry = widened.packages.find(row => row.name === '@wanwu/device-telemetry');
  telemetry.dependencies['@wanwu/device'] = '^2.0.0';
  telemetry.manifest.dependencies['@wanwu/device'] = '^2.0.0';
  expectCode(() => verifyManifest(widened), 'DEPENDENCY_VERSION_CONFLICT', /\^2\.0\.0.*1\.2\.0/);
});

test('导入校验：order 打乱 → ORDER_INVALID', async () => {
  const registry = deviceRegistry();
  const manifest = await exportPackages({ packages: [{ name: '@wanwu/device-telemetry', version: '1.0.0' }],
    catalog: registry.catalog, fetchJson: registry.fetchJson, fetchBinary: registry.fetchBinary });
  const shuffled = structuredClone(manifest);
  shuffled.order = ['@wanwu/device-telemetry', '@wanwu/device'];
  expectCode(() => verifyManifest(shuffled), 'ORDER_INVALID', /必须排在/);
  // order 缺包也算顺序无效
  const dropped = structuredClone(manifest);
  dropped.order = ['@wanwu/device-telemetry'];
  expectCode(() => verifyManifest(dropped), 'ORDER_INVALID', /缺少 @wanwu\/device/);
});

test('导入校验：旧清单没有 dependencies 字段仍可过（向后兼容）', async () => {
  const manifest = await exportPackages({ packages: [{ name: '@wanwu/workflow', version: '1.0.0' }, { name: '@wanwu/kb', version: '1.0.0' }],
    fetchJson: async name => packuments[name], fetchBinary: async url => tarballs[url] });
  const legacy = structuredClone(manifest);
  for (const row of legacy.packages) {
    delete row.dependencies;
    delete row.manifest.dependencies;
    delete row.autoAdded;
    delete row.requestedBy;
    delete row.dependencyEdges;
  }
  assert.deepEqual(verifyManifest(legacy).map(row => `${row.name}@${row.version}`),
    ['@wanwu/workflow@1.0.0', '@wanwu/kb@1.0.0']);
  // 旧清单里若残留依赖声明，缺失依然会被发现
  const legacyWithDependencies = structuredClone(manifest);
  legacyWithDependencies.packages = legacyWithDependencies.packages.filter(row => row.name !== '@wanwu/kb');
  legacyWithDependencies.order = ['@wanwu/workflow'];
  expectCode(() => verifyManifest(legacyWithDependencies), 'DEPENDENCY_MISSING', /@wanwu\/kb/);
});

test('导入校验：可选的目录核对会拒绝未批准版本', async () => {
  const registry = deviceRegistry();
  const manifest = await exportPackages({ packages: [{ name: '@wanwu/device-telemetry', version: '1.0.0' }],
    catalog: registry.catalog, fetchJson: registry.fetchJson, fetchBinary: registry.fetchBinary });
  const pending = registry.catalog.map(pkg => ({ ...pkg, versions: pkg.versions.map(row => ({ ...row, review: { state: 'pending' } })) }));
  expectCode(() => verifyManifest(manifest, { catalog: pending }), 'DEPENDENCY_UNUPROVED', /未批准/);
  assert.equal(verifyManifest(manifest, { catalog: registry.catalog }).length, 2);
});

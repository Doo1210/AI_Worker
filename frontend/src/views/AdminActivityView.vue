<script setup lang="ts">
import PageHeader from '@/components/PageHeader.vue'
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElDrawer, ElPagination } from 'element-plus'
import { ArrowLeft, Search } from 'lucide-vue-next'
import { adminRunKind, adminRunMenus } from '@/adminRunRoutes'
import { useAdminRuntimeStore } from '@/stores/adminRuntime'
import { useOrganizationAdminStore } from '@/stores/organizationAdmin'
import { usePlatformStore } from '@/stores/platform'
import { hasMeasuredUsage, isWorkbenchAccess, meteringState, usageCost, usagePeriods, type RunKind } from '@/stores/adminUsage'
import { adminCapabilityLink } from '@/adminCatalogs'
import { pluginIssues } from '@/adminDependencies'

const props = defineProps<{ kind: RunKind }>()
const route = useRoute()
const router = useRouter()
const runtime = useAdminRuntimeStore()
const admin = useOrganizationAdminStore()
const platform = usePlatformStore()
const value = (name: string) => typeof route.query[name] === 'string' ? String(route.query[name]) : ''
const title = computed(() => adminRunMenus[props.kind].title)
const workbench = computed(() => props.kind === 'workbench')
const targetLabel = computed(() => workbench.value ? '工作台' : '助理')
const targets = computed(() => admin.capabilities.filter(item => adminRunKind(item.type) === props.kind))
const models = computed(() => admin.capabilities.filter(item => item.type === '模型'))
const members = computed(() => new Map(platform.users.map(item => [item.id, item])))
const period = computed(() => usagePeriods.find(item => item.value === value('period'))?.value ?? '7d')
const statuses = ['成功', '失败', '处理中'] as const
const meteringOptions = [
  { id: 'measured', label: '已计量请求' },
  { id: 'priced', label: '已计价' },
  { id: 'unpriced', label: '已计量未计价' },
  { id: 'uncollected', label: '未采集' },
  { id: 'not-called', label: '未调用' },
] as const
const meteringLabels = Object.fromEntries(meteringOptions.map(item => [item.id, item.label]))
const selectedMetering = computed(() => meteringOptions.find(item => item.id === value('metering'))?.id ?? '')
const filters = computed(() => ({
  period: period.value, kind: props.kind, department: value('department'), member: value('member'),
  target: value('target'), model: value('model'), status: value('status'),
  metering: selectedMetering.value, operation: workbench.value ? value('operation') : '',
}))
const rows = computed(() => {
  const keyword = value('q').trim().toLowerCase()
  return runtime.inScope(filters.value)
    .filter(item => !keyword || [item.id, runtime.capabilityName(item.targetId), runtime.memberName(item.userId), item.operation]
      .some(field => field.toLowerCase().includes(keyword)))
    .sort((a, b) => b.at - a.at)
})
const advancedOpen = ref(false)
watch(() => [props.kind, value('department'), value('member'), value('model'), value('metering')], ([kind, ...selected], previous) => {
  if (selected.some(Boolean)) advancedOpen.value = true
  else if (kind !== previous?.[0]) advancedOpen.value = false
}, { immediate: true })
const pageSize = 20
const page = computed(() => Math.min(Math.max(1, Math.trunc(Number(value('page'))) || 1), Math.max(1, Math.ceil(rows.value.length / pageSize))))
const visibleRows = computed(() => rows.value.slice((page.value - 1) * pageSize, page.value * pageSize))
const totals = computed(() => runtime.totals(rows.value))
const selected = computed(() => runtime.records.find(item => item.id === value('record') && item.kind === props.kind))
const capability = computed(() => admin.capabilities.find(item => item.id === selected.value?.targetId))
const selectedModel = computed(() => models.value.find(item => item.id === selected.value?.modelId))
const currentPlugins = computed(() => {
  const id = capability.value?.id
  return id ? admin.plugins.filter(item => item.capabilityIds.includes(id)) : []
})
const currentConnections = computed(() => {
  const id = capability.value?.id
  return id ? admin.connections.filter(item => admin.affectedByConnection(item.id).some(affected => affected.id === id)) : []
})
const source = computed(() => /^\/admin\/(usage|overview)(?:\?|$)/.test(value('returnTo')) ? value('returnTo') : '')
const returnTo = computed(() => source.value || '/admin/overview')
const returnLabel = computed(() => returnTo.value.startsWith('/admin/usage') ? '返回用量与费用' : '返回运行总览')
const detailReturn = computed(() => route.fullPath)
const open = computed({ get: () => !!value('record'), set: visible => { if (!visible) update('record', '') } })
const selectedState = computed(() => selected.value ? meteringState(selected.value) : undefined)
const selectedMeasured = computed(() => !!selected.value && hasMeasuredUsage(selected.value))
const formatter = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'medium', hourCycle: 'h23' })

function update(key: string, val: string) {
  const query = { ...route.query, [key]: val || undefined }
  if (key !== 'record') query.record = undefined
  if (key !== 'record' && key !== 'page') query.page = undefined
  void router.replace({ query })
}

function clearFilters() {
  void router.replace({ query: { returnTo: source.value || undefined } })
}

const usageLink = computed(() => {
  const record = selected.value
  if (!record) return
  const metering = selectedMetering.value
  return {
    name: 'admin-usage',
    query: {
      period: period.value, department: value('department') || undefined, member: value('member') || undefined,
      target: record.targetId, kind: record.kind,
      model: selectedMeasured.value ? record.modelId : undefined,
      metering: selectedMeasured.value ? (metering === 'priced' || metering === 'unpriced' ? metering : 'measured') : undefined,
      returnTo: detailReturn.value,
    },
  }
})
</script>

<template>
  <section class="page page-surface page-with-control-inset" :aria-label="title">
    <PageHeader :title="title">
      <template #back>
        <RouterLink class="run-back" :to="returnTo"><ArrowLeft :size="15" aria-hidden="true" />{{ returnLabel }}</RouterLink>
      </template>
      <div class="page-tab-toolbar admin-filter-grid">
        <el-input :model-value="value('q')" :prefix-icon="Search" placeholder="搜索编号、成员或操作" aria-label="搜索运行记录" clearable @update:model-value="update('q', $event)" />
        <el-select :model-value="period" aria-label="运行时间" @update:model-value="update('period', $event)">
          <el-option v-for="item in usagePeriods" :key="item.value" :label="item.label" :value="item.value" />
        </el-select>
        <el-select :model-value="value('target')" :placeholder="'全部' + targetLabel" :aria-label="targetLabel + '筛选'" filterable clearable @update:model-value="update('target', $event ?? '')">
          <el-option v-for="item in targets" :key="item.id" :label="item.name" :value="item.id" />
        </el-select>
        <el-select v-if="workbench" :model-value="value('operation')" placeholder="全部操作类型" aria-label="操作类型" clearable @update:model-value="update('operation', $event ?? '')">
          <el-option label="工作台访问" value="access" /><el-option label="关键操作" value="operation" />
        </el-select>
        <el-select :model-value="value('status')" placeholder="全部执行状态" aria-label="执行状态" clearable @update:model-value="update('status', $event ?? '')">
          <el-option v-for="item in statuses" :key="item" :label="item" :value="item" />
        </el-select>
        <el-button :aria-expanded="advancedOpen" @click="advancedOpen = !advancedOpen">{{ advancedOpen ? '收起筛选' : '更多筛选' }}</el-button>
        <el-button @click="clearFilters">重置筛选</el-button>
        <div v-show="advancedOpen" class="admin-filter-advanced">
          <el-select :model-value="value('department')" placeholder="全部部门" aria-label="运行部门" clearable @update:model-value="update('department', $event ?? '')">
            <el-option v-for="item in admin.departments" :key="item.id" :label="item.name" :value="item.id" />
          </el-select>
          <el-select :model-value="value('member')" placeholder="全部发起成员" aria-label="发起成员筛选" filterable clearable @update:model-value="update('member', $event ?? '')">
            <el-option v-for="item in platform.users" :key="item.id" :label="item.name" :value="item.id" />
          </el-select>
          <el-select :model-value="value('model')" placeholder="全部模型" aria-label="运行模型" clearable @update:model-value="update('model', $event ?? '')">
            <el-option v-for="item in models" :key="item.id" :label="item.name" :value="item.id" />
          </el-select>
          <el-select :model-value="selectedMetering" placeholder="全部计量状态" aria-label="计量状态" clearable @update:model-value="update('metering', $event ?? '')">
            <el-option v-for="item in meteringOptions" :key="item.id" :label="item.label" :value="item.id" />
          </el-select>
        </div>
      </div>
    </PageHeader>

    <div class="page-body">
      <div class="admin-result-summary" aria-live="polite">
        <span>共 {{ totals.count }} 条{{ workbench ? '活动' : '请求' }}</span>
        <template v-if="workbench"><span>访问 {{ totals.accesses }} 次</span><span>关键操作 {{ totals.operations }} 次</span></template>
        <span>{{ totals.members }} 位发起成员</span><span>失败 {{ totals.failed }} 次</span>
      </div>
      <div v-if="rows.length" class="admin-table-wrap">
        <table class="admin-data-table run-table" :aria-label="title + '列表'">
          <thead><tr><th scope="col">{{ workbench ? '操作时间' : '请求时间' }}</th><th scope="col">{{ targetLabel }}</th><th v-if="workbench" scope="col">操作</th><th scope="col">发起成员</th><th v-if="!workbench" scope="col">模型</th><th scope="col">执行结果</th></tr></thead>
          <tbody>
            <tr v-for="item in visibleRows" :key="item.id">
              <td class="admin-number">{{ formatter.format(item.at) }}</td>
              <td><RouterLink class="run-link" :aria-label="'查看记录 ' + item.id" :to="{ query: { ...route.query, record: item.id } }">{{ runtime.capabilityName(item.targetId) }}</RouterLink></td>
              <td v-if="workbench">{{ item.operation }}<small>{{ isWorkbenchAccess(item) ? '工作台访问' : '关键操作' }}</small></td>
              <td>{{ runtime.memberName(item.userId) }}<small v-if="members.get(item.userId)?.department">{{ members.get(item.userId)?.department }}</small></td>
              <td v-if="!workbench">{{ item.modelId ? runtime.capabilityName(item.modelId) : '—' }}</td>
              <td><el-tag :type="item.status === '失败' ? 'danger' : item.status === '成功' ? 'success' : 'warning'" size="small" disable-transitions>{{ item.status }}</el-tag></td>
            </tr>
          </tbody>
        </table>
      </div>
      <ElPagination v-if="rows.length > pageSize" :current-page="page" :page-size="pageSize" :total="rows.length" :pager-count="5" layout="prev, pager, next" class="admin-pagination" @update:current-page="update('page', String($event))" />
      <el-empty v-if="!rows.length" description="所选范围内暂无运行记录"><el-button @click="clearFilters">清除筛选</el-button></el-empty>
    </div>

    <ElDrawer v-model="open" :title="title + '详情'" size="min(600px, 100vw)" append-to-body destroy-on-close>
      <template v-if="selected">
        <h2 class="run-detail-title">{{ runtime.capabilityName(selected.targetId) }}</h2>
        <dl class="admin-facts">
          <div><dt>记录编号</dt><dd>{{ selected.id }}</dd></div>
          <div><dt>{{ workbench ? '操作时间' : '请求时间' }}</dt><dd>{{ formatter.format(selected.at) }}</dd></div>
          <div><dt>发起成员</dt><dd>{{ runtime.memberName(selected.userId) }}<template v-if="members.get(selected.userId)?.department"> · {{ members.get(selected.userId)?.department }}</template></dd></div>
          <div v-if="workbench"><dt>执行操作</dt><dd>{{ selected.operation }} · {{ isWorkbenchAccess(selected) ? '工作台访问' : '关键操作' }}</dd></div>
          <div><dt>历史执行结果</dt><dd>{{ selected.status }}</dd></div>
          <div><dt>结果说明</dt><dd>{{ selected.note || '暂无补充说明' }}</dd></div>
          <div><dt>记录来源</dt><dd>{{ selected.source === '预置演示' ? '模拟样例' : '平台操作' }}</dd></div>
        </dl>
        <h3>模型与计量</h3>
        <dl class="admin-facts">
          <div><dt>计量状态</dt><dd>{{ selectedState && meteringLabels[selectedState] }}</dd></div>
          <div v-if="selected.modelId"><dt>{{ selectedMeasured ? '调用模型' : '记录关联模型' }}</dt><dd>
            <RouterLink v-if="selectedModel" class="run-link" :to="{ ...adminCapabilityLink(selectedModel), query: { returnTo: detailReturn } }">{{ selectedModel.name }}</RouterLink>
            <span v-else>{{ runtime.capabilityName(selected.modelId) }}</span>
          </dd></div>
          <template v-if="selectedMeasured">
            <div><dt>输入／输出 Token</dt><dd>{{ selected.inputTokens.toLocaleString('zh-CN') }} / {{ selected.outputTokens.toLocaleString('zh-CN') }}</dd></div>
            <div v-if="selectedState === 'priced'"><dt>估算费用</dt><dd>¥{{ usageCost(selected).toFixed(4) }}</dd></div>
          </template>
        </dl>
        <h3>依赖当前状态</h3>
        <el-alert v-if="capability?.issues.length" :title="capability.issues.join('；')" type="warning" :closable="false" show-icon />
        <p v-else class="muted">{{ capability ? '当前依赖就绪' : '当前能力状态不可查' }}</p>
        <dl v-if="currentPlugins.length || currentConnections.length" class="admin-facts">
          <div v-for="item in currentPlugins" :key="item.id">
            <dt>插件</dt><dd>
              <RouterLink v-if="admin.canManagePlatform" class="run-link" :to="{ name: 'admin-plugins', params: { id: item.id }, query: { returnTo: detailReturn } }">{{ item.name }}</RouterLink>
              <span v-else>{{ item.name }}</span> · {{ item.version }} · {{ item.enabled ? pluginIssues(item.id, admin.plugins).length ? '需关注' : item.loadStatus : '已停用' }}
            </dd>
          </div>
          <div v-for="item in currentConnections" :key="item.id">
            <dt>连接</dt><dd>
              <RouterLink v-if="admin.canManagePlatform" class="run-link" :to="{ name: 'admin-connections', params: { id: item.id }, query: { returnTo: detailReturn } }">{{ item.name }}</RouterLink>
              <span v-else>{{ item.name }}</span> · {{ item.status }}
            </dd>
          </div>
        </dl>
        <div class="admin-actions">
          <RouterLink class="el-button run-source-link" :to="returnTo"><ArrowLeft :size="15" aria-hidden="true" />{{ returnLabel }}</RouterLink>
          <RouterLink v-if="capability" class="el-button" :to="{ ...adminCapabilityLink(capability), query: { tab: 'dependencies', returnTo: detailReturn } }">查看{{ targetLabel }}详情</RouterLink>
          <RouterLink v-if="usageLink" class="el-button" :to="usageLink">查看对应范围用量</RouterLink>
        </div>
      </template>
      <el-empty v-else description="记录不存在或当前账号无权查看" />
    </ElDrawer>
  </section>
</template>

<style scoped>
.run-table { min-width: 660px; }
.run-link, .run-back { color: var(--accent); }
.run-link:hover, .run-back:hover { text-decoration: underline; }
.run-back { display: inline-flex; align-items: center; gap: 4px; font-size: 13px; }
.run-detail-title { margin: 8px 0 12px; font-size: 20px; overflow-wrap: anywhere; }
</style>

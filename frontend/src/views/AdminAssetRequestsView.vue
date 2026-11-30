<script setup lang="ts">
import { computed, ref } from 'vue'
import { ElMessage } from 'element-plus'
import PageHeader from '@/components/PageHeader.vue'
import { assetRequestStatus, type AssetAccessRequest } from '@/assetAccess'
import { useAssetAccessStore } from '@/stores/assetAccess'
import { usePlatformStore } from '@/stores/platform'

const access = useAssetAccessStore()
const platform = usePlatformStore()
const tabs = [{ id: 'pending', title: '待审核' }, { id: 'reviewed', title: '已处理' }] as const
const tab = ref<(typeof tabs)[number]['id']>('pending')
const entries = computed(() => access.reviewQueue.filter(item => (item.status === 'pending') === (tab.value === 'pending')))
const people = computed(() => new Map(platform.users.map(user => [user.id, user])))
const formatter = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Shanghai' })
const selected = ref<AssetAccessRequest>()
const dialogOpen = ref(false)
const decision = ref<'approved' | 'rejected'>('approved')
const note = ref('')
const error = ref('')

function start(request: AssetAccessRequest, result: 'approved' | 'rejected') {
  selected.value = request
  decision.value = result
  note.value = ''
  error.value = ''
  dialogOpen.value = true
}

function submit() {
  if (!selected.value) return
  error.value = access.reviewRequest(selected.value.id, decision.value, note.value)
  if (error.value) return
  dialogOpen.value = false
  ElMessage.success(decision.value === 'approved' ? '申请已通过。' : '申请已拒绝。')
}
</script>

<template>
  <section class="page-surface page-with-control-inset" aria-label="资产申请">
    <PageHeader title="资产申请">
      <nav class="page-tabs" aria-label="申请状态">
        <button v-for="item in tabs" :key="item.id" class="page-tab" type="button" :aria-pressed="tab === item.id" @click="tab = item.id">{{ item.title }}</button>
      </nav>
    </PageHeader>

    <div v-if="entries.length" class="page-body request-list">
      <article v-for="request in entries" :key="request.id" class="panel request-card">
        <div class="request-heading">
          <div>
            <h2>{{ request.asset.name }}</h2>
            <p class="muted">{{ request.asset.type }} · {{ people.get(request.memberId)?.name ?? '已移除成员' }}<template v-if="people.get(request.memberId)?.department"> · {{ people.get(request.memberId)?.department }}</template> · {{ formatter.format(new Date(request.submittedAt)) }}</p>
          </div>
          <el-tag effect="plain" size="small" :type="request.status === 'approved' ? 'success' : request.status === 'pending' ? 'warning' : 'info'">{{ assetRequestStatus[request.status] }}</el-tag>
        </div>
        <dl class="request-details">
          <dt>申请用途</dt><dd>{{ request.purpose }}</dd>
          <template v-if="request.reviewedAt">
            <dt>审核人</dt><dd>{{ people.get(request.reviewerId ?? '')?.name ?? '已移除成员' }} · {{ formatter.format(new Date(request.reviewedAt)) }}</dd>
          </template>
          <template v-if="request.note"><dt>审核说明</dt><dd>{{ request.note }}</dd></template>
        </dl>
        <div v-if="request.status === 'pending'" class="request-actions">
          <el-button :aria-label="`拒绝 ${request.asset.name}`" @click="start(request, 'rejected')">拒绝</el-button>
          <el-button type="primary" :aria-label="`通过 ${request.asset.name}`" @click="start(request, 'approved')">通过</el-button>
        </div>
      </article>
    </div>
    <el-empty v-else :description="tab === 'pending' ? '暂无待审核申请' : '暂无已处理申请'" :image-size="80" />

    <el-dialog v-model="dialogOpen" :title="decision === 'approved' ? '通过申请' : '拒绝申请'" width="min(460px, calc(100vw - 30px))" append-to-body>
      <p class="request-summary">{{ people.get(selected?.memberId ?? '')?.name }} · {{ selected?.asset.name }}</p>
      <el-form label-position="top" @submit.prevent="submit">
        <el-form-item :label="decision === 'approved' ? '审核说明（可选）' : '未通过原因'" :required="decision === 'rejected'" :error="error">
          <el-input v-model="note" type="textarea" :aria-label="decision === 'approved' ? '审核说明' : '未通过原因'" :rows="4" maxlength="300" show-word-limit @input="error = ''" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialogOpen = false">取消</el-button>
        <el-button :type="decision === 'approved' ? 'primary' : 'danger'" :disabled="decision === 'rejected' && !note.trim()" @click="submit">{{ decision === 'approved' ? '确认通过' : '确认拒绝' }}</el-button>
      </template>
    </el-dialog>
  </section>
</template>

<style scoped>
.request-list { display: grid; gap: 10px; }
.request-card { padding: 16px; min-width: 0; }
.request-heading { display: flex; align-items: start; justify-content: space-between; gap: 10px; }
.request-heading .el-tag { flex: none; }
.request-heading h2, .request-summary { margin: 0 0 4px; font-size: 15px; font-weight: 650; overflow-wrap: anywhere; }
.request-heading p { margin: 0; font-size: 12px; overflow-wrap: anywhere; }
.request-details { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 6px 12px; margin: 12px 0 0; font-size: 13px; }
.request-details dt { color: var(--muted); }
.request-details dd { margin: 0; overflow-wrap: anywhere; white-space: pre-wrap; }
.request-actions { display: flex; justify-content: flex-end; border-top: 1px solid var(--line); margin-top: 12px; padding-top: 10px; }
.request-summary { margin-bottom: 12px; }
</style>

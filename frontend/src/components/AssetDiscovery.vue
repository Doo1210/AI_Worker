<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { isDemoWorkbench, type AssetType, type DiscoverableAsset } from '@/assetAccess'
import { useAssetAccessStore } from '@/stores/assetAccess'
import { usePlatformStore } from '@/stores/platform'

const props = defineProps<{ type: AssetType; search: string }>()
const emit = defineEmits<{ clearSearch: [] }>()
const access = useAssetAccessStore()
const platform = usePlatformStore()
const selected = ref<DiscoverableAsset>()
const open = ref(false)
const purpose = ref('')
const assets = computed(() => {
  const query = props.search.trim().toLowerCase()
  return access.discoveryEntries.filter(({ asset }) => asset.type === props.type
    && `${asset.name} ${asset.description}`.toLowerCase().includes(query)).map(({ asset, listed }) => {
      if (isDemoWorkbench(asset)) {
        const canApply = access.canAddWorkbenchShortcut(asset)
        return { asset, listed, canApply, status: canApply ? '' : '已添加', note: '' }
      }
      const obtained = access.hasAccess(asset, platform.currentUser.id)
      const latest = access.latestRequest(asset)
      return {
        asset, listed, canApply: access.canRequest(asset),
        status: obtained ? '已获得' : latest?.status === 'pending' ? '审核中' : latest?.status === 'rejected' ? '未通过' : '',
        note: !obtained && latest?.status === 'rejected' ? latest.note : '',
      }
    })
})

watch(() => props.type, () => { open.value = false })

function start(asset: DiscoverableAsset) {
  if (isDemoWorkbench(asset)) {
    if (access.addWorkbenchShortcut(asset)) ElMessage.success('已添加到「我的」和工作区，刷新后恢复默认列表。')
    return
  }
  selected.value = asset
  purpose.value = ''
  open.value = true
}

function submit() {
  if (!selected.value || !access.submitRequest(selected.value, purpose.value)) {
    ElMessage.warning('申请未提交，请确认资产仍开放申请并填写用途。')
    return
  }
  open.value = false
  ElMessage.success(selected.value.kind === 'workbench'
    ? '申请已提交，可在「我的」和工作区查看审核状态。'
    : '申请已提交，等待管理员审核。')
}
</script>

<template>
  <div v-if="assets.length" class="page-body asset-grid">
    <article v-for="entry in assets" :key="entry.asset.id" class="panel discover-card">
      <header>
        <h2>{{ entry.asset.name }}</h2>
        <el-tag v-if="entry.status" :type="entry.status === '已获得' || entry.status === '已添加' ? 'success' : entry.status === '审核中' ? 'warning' : 'info'" size="small" effect="plain">{{ entry.status }}</el-tag>
      </header>
      <p v-if="entry.asset.description">{{ entry.asset.description }}</p>
      <p v-if="!entry.listed" class="muted">该资产当前未开放申请。</p>
      <p v-if="entry.note" class="review-note"><strong>未通过原因</strong> {{ entry.note }}</p>
      <div v-if="entry.canApply" class="discover-actions">
        <el-button link type="primary" :aria-label="`申请使用 ${entry.asset.name}`" @click="start(entry.asset)">{{ entry.status === '未通过' ? '重新申请' : '申请使用' }}</el-button>
      </div>
    </article>
  </div>
  <el-empty v-else :description="search.trim() ? '没有符合搜索条件的资产' : '暂无开放申请的资产'" :image-size="80">
    <el-button v-if="search.trim()" @click="emit('clearSearch')">清除搜索</el-button>
  </el-empty>

  <el-dialog v-model="open" title="申请使用" width="min(460px, calc(100vw - 30px))" append-to-body>
    <el-form label-position="top" @submit.prevent="submit">
      <p class="selected-asset">{{ selected?.name }}</p>
      <el-form-item label="申请用途" required>
        <el-input v-model="purpose" type="textarea" aria-label="申请用途" :rows="4" maxlength="300" show-word-limit placeholder="说明你将用这项资产完成什么工作" />
      </el-form-item>
    </el-form>
    <template #footer>
      <el-button @click="open = false">取消</el-button>
      <el-button type="primary" :disabled="!purpose.trim()" @click="submit">提交申请</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.discover-card { display: flex; flex-direction: column; min-width: 0; padding: 16px; }
.discover-card header { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
.discover-card header .el-tag { flex: none; }
.discover-card h2, .selected-asset { margin: 0 0 8px; color: var(--text); font-size: 15px; font-weight: 650; overflow-wrap: anywhere; }
.discover-card p { margin: 0 0 10px; color: var(--muted); font-size: 13px; line-height: 1.55; white-space: pre-wrap; overflow-wrap: anywhere; }
.discover-card .review-note { padding: 6px 8px; border-radius: 6px; background: var(--soft); }
.discover-actions { display: flex; justify-content: flex-end; margin-top: auto; padding-top: 8px; border-top: 1px solid var(--line); }
</style>

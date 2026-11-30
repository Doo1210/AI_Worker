<script setup lang="ts">
import { ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { assetUsageGuidance, type DiscoverableAsset } from '@/assetAccess'
import { useAssetAccessStore } from '@/stores/assetAccess'
import AssetDialog from './AssetDialog.vue'

const props = defineProps<{ asset?: DiscoverableAsset }>()
const open = defineModel<boolean>({ required: true })
const access = useAssetAccessStore()
const purpose = ref('')

watch(open, active => { if (active) purpose.value = '' })

function submit() {
  const asset = props.asset
  if (!asset || !access.submitRequest(asset, purpose.value)) {
    ElMessage.warning('申请未提交，请确认资产仍开放申请并填写用途。')
    return
  }
  open.value = false
  ElMessage.success(asset.kind === 'workbench'
    ? '申请已提交，可在「我的」和工作区查看审核状态。'
    : '申请已提交，等待管理员审核。')
}
</script>

<template>
  <AssetDialog v-if="asset" v-model="open" :type="asset.type" :title="asset.name" context="申请使用" :description="asset.description">
    <section class="asset-dialog-section"><h3>获批后如何使用</h3><p>{{ assetUsageGuidance[asset.type] }}</p></section>
    <el-form class="asset-dialog-section" label-position="top" @submit.prevent="submit">
      <el-form-item label="申请用途" required>
        <el-input v-model="purpose" type="textarea" aria-label="申请用途" :rows="4" maxlength="300" show-word-limit placeholder="说明你将用这项资产完成什么工作" />
      </el-form-item>
    </el-form>
    <template #footer>
      <el-button @click="open = false">取消</el-button>
      <el-button type="primary" :disabled="!purpose.trim()" @click="submit">提交申请</el-button>
    </template>
  </AssetDialog>
</template>

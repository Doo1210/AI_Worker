import type { Workbench } from './platform'
import { TENDER_WORKBENCH_ID } from './tenderSample'
import { DESIGN_STUDIO_WORKBENCH_ID } from './designStudio'
import { PROJECT_WORKBENCH_ID } from './projectWorkbench'

export const COST_WORKBENCH_ID = 'workbench-cost'
export const TRADE_WORKBENCH_ID = 'workbench-trade'
export const AO_WORKBENCH_ID = 'workbench-ao'
export const AO_WORKBENCH_NAME = '工艺编制工作台'
export const EID_WORKBENCH_ID = 'workbench-eid'
export const CODING_WORKBENCH_ID = 'workbench-coding'

export function makeScenarioWorkbenches(): Workbench[] {
  return [
    {
      id: CODING_WORKBENCH_ID, name: 'AI Coding 工作台',
      description: '浏览和编辑项目文件，结合代码上下文提问，审阅并应用助理改动。',
      status: 'active', allowedUserIds: ['lin', 'zhou'], icon: 'code-xml', color: '#365a96',
      records: [],
    },
    {
      id: EID_WORKBENCH_ID, name: '辅助设计工作台',
      description: '按甲板和舱室查看船舶电气布置，编辑元件、绑定配电并校核设计。',
      status: 'active', allowedUserIds: ['lin', 'zhou'], icon: 'ship', color: '#247a83',
      records: [],
    },
    {
      id: AO_WORKBENCH_ID, name: AO_WORKBENCH_NAME,
      description: '围绕同一份 AO 完成工序策划、内容编写与工艺指令审核。',
      status: 'active', allowedUserIds: ['lin', 'zhou'], icon: 'clipboard-list', color: '#365a96',
      records: [],
    },
    {
      id: PROJECT_WORKBENCH_ID, name: '项目管理工作台',
      description: '围绕交付目标安排任务和里程碑，识别阻塞并整理复盘材料。',
      status: 'active', allowedUserIds: ['lin', 'zhou'], icon: 'list-checks', color: '#242a34',
      records: [],
    },
    {
      id: TRADE_WORKBENCH_ID, name: '外贸工作台',
      description: '模拟装柜与装车，复核余货并生成外贸装箱单。',
      status: 'active', allowedUserIds: ['lin', 'zhou'], icon: 'ship', color: '#9c743f',
      records: [],
    },
    {
      id: COST_WORKBENCH_ID, name: '工程造价工作台',
      description: '编制工程量清单，核算综合单价，并复核项目造价。',
      status: 'active', allowedUserIds: ['lin', 'song'], icon: 'calculator', color: '#a65d40',
      records: [],
    },
    {
      id: TENDER_WORKBENCH_ID, name: '招投标工作台',
      description: '发现招标公告和拟建项目，初筛商机、人工复核并交付报告。',
      status: 'active', allowedUserIds: ['lin', 'zhou'], icon: 'file-search', color: '#365a96',
      records: [],
    },
    {
      id: DESIGN_STUDIO_WORKBENCH_ID, name: '设计工作台',
      description: '在多屏画布上编辑界面，围绕选区提出修改并试用原型。',
      status: 'active', allowedUserIds: ['lin', 'zhou'], icon: 'panels-top-left', color: '#5258da',
      records: [],
    },
  ]
}

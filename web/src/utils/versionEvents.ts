/**
 * 聊天区存档卡片和右侧工作区之间的轻量联动。
 * 对应源码恢复成功后广播 version-restored 事件的思路：跨面板不层层传 props，也不引全局 store。
 */

/** 卡片点「查看改动」：切到历史 tab 并展开该版本 */
export const VIEW_VERSION_DIFF_EVENT = 'vcode:view-version-diff'
/** 恢复成功：刷新文件树、预览和历史列表 */
export const VERSION_RESTORED_EVENT = 'vcode:version-restored'

export function requestVersionDiff(versionId: string) {
  window.dispatchEvent(new CustomEvent(VIEW_VERSION_DIFF_EVENT, { detail: versionId }))
}

export function notifyVersionRestored() {
  window.dispatchEvent(new Event(VERSION_RESTORED_EVENT))
}

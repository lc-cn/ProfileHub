import { after } from 'next/server'

/** 响应返回后继续执行；平台会等它完成再回收实例。 */
export function runAfter(task: () => Promise<unknown>): void {
  after(task)
}

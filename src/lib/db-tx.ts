import type { Transaction } from '@libsql/client'
import { getDb } from '@/lib/db'

/** 在写事务中执行 `fn`；抛错时整体回滚，避免留下只写了一半的数据。 */
export async function withWriteTx<T>(fn: (tx: Transaction) => Promise<T>): Promise<T> {
  const tx = await getDb().transaction('write')
  try {
    const result = await fn(tx)
    await tx.commit()
    return result
  } finally {
    // 未提交时 close() 会回滚
    tx.close()
  }
}

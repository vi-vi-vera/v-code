import { drizzle } from 'drizzle-orm/node-postgres'
import pg from 'pg'
import * as schema from './schema.js'

export function createDb(url: string) {
  const pool = new pg.Pool({ connectionString: url, connectionTimeoutMillis: 3000 })
  // 空闲连接被数据库断开（重启、超时）时，pg 会在 pool 上触发 error 事件。
  // 没有监听者时 Node 会把它当作未处理错误直接让进程退出；这里记录即可，pool 会自动丢弃坏连接，下次查询重新建立。
  pool.on('error', (err) => {
    console.error('[db] idle client error:', err.message)
  })
  const db = drizzle(pool, { schema })
  return { db, pool }
}

export type Db = ReturnType<typeof createDb>['db']

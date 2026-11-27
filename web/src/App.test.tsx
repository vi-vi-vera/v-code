import { render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { App } from './App'

function mockFetch(impl: () => Promise<Response>) {
  vi.stubGlobal('fetch', vi.fn(impl))
}

function row(label: string) {
  return within(screen.getByText(label).parentElement!)
}

describe('App', () => {
  it('shows loading first', () => {
    mockFetch(() => new Promise(() => {}))
    render(<App />)
    expect(row('后端').getByText('检测中…')).toBeInTheDocument()
  })

  it('shows both ok when backend and db are healthy', async () => {
    mockFetch(async () => Response.json({ status: 'ok', db: 'ok' }))
    render(<App />)
    expect(await row('后端').findByText('正常')).toBeInTheDocument()
    expect(row('数据库').getByText('正常')).toBeInTheDocument()
  })

  it('shows db error when backend returns 503', async () => {
    mockFetch(async () => Response.json({ status: 'error', db: 'error' }, { status: 503 }))
    render(<App />)
    expect(await row('后端').findByText('正常')).toBeInTheDocument()
    expect(row('数据库').getByText('异常')).toBeInTheDocument()
  })

  it('shows both error when backend is unreachable', async () => {
    mockFetch(async () => {
      throw new TypeError('Failed to fetch')
    })
    render(<App />)
    expect(await row('后端').findByText('异常')).toBeInTheDocument()
    expect(row('数据库').getByText('异常')).toBeInTheDocument()
  })
})

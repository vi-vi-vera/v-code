import { useEffect } from 'react'
import { createBrowserRouter, RouterProvider } from 'react-router'
import { Toaster } from 'sonner'
import { UNAUTHORIZED_EVENT } from './services/api/types'
import { LoginPage } from './pages/Login'
import { routes } from './routes/config'
import { useAuthStore } from './stores/authStore'

const router = createBrowserRouter([{ path: '/', children: routes }])

export function App() {
  const status = useAuthStore((s) => s.status)
  const load = useAuthStore((s) => s.load)

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    const onUnauthorized = () => useAuthStore.setState({ user: null, status: 'anonymous' })
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized)
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized)
  }, [])

  if (status === 'loading') {
    return <div className="flex min-h-dvh items-center justify-center text-sm text-muted-foreground">正在检查登录状态…</div>
  }
  if (status === 'anonymous') {
    return (
      <>
        <LoginPage />
        <Toaster position="top-center" richColors />
      </>
    )
  }
  return (
    <>
      <RouterProvider router={router} />
      <Toaster position="top-center" richColors />
    </>
  )
}

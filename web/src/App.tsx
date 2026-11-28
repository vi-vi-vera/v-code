import { createBrowserRouter, RouterProvider } from 'react-router'
import { Toaster } from 'sonner'
import { routes } from './routes/config'

const router = createBrowserRouter([{ path: '/', children: routes }])

export function App() {
  return (
    <>
      <RouterProvider router={router} />
      <Toaster position="top-center" richColors />
    </>
  )
}

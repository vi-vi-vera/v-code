import { Navigate, type RouteObject } from 'react-router'
import { ChatPage } from '@/pages/Chat'
import { HomePage } from '@/pages/Homepage'
import { ProjectsPage } from '@/pages/Projects'

/** 路由表（与源码 routes/config.tsx 一致：首页、项目列表、聊天页 /code/:id，其余回首页） */
export const routes: RouteObject[] = [
  { index: true, element: <HomePage /> },
  { path: 'projects', element: <ProjectsPage /> },
  { path: 'code/:id', element: <ChatPage /> },
  { path: '*', element: <Navigate to="/" replace /> },
]

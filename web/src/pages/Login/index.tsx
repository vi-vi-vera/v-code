import { Github } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { LOGIN_URL } from '@/services/api/authAPI'

/** 未登录时的整页登录视图；不在 RouterProvider 内，直接用 window.location 跳转 */
export function LoginPage() {
  const failed = new URLSearchParams(window.location.search).has('auth_error')

  return (
    <div className="flex min-h-dvh items-center justify-center bg-muted/30 px-4">
      <div className="w-full max-w-sm rounded-xl border bg-card p-8 shadow-sm">
        <h1 className="text-xl font-semibold">登录 v-code</h1>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
          用 GitHub 账号继续。v-code 只读取你的用户名和头像，不会读取你的仓库内容，也拿不到你的密码。
        </p>
        {failed && (
          <p className="mt-4 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
            登录没成功，请再试一次。
          </p>
        )}
        <Button className="mt-6 w-full" onClick={() => window.location.assign(LOGIN_URL)}>
          <Github />
          用 GitHub 登录
        </Button>
        <p className="mt-4 text-center text-xs text-muted-foreground">
          登录后会在本机保存一张「门票」（会话 cookie），可以随时退出登录。
        </p>
      </div>
    </div>
  )
}

import { LogOut } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useAuthStore } from '@/stores/authStore'

/** 顶栏右侧：当前 GitHub 用户 + 退出登录 */
export function UserMenu() {
  const user = useAuthStore((s) => s.user)
  const logout = useAuthStore((s) => s.logout)
  if (!user) return null

  return (
    <div className="flex items-center gap-2">
      {user.avatarUrl ? (
        <img src={user.avatarUrl} alt="" className="size-6 rounded-full" referrerPolicy="no-referrer" />
      ) : (
        <span className="flex size-6 items-center justify-center rounded-full bg-muted text-xs">
          {user.name.slice(0, 1).toUpperCase()}
        </span>
      )}
      <span className="hidden max-w-24 truncate text-xs text-muted-foreground sm:inline">{user.name}</span>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="退出登录"
        onClick={() => void logout().catch(() => toast.error('退出失败，请重试'))}
      >
        <LogOut />
      </Button>
    </div>
  )
}

import { ChevronDown } from 'lucide-react'
import { cn } from '@/lib/utils'

/** 选项少且固定时用原生下拉，手机上会弹出系统选择器 */
export function NativeSelect({ className, ...props }: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <div className="relative">
      <select className={cn('app-control appearance-none pr-9', className)} {...props} />
      <ChevronDown className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
    </div>
  )
}

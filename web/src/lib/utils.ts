import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'

/** 合并 className：clsx 处理条件拼接，twMerge 处理 Tailwind 冲突（如 p-2 与 p-4 只留后者） */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
